// Holds programs back: stops them where they are, lets them go on, and keeps the running ones to a share
// of the graphics card. A program is held with everything it started. On Windows a small helper does it
// (share.ps1), because Node cannot; elsewhere the system's own stop and continue signals do.
import { spawn, execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WINDOWS = process.platform === 'win32';

/** Gives { set(limit, run, hold), trouble() }. `run` is [{ pid, waited }], where somebody waits for `waited` ones; `hold` is [pid]. */
export const sharing = () => (WINDOWS ? helper() : signals());

function helper() {
  let child = null, said = '', trouble = null;
  const start = () => {
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(path.dirname(fileURLToPath(import.meta.url)), 'share.ps1')], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let text = '';
    child.stderr.on('data', (d) => (text = (text + d).slice(-2000)));
    child.stdin.on('error', () => {});
    child.on('error', (e) => { trouble = e.message; child = null; });
    child.on('exit', (code) => { child = null; if (code) trouble = text.trim() || `the helper stopped with code ${code}`; });
  };
  return {
    trouble: () => trouble,
    set(limit, run, hold) {
      if (!child && (trouble || !(run.length + hold.length))) return; // it also ends what still renders when videospec is stopped
      const line = `${limit}|${run.map((r) => `${r.pid}${r.waited ? '!' : ''}`).join(' ')}|${hold.join(' ')}`;
      if (!child) { start(); said = ''; }
      if (line !== said) child?.stdin.write(`${(said = line)}\n`);
    },
  };
}

function signals() {
  let limit = 100, run = [], hold = [], timer = null, stopped = new Set();
  const kids = () => new Promise((ok) => execFile('ps', ['-A', '-o', 'pid=,ppid='], (e, out) => {
    const under = new Map();
    for (const l of (out ?? '').trim().split('\n')) { const [pid, parent] = l.trim().split(/\s+/).map(Number); under.set(parent, [...(under.get(parent) ?? []), pid]); }
    const all = (pid) => [pid, ...(under.get(pid) ?? []).flatMap(all)];
    ok((roots) => roots.flatMap(all));
  }));
  const send = (pid, signal) => { try { process.kill(pid, signal); } catch { /* it has ended */ } };
  const stop = (pids) => { for (const p of pids) if (!stopped.has(p)) { send(p, 'SIGSTOP'); stopped.add(p); } };
  const go = (pids) => { for (const p of pids) if (stopped.delete(p)) send(p, 'SIGCONT'); };
  const free = () => go([...stopped]);
  process.once('exit', () => { for (const p of new Set([...run.map((r) => r.pid), ...hold, ...stopped])) send(p, 'SIGTERM'); free(); });
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(s, () => process.exit());
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  /** There is no way to read what one program uses of the card on every system, so the share is of time: 50 is running half of it. */
  async function loop() {
    let all, look = 0;
    while (hold.length || (limit < 100 && run.length)) {
      if (Date.now() > look) { all = await kids(); look = Date.now() + 400; }
      const on = all(run.map((r) => r.pid)), off = all(hold);
      go([...stopped].filter((p) => !off.includes(p) && !on.includes(p)));
      stop(off);
      go(on);
      if (limit < 100) for (const { pid, waited } of run) if (!waited) for (const p of all([pid])) try { os.setPriority(p, 15); } catch { /* it has ended */ }
      await wait(limit < 100 ? 1.6 * limit : 160);
      if (limit < 100) { stop(on); await wait(160 - 1.6 * limit); }
    }
    free();
    timer = null;
  }
  return { trouble: () => null, set(...now) { [limit, run, hold] = now; if (hold.length || (limit < 100 && run.length)) timer ??= loop(); } };
}
