import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { PendingRequests } from './pending.js';

const MAX_BODY_BYTES = 5 * 1024 * 1024;

// These need an answer (updatedInput), not just "allow", so the terminal keeps them.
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
export function createApp({ hookToken, uiToken, timeoutMs = 9 * 60 * 1000 }) {
  if (hookToken === uiToken) throw new Error('hookToken and uiToken must differ');
  const pending = new PendingRequests({ timeoutMs });

  async function handleHook(req, res) {
    requireToken(req, hookToken);
    const event = await readJson(req);
    if (event.hook_event_name !== 'PermissionRequest' || typeof event.tool_name !== 'string') {
      throw new HttpError(400, 'expected a PermissionRequest event');
    }
    if (TERMINAL_ONLY_TOOLS.has(event.tool_name)) return sendJson(res, 200, {});

    const { id, decision } = pending.add({
      tool: event.tool_name,
      input: event.tool_input ?? {},
      cwd: event.cwd ?? '',
      sessionId: event.session_id ?? '',
      receivedAt: Date.now(),
    });
    // Claude Code hung up (interrupted, or answered elsewhere): drop the card.
    res.on('close', () => pending.settle(id, null));

    const behavior = await decision;
    if (!res.destroyed) sendJson(res, 200, toHookOutput(behavior));
  }

  async function handleDecision(req, res, id) {
    requireToken(req, uiToken);
    const { behavior } = await readJson(req);
    if (behavior !== 'allow' && behavior !== 'deny') {
      throw new HttpError(400, 'behavior must be allow or deny');
    }
    if (!pending.settle(id, behavior)) throw new HttpError(409, 'no longer waiting');
    sendJson(res, 200, { ok: true });
  }

  /** Newline-delimited JSON: the full list now, then again on every change. */
  function handleStream(req, res) {
    requireToken(req, uiToken);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/x-ndjson' });
    const push = () => res.write(`${JSON.stringify(pending.list())}\n`);
    push();
    pending.on('change', push);
    res.on('close', () => pending.off('change', push));
  }

  async function route(req, res) {
    requireLocalHost(req);
    const { pathname } = new URL(req.url, 'http://localhost');
    const decisionId = pathname.match(/^\/api\/requests\/([\w-]+)\/decision$/)?.[1];

    if (req.method === 'POST' && pathname === '/hook') return handleHook(req, res);
    if (req.method === 'POST' && decisionId) return handleDecision(req, res, decisionId);
    if (req.method === 'GET' && pathname === '/api/requests') return handleStream(req, res);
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
    pending.settleAll(null);
    // Let those replies flush; the page's stream would otherwise stay open forever.
    setTimeout(() => server.closeAllConnections(), 200);
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, pending, close };
}

function toHookOutput(behavior) {
  if (behavior === null) return {};
  const decision = { behavior };
  if (behavior === 'deny') decision.message = 'The user denied this request.';
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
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
