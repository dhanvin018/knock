import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

/**
 * Requests waiting for a human. Each one is a promise that settles exactly
 * once: 'allow', 'deny', or null (no decision, so Claude Code asks in the
 * terminal as usual).
 */
export class PendingRequests extends EventEmitter {
  #entries = new Map();

  constructor({ timeoutMs }) {
    super();
    this.timeoutMs = timeoutMs;
  }

  add(details) {
    const id = randomUUID();
    const { promise, resolve } = Promise.withResolvers();
    const timer = setTimeout(() => this.settle(id, null), this.timeoutMs);
    this.#entries.set(id, { view: { id, ...details }, resolve, timer });
    this.emit('change');
    return { id, decision: promise };
  }

  /** Returns false if the request is unknown or was already settled. */
  settle(id, decision) {
    const entry = this.#entries.get(id);
    if (!entry) return false;
    this.#entries.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(decision);
    this.emit('change');
    return true;
  }

  settleAll(decision) {
    for (const id of [...this.#entries.keys()]) this.settle(id, decision);
  }

  list() {
    return [...this.#entries.values()].map((entry) => entry.view);
  }
}
