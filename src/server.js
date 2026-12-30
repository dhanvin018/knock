import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { PendingRequests } from './pending.js';
import { isSessionId } from './session/open.js';
import { MAX_MESSAGE, Sessions } from './sessions.js';

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const LIST_EVERY_MS = 15_000;
const PUSH_DELAY_MS = 30; // one update for a burst of changes

// These need an answer, not just "allow". Questions are answered through PreToolUse below.
const TERMINAL_ONLY_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

const ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/summary.js': ['summary.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * hookToken lives in Claude Code settings, which Claude can read.
 * uiToken is what lets someone approve, so it must be a different secret.
 */
export function createApp({ hookToken, uiToken, openSession, listSessions, timeoutMs = 9 * 60 * 1000 }) {
  if (hookToken === uiToken) throw new Error('hookToken and uiToken must differ');
  const pending = new PendingRequests({ timeoutMs });
  const sessions = new Sessions();

  async function handleHook(req, res) {
    requireToken(req, hookToken);
    const event = await readJson(req);
    if (typeof event.hook_event_name !== 'string') throw new HttpError(400, 'expected a hook event');
    const asksPermission = event.hook_event_name === 'PermissionRequest';
    if (asksPermission && typeof event.tool_name !== 'string') throw new HttpError(400, 'expected a tool name');

    dropAnswered(event);
    const output = sessions.handle(event);
    const asksQuestion = event.hook_event_name === 'PreToolUse' && event.tool_name === 'AskUserQuestion';
    if (!asksQuestion && (!asksPermission || TERMINAL_ONLY_TOOLS.has(event.tool_name))) return sendJson(res, 200, output);
    if (asksQuestion && !Array.isArray(event.tool_input?.questions)) return sendJson(res, 200, output);

    const { id, decision } = pending.add({
      kind: asksQuestion ? 'question' : 'permission',
      tool: event.tool_name,
      input: event.tool_input ?? {},
      cwd: event.cwd ?? '',
      sessionId: event.session_id ?? '',
      receivedAt: Date.now(),
    });
    // Claude Code hung up (interrupted, or answered elsewhere): drop the card.
    res.on('close', () => pending.settle(id, null));

    const answer = await decision;
    if (!res.destroyed) sendJson(res, 200, toHookOutput(answer, event));
  }

  /**
   * The terminal asks at the same time, and Claude Code doesn't say when you answer there.
   * What happens next does: the command has a result, or the turn is over.
   */
  function dropAnswered({ hook_event_name: name, session_id, agent_id, tool_name, tool_input }) {
    if (!session_id) return;
    const waiting = pending.list().filter((request) => request.sessionId === session_id);
    if (name === 'PostToolUse' || name === 'PostToolUseFailure') {
      const input = JSON.stringify(tool_input ?? {});
      const done = waiting.find((request) => request.tool === tool_name && JSON.stringify(request.input) === input);
      if (done) pending.settle(done.id, null);
    } else if (!agent_id && ['UserPromptSubmit', 'Stop', 'Interrupt', 'SessionEnd'].includes(name)) {
      for (const { id } of waiting) pending.settle(id, null);
    }
  }

  /** Held open while a session is idle. The reply is the next message for it. */
  async function handleWait(req, res) {
    requireToken(req, hookToken);
    const event = await readJson(req);
    if (typeof event.session_id !== 'string' || !event.session_id) throw new HttpError(400, 'expected a session');
    if (res.destroyed) return;
    const cancel = sessions.wait(event.session_id, event.cwd, (message) => {
      if (message === null) res.writeHead(204).end();
      else sendJson(res, 200, { message });
    });
    res.on('close', cancel);
  }

  async function handleDecision(req, res, id) {
    requireToken(req, uiToken);
    const { behavior, answers } = await readJson(req);
    const request = pending.list().find((item) => item.id === id);
    if (!request) throw new HttpError(409, 'no longer waiting');
    const allowed = request.kind === 'question' ? ['answer', 'terminal'] : ['allow', 'deny', 'terminal'];
    if (!allowed.includes(behavior)) throw new HttpError(400, `behavior must be one of ${allowed.join(', ')}`);
    if (behavior === 'answer') requireAnswers(answers, request.input.questions);
    pending.settle(id, behavior === 'terminal' ? null : { behavior, answers });
    if (behavior === 'deny') sessions.denied(request.sessionId, request);
    sendJson(res, 200, { ok: true });
  }

  async function handleOpenSession(req, res, id) {
    requireToken(req, uiToken);
    const target = sessions.target(id);
    if (!target) throw new HttpError(409, 'this session has ended');
    if (!openSession || !isSessionId(id)) throw new HttpError(400, 'this session cannot be opened');
    sendJson(res, 200, { result: await openSession(target) });
  }

  async function handleSend(req, res, id) {
    requireToken(req, uiToken);
    const { text, mode } = await readJson(req);
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'the message is empty');
    if (text.length > MAX_MESSAGE) throw new HttpError(413, `the message is over ${MAX_MESSAGE} characters`);
    if (mode !== 'steer' && mode !== 'queue') throw new HttpError(400, 'mode must be steer or queue');
    if (!sessions.send(id, text.trim(), mode)) throw new HttpError(409, 'this session is not connected');
    sendJson(res, 200, { ok: true });
  }

  function handleCancel(req, res, id, messageId) {
    requireToken(req, uiToken);
    if (!sessions.cancel(id, messageId)) throw new HttpError(409, 'already delivered');
    sendJson(res, 200, { ok: true });
  }

  const snapshot = () => ({
    requests: pending.list(),
    sessions: sessions.list().map((session) => ({ ...session, canOpen: Boolean(openSession) && isSessionId(session.id) })),
  });

  /** Newline-delimited JSON: everything now, then again after every change. */
  function handleStream(req, res) {
    requireToken(req, uiToken);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/x-ndjson' });
    let timer = null;
    const push = () => {
      timer = null;
      res.write(`${JSON.stringify(snapshot())}\n`);
    };
    const schedule = () => (timer ??= setTimeout(push, PUSH_DELAY_MS));
    push();
    pending.on('change', schedule);
    sessions.on('change', schedule);
    res.on('close', () => {
      clearTimeout(timer);
      pending.off('change', schedule);
      sessions.off('change', schedule);
    });
  }

  let listing = null;
  function refreshSessions() {
    if (!listSessions || listing) return;
    const startedAt = Date.now();
    listing = listSessions()
      .then((list) => sessions.applyList(list, startedAt))
      .catch((error) => console.error('Could not list sessions:', error.message))
      .finally(() => (listing = null));
  }
  sessions.on('unknown', refreshSessions); // a new session: find out its title
  const refresher = setInterval(refreshSessions, LIST_EVERY_MS);
  refreshSessions();

  async function route(req, res) {
    requireLocalHost(req);
    const { pathname } = new URL(req.url, 'http://localhost');
    const parts = pathname.split('/').slice(1);
    const matches = (method, ...pattern) =>
      req.method === method && parts.length === pattern.length && pattern.every((part, i) => part === null || part === parts[i]);

    if (matches('POST', 'hook')) return handleHook(req, res);
    if (matches('POST', 'wait')) return handleWait(req, res);
    if (matches('POST', 'api', 'requests', null, 'decision')) return handleDecision(req, res, parts[2]);
    if (matches('POST', 'api', 'sessions', null, 'open')) return handleOpenSession(req, res, parts[2]);
    if (matches('POST', 'api', 'sessions', null, 'messages')) return handleSend(req, res, parts[2]);
    if (matches('DELETE', 'api', 'sessions', null, 'messages', null)) return handleCancel(req, res, parts[2], parts[4]);
    if (matches('GET', 'api', 'state')) return handleStream(req, res);
    if (req.method === 'GET' && Object.hasOwn(ASSETS, pathname)) {
      const [file, type] = ASSETS[pathname];
      const body = await readFile(new URL(`../public/${file}`, import.meta.url));
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type });
      return res.end(body);
    }
    throw new HttpError(404, 'not found');
  }

  const server = createServer((req, res) => {
    route(req, res).catch((error) => {
      if (!(error instanceof HttpError)) console.error(error);
      if (res.headersSent) return res.destroy();
      sendJson(res, error.status ?? 500, { error: error.status ? error.message : 'internal error' });
    });
  });

  async function close() {
    clearInterval(refresher);
    sessions.close();
    pending.settleAll(null);
    // Let those replies flush; the page's stream would otherwise stay open forever.
    setTimeout(() => server.closeAllConnections(), 200);
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, pending, sessions, close };
}

function toHookOutput(answer, event) {
  if (answer === null) return {};
  if (answer.behavior === 'answer') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { ...event.tool_input, answers: answer.answers },
      },
    };
  }
  const decision = { behavior: answer.behavior };
  if (answer.behavior === 'deny') decision.message = 'The user denied this request.';
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}

function requireAnswers(answers, questions) {
  const complete = questions.every(({ question }) => typeof answers?.[question] === 'string' && answers[question].trim());
  if (!complete || Object.keys(answers).length !== questions.length) throw new HttpError(400, 'answer every question');
}

/** Blocks DNS rebinding: a website whose domain is re-pointed at 127.0.0.1. */
function requireLocalHost(req) {
  const { port } = req.socket.address();
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) {
    throw new HttpError(403, 'bad host');
  }
}

function requireToken(req, token) {
  const digest = (value) => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(digest(req.headers.authorization ?? ''), digest(`Bearer ${token}`))) {
    throw new HttpError(401, 'bad token');
  }
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'body too large');
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
  if (value === null || typeof value !== 'object') throw new HttpError(400, 'expected a JSON object');
  return value;
}

function sendJson(res, status, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
