import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { summarize } from '../public/summary.js';

export const MAX_MESSAGE = 8000; // Claude Code cuts hook text off at 10,000 characters
const MAX_LAST_MESSAGE = 600;
const REMEMBERED_TOOLS = 50;
const STATUS = { busy: 'working', waiting: 'waiting', idle: 'idle' };

const folderOf = (path) => String(path ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? '';
const fromUser = (text, when) => `Message from the user, sent through Knock${when}:\n${text}`;

/**
 * Every running Claude Code session, and the messages waiting to go to each.
 *
 * Two sources feed it: the session list, which knows titles, and hook events, which are
 * immediate and know the current command. A message reaches Claude in one of two ways:
 *   steer  while it works, attached to the result of its next tool call
 *   queue  once it is idle, through the "waiter": a background hook that every finished
 *          turn leaves behind, and that wakes the session when it is given a message
 */
export class Sessions extends EventEmitter {
  #sessions = new Map();
  #waiters = new Map();

  /** startedAt is when the list was requested: events since then are newer than the list. */
  applyList(list, startedAt = Date.now()) {
    const running = new Set();
    for (const item of list) {
      if (!item.pid || !item.sessionId) continue; // listed, but its process has ended
      running.add(item.sessionId);
      const session = this.#get(item.sessionId, item.cwd);
      session.title = item.name || session.title;
      session.cwd = item.cwd ?? session.cwd;
      session.startedAt = item.startedAt ?? session.startedAt;
      if (session.eventAt < startedAt && STATUS[item.status]) {
        session.status = STATUS[item.status];
        session.waitingFor = item.waitingFor ?? '';
        if (session.status === 'idle') {
          session.tools.clear();
          this.#steerToQueue(session);
          this.#deliver(session);
        }
      }
    }
    for (const [id, session] of this.#sessions) {
      if (!running.has(id) && session.eventAt < startedAt) this.#remove(id);
    }
    this.emit('change');
  }

  /** Takes a hook event and returns what to answer Claude Code. */
  handle(event) {
    const id = event.session_id;
    if (typeof id !== 'string' || !id) return {};
    if (event.hook_event_name === 'SessionEnd') {
      this.#remove(id);
      this.emit('change');
      return {};
    }
    if (!this.#sessions.has(id)) this.emit('unknown');
    const session = this.#get(id, event.cwd);
    session.connected = true;
    session.eventAt = Date.now();
    // Subagents share the session id. Their tool calls are not the session's own command,
    // and a message for the session must not end up with one of them.
    const output = event.agent_id ? {} : this.#apply(session, event);
    this.emit('change');
    return output;
  }

  #apply(session, event) {
    switch (event.hook_event_name) {
      case 'UserPromptSubmit':
        this.#start(session);
        this.#release(session.id);
        return {};
      case 'PreToolUse':
      case 'PermissionRequest': {
        // Reported in the background, so for a quick tool this can arrive after its result.
        if (session.finished.includes(event.tool_use_id)) return {};
        session.status = 'working';
        const { title, preview, level } = summarize({ tool: String(event.tool_name), input: event.tool_input ?? {} });
        // PermissionRequest has no id of its own; it concerns a call PreToolUse announced.
        if (event.tool_use_id) session.tools.set(event.tool_use_id, { title, preview, level });
        return {};
      }
      case 'PostToolUse':
      case 'PostToolUseFailure': {
        session.tools.delete(event.tool_use_id);
        session.finished = [...session.finished, event.tool_use_id].slice(-REMEMBERED_TOOLS);
        const steering = session.messages.filter((message) => message.mode === 'steer');
        if (!steering.length) return {};
        session.messages = session.messages.filter((message) => message.mode !== 'steer');
        return {
          hookSpecificOutput: {
            hookEventName: event.hook_event_name,
            additionalContext: fromUser(steering.map((message) => message.text).join('\n\n'), ' while you work'),
          },
        };
      }
      case 'Stop':
        session.status = 'idle';
        session.tools.clear();
        session.lastMessage = String(event.last_assistant_message ?? '').trim().slice(-MAX_LAST_MESSAGE);
        this.#steerToQueue(session);
        this.#deliver(session);
        return {};
      case 'Interrupt':
        session.status = 'idle';
        session.tools.clear();
        this.#steerToQueue(session);
        return {};
      default:
        return {};
    }
  }

  /** The turn ended before the next tool call, so steering becomes the next prompt. */
  #steerToQueue(session) {
    const steering = session.messages.filter((message) => message.mode === 'steer');
    const queued = session.messages.filter((message) => message.mode !== 'steer');
    session.messages = [...steering.map((message) => ({ ...message, mode: 'queue' })), ...queued];
  }

  #start(session) {
    session.status = 'working';
    session.waitingFor = '';
    session.lastMessage = '';
    session.tools.clear();
  }

  /** respond(text) wakes the session; respond(null) lets the waiter go. Returns a cancel function. */
  wait(id, cwd, respond) {
    const session = this.#get(id, cwd);
    session.connected = true;
    this.#release(id);
    this.#waiters.set(id, respond);
    this.#deliver(session);
    this.emit('change');
    return () => {
      if (this.#waiters.get(id) !== respond) return;
      this.#waiters.delete(id);
      this.emit('change');
    };
  }

  send(id, text, mode) {
    const session = this.#sessions.get(id);
    if (!session?.connected) return false;
    const working = session.status !== 'idle';
    session.messages.push({ id: randomUUID(), text, mode: mode === 'steer' && working ? 'steer' : 'queue' });
    this.#deliver(session);
    this.emit('change');
    return true;
  }

  cancel(id, messageId) {
    const session = this.#sessions.get(id);
    const index = session?.messages.findIndex((message) => message.id === messageId) ?? -1;
    if (index < 0) return false;
    session.messages.splice(index, 1);
    this.emit('change');
    return true;
  }

  #deliver(session) {
    const respond = this.#waiters.get(session.id);
    // After a compaction there can be a waiter while Claude is still working.
    if (!respond || !session.messages.length || session.status !== 'idle') return;
    this.#waiters.delete(session.id);
    const message = session.messages.shift();
    this.#start(session);
    session.eventAt = Date.now();
    respond(fromUser(message.text, ''));
  }

  /** A denied command never reports a result, so take it off the screen here. */
  denied(id, request) {
    const session = this.#sessions.get(id);
    const { title, preview } = summarize(request);
    for (const [toolId, tool] of session?.tools ?? []) {
      if (tool.title === title && tool.preview === preview) session.tools.delete(toolId);
    }
    this.emit('change');
  }

  target(id) {
    const session = this.#sessions.get(id);
    return session && { sessionId: id, cwd: session.cwd };
  }

  list() {
    return [...this.#sessions.values()]
      .sort((a, b) => a.startedAt - b.startedAt)
      .map(({ id, title, cwd, status, waitingFor, connected, lastMessage, tools, messages }) => ({
        id,
        title: title || folderOf(cwd) || 'Untitled session',
        cwd,
        status,
        waitingFor,
        connected,
        lastMessage,
        activity: [...tools.values()].at(-1) ?? null,
        messages,
        // Idle with no waiter: an interrupted turn. A message waits for the next turn to end.
        reachable: status !== 'idle' || this.#waiters.has(id),
      }));
  }

  close() {
    for (const id of [...this.#waiters.keys()]) this.#release(id);
  }

  #get(id, cwd) {
    let session = this.#sessions.get(id);
    if (!session) {
      session = {
        id, title: '', cwd: cwd ?? '', status: 'idle', waitingFor: '', connected: false, lastMessage: '',
        tools: new Map(), finished: [], messages: [], startedAt: Date.now(), eventAt: 0,
      };
      this.#sessions.set(id, session);
    }
    return session;
  }

  #release(id) {
    const respond = this.#waiters.get(id);
    this.#waiters.delete(id);
    respond?.(null);
  }

  #remove(id) {
    this.#release(id);
    this.#sessions.delete(id);
  }
}
