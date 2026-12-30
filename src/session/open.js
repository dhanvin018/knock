// Shows the Claude Code session behind a request: its existing window, or a new terminal.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const FOCUS_SCRIPT = fileURLToPath(new URL('./focus.ps1', import.meta.url));
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Session ids arrive over HTTP and end up on a command line, so check their shape. */
export const isSessionId = (id) => typeof id === 'string' && SESSION_ID.test(id);

/** Background sessions are still running, so attach to them. Others are resumed. */
export function claudeArguments(sessionId, session) {
  if (!isSessionId(sessionId)) throw new Error('Not a session id');
  if (session?.kind === 'background' && /^[\w-]+$/.test(session.id ?? '')) return ['attach', session.id];
  return ['--resume', sessionId];
}

/**
 * If Knock was itself started by Claude Code, its CLAUDE_* variables describe that session
 * and would confuse a new one. Otherwise they are the user's own settings and are kept.
 */
export function cleanEnvironment(env) {
  if (!env.CLAUDECODE) return { ...env };
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('CLAUDE')));
}

export function createSessionOpener({ listSessions, focusWindow, openTerminal }) {
  return async ({ sessionId, cwd }) => {
    if (!isSessionId(sessionId)) throw new Error('Not a session id');
    const session = (await listSessions()).find((item) => item.sessionId === sessionId);
    if (session) {
      const result = await focusWindow({ pid: session.pid ?? 0, name: session.name ?? '', folder: basename(cwd) });
      // 'blocked': the window exists but Windows refused to raise it. A second one would only confuse.
      if (result !== 'none') return result;
    }
    await openTerminal(claudeArguments(sessionId, session), existsSync(cwd) ? cwd : homedir());
    return 'opened';
  };
}

export async function listSessions() {
  const { stdout } = await run('claude', ['agents', '--json'], { timeout: 15_000, windowsHide: true });
  return JSON.parse(stdout);
}

async function focusWindow({ pid, name, folder }) {
  const { stdout } = await run(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', FOCUS_SCRIPT,
      '-ProcessId', String(pid), '-Name', name, '-Folder', folder],
    { timeout: 15_000, windowsHide: true },
  );
  return stdout.trim();
}

async function openTerminal(args, cwd) {
  const env = cleanEnvironment(process.env);
  // The folder is passed as cwd, not as an argument: wt.exe would split it at a semicolon.
  const child = spawn('wt.exe', ['-w', 'new', '-d', '.', 'claude', ...args], { cwd, env, detached: true, stdio: 'ignore' });
  await once(child, 'spawn');
  child.unref();
}

/** Undefined on systems where this isn't supported yet. */
export const openSession =
  process.platform === 'win32' ? createSessionOpener({ listSessions, focusWindow, openTerminal }) : undefined;
