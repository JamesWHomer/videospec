// Freezes a command and everything it started, to go on later from the same place.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Freeze these processes and all they have started. Resolves, once they are, with how to let them go on. */
export function freeze(pids) {
  return new Promise((resolve, reject) => {
    // A helper holds them for as long as the pause lasts. It must outlive this process, to let go when that is
    // killed. Windows ends what a process started along with it, but not what those started, so there it goes through a shell.
    const helper = process.platform === 'win32'
      ? spawn(`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${path.join(HERE, 'freeze.ps1')}" ${pids.join(',')}`, { shell: true, windowsHide: true })
      : spawn('sh', [path.join(HERE, 'freeze.sh'), ...pids.map(String)], { detached: true });
    const over = new Promise((r) => { helper.once('close', r); });
    let said = '', wrong = '';
    helper.stdin.on('error', () => {}); // it is gone already
    helper.stderr.on('data', (d) => { wrong += d; });
    helper.stdout.on('data', (d) => { if ((said += d).includes('held')) resolve(() => { helper.stdin.end(); return over; }); });
    helper.on('error', reject);
    helper.on('close', () => reject(new Error(wrong.trim() || 'The helper that pauses renders stopped.')));
  });
}
