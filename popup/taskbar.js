import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const SCRIPT = fileURLToPath(new URL('./taskbar.ps1', import.meta.url));

/** Physical-pixel rectangles, or null when they can't be read; the popup works without them. */
export async function readTaskbar() {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await promisify(execFile)(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
      { timeout: 10_000, windowsHide: true },
    );
    return JSON.parse(stdout);
  } catch (error) {
    console.error('Could not read the taskbar:', error.message);
    return null;
  }
}
