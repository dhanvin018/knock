import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./taskbar.ps1', import.meta.url));
const RESTART_MS = 10_000;

/**
 * Calls onChange({ fullScreen, taskbar }) now and whenever it changes, in physical pixels.
 * Without it Knock still works; Tapper just can't stand on the taskbar. Returns a stop function.
 */
export function watchTaskbar(onChange) {
  if (process.platform !== 'win32' || process.env.KNOCK_TASKBAR === 'off') return () => {};
  let stopped = false;
  let child = null;
  let timer = null;

  function start() {
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-ParentId', String(process.pid)],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    );
    child.on('error', () => {}); // 'close' follows
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (stopped) return;
      try {
        onChange(JSON.parse(line));
      } catch (error) {
        console.error('Could not use a taskbar update:', error.message);
      }
    });
    child.on('close', () => {
      if (!stopped) timer = setTimeout(start, RESTART_MS);
    });
  }
  start();
  return () => {
    stopped = true;
    clearTimeout(timer);
    child.kill();
  };
}
