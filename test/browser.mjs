// A page of the app in a real browser without a window, for the tests that press and play. It leaves the graphics card alone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
const found = [process.env.CHROME_PATH, ...roots.flatMap((d) => [`${d}\\Google\\Chrome\\Application\\chrome.exe`, `${d}\\Microsoft\\Edge\\Application\\msedge.exe`]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'].find((f) => f && fs.existsSync(f));

/** Gives { run, until, click, key, drag, size, close, errors }, or null when there is no browser here. `run` gives what a piece of the page's own JavaScript comes to. */
export async function browse(url, { width = 1280, height = 800 } = {}) {
  if (!found) return null;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-page-'));
  const child = spawn(found, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required', 'about:blank']);
  const ws = new WebSocket(await new Promise((resolve, reject) => {
    let log = '';
    child.stderr.on('data', (d) => { log += d; const m = log.match(/DevTools listening on (ws:\S+)/); if (m) resolve(m[1]); });
    child.once('exit', () => reject(new Error(`The browser closed early.\n${log}`)));
  }));
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('Could not talk to the browser.')); });
  const calls = new Map(), errors = [];
  let n = 0;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data), c = calls.get(m.id);
    if (c) { calls.delete(m.id); if (m.error) c.reject(new Error(m.error.message)); else c.resolve(m.result); } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  const send = (method, params, sessionId) => new Promise((resolve, reject) => { calls.set(++n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }), { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params = {}) => send(method, params, sessionId);
  const size = (w, h) => call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await call('Runtime.enable');
  await size(width, height);
  const run = async (expression) => {
    const { result, exceptionDetails: bad } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (bad) throw new Error(bad.exception?.description ?? bad.text);
    return result.value;
  };
  const until = async (what, expression, ms = 20e3) => {
    for (const end = Date.now() + ms; ;) { const is = await run(expression).catch(() => null); if (is) return is; if (Date.now() > end) throw new Error(`never on the page: ${what}`); await new Promise((r) => setTimeout(r, 40)); }
  };
  const mouse = (type, x, y, buttons = 0) => call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
  const at = (selector) => until(selector, `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r?.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`);
  await call('Page.navigate', { url });
  return {
    run, until, size, errors,
    /** With the mouse, in the middle of it, so what lies over it gets the click. */
    async click(selector) { const [x, y] = await at(selector); await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, 1); await mouse('mouseReleased', x, y); },
    async drag([x, y], [x2, y2]) { await mouse('mousePressed', x, y, 1); await mouse('mouseMoved', (x + x2) / 2, (y + y2) / 2, 1); await mouse('mouseMoved', x2, y2, 1); await mouse('mouseReleased', x2, y2); },
    async key(key, code = key, windowsVirtualKeyCode = 0, text) { await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text }); await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode }); },
    async picture(file) { fs.writeFileSync(file, Buffer.from((await call('Page.captureScreenshot', { format: 'jpeg', quality: 88 })).data, 'base64')); },
    async close() {
      const over = new Promise((r) => child.once('exit', r));
      await Promise.race([send('Browser.close').catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
      await Promise.race([over, new Promise((r) => setTimeout(r, 3000))]);
      if (child.exitCode === null) child.kill();
      await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    },
  };
}
