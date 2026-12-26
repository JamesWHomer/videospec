#!/usr/bin/env node
// Turns a web page into a video, frame by exact frame, with the Chrome or Edge already installed.
//
//   node capture.mjs page.html --out {out} --width {width} --height {height} --fps {fps} [--quality {quality}] [--frame {frame}] [--any key=value]
//
// The page sets:   window.duration = 4                      seconds
//                  window.renderAt = (t) => canvas          draw the moment t; may be async
//                  window.renderSound = (audio) => {}       optional: its sound, on the same clock. `audio` is an
//                                                           OfflineAudioContext as long as the clip; may be async
// With --frame and a number, --out is a .png of that one frame.
// Return the canvas when the whole picture is one canvas (fast). Return nothing to screenshot the page.
// Every flag is also in the page's URL query, so one page can hold many scenes: --scene storm
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const flags = { width: 854, height: 480, fps: 24, quality: 'preview', tabs: 4 };
let page;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i]; else page ??= argv[i];
if (!page || !flags.out) { console.error('capture.mjs page.html --out file.mp4 [--width --height --fps --quality --tabs --root folder --anything value]'); process.exit(1); }
page = path.resolve(page);
const root = path.resolve(flags.root ?? path.dirname(page)); // served to the page; widen it to reach shared files
const [width, height, fps] = [flags.width, flags.height, flags.fps].map(Number);
const one = /^\d+$/.test(flags.frame ?? '') ? Number(flags.frame) : null;

const pf = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
const browser = [
  process.env.CHROME_PATH,
  ...pf.flatMap((d) => [`${d}\\Google\\Chrome\\Application\\chrome.exe`, `${d}\\Microsoft\\Edge\\Application\\msedge.exe`]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
].find((f) => f && fs.existsSync(f));
if (!browser) { console.error('No Chrome or Edge found. Set CHROME_PATH.'); process.exit(1); }

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2' };
const files = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => files.listen(0, '127.0.0.1', r));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-'));
let chrome;
async function launch(...extra) {
  chrome = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(profile, String(extra))}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
    '--force-color-profile=srgb', '--force-device-scale-factor=1', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...extra, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  return new WebSocket(await new Promise((resolve, reject) => {
    let log = '';
    chrome.stderr.on('data', (d) => { log += d; const m = log.match(/DevTools listening on (ws:\S+)/); if (m) resolve(m[1]); });
    chrome.on('exit', () => reject(new Error(`The browser closed early.\n${log}`)));
  }));
}

/** Opens the browser and returns { call, run, close, said }. */
async function connect(...extra) {
  const ws = await launch(...extra);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('Could not talk to the browser.')); });
  let n = 0;
  const calls = new Map(), said = [];
  let broke;
  const broken = new Promise((_, j) => { broke = j; });
  broken.catch(() => {});
  ws.onclose = () => broke(new Error('The browser closed.'));
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const c = calls.get(m.id); calls.delete(m.id); m.error ? c.reject(new Error(m.error.message)) : c.resolve(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') broke(new Error(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Runtime.consoleAPICalled' && /error|warning/.test(m.params.type)) said.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  const call = (method, params = {}, sessionId) => Promise.race([broken, new Promise((resolve, reject) => { calls.set(++n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params, sessionId })); })]);
  const run = async (session, expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const close = async () => { ws.onclose = null; const gone = new Promise((r) => (chrome.exitCode === null ? chrome.once('exit', r) : r())); await call('Browser.close').catch(() => {}); await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]); };
  return { call, run, close, said };
}

/** On Windows, Vulkan compiles heavy shaders many times faster than the default. Use it when a real GPU answers. */
async function start() {
  if (process.platform !== 'win32') return connect();
  const tab = await connect('--use-angle=vulkan').catch(() => null);
  if (!tab) return connect();
  const { targetId } = await tab.call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await tab.call('Target.attachToTarget', { targetId, flatten: true });
  const gpu = await tab.run(sessionId, `(() => { const g = document.createElement('canvas').getContext('webgl2'); return g ? g.getParameter(g.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? g.RENDERER) : ''; })()`);
  if (/vulkan/i.test(gpu) && !/swiftshader/i.test(gpu)) return tab;
  await tab.close();
  return connect();
}

let code = 0;
try {
  const { call, run, close, said } = await start();

  const query = new URLSearchParams(flags);
  query.delete('out');
  query.delete('frame');
  const url = `http://127.0.0.1:${files.address().port}/${path.relative(root, page).split(path.sep).map(encodeURIComponent).join('/')}?${query}`;
  const open = async () => {
    const { targetId } = await call('Target.createTarget', { url: 'about:blank', newWindow: true, width, height });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    await call('Runtime.enable', {}, sessionId);
    await call('Page.enable', {}, sessionId);
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await call('Page.navigate', { url }, sessionId);
    await run(sessionId, `new Promise((ok, no) => { let looks = 3000; (function look() {
      if (document.readyState === 'complete' && window.renderAt && window.duration) document.fonts.ready.then(() => ok());
      else if (!looks--) no(new Error('The page never set window.renderAt and window.duration.')); else setTimeout(look, 20); })(); })`);
    return sessionId;
  };

  const first = await open();
  const total = Math.max(1, Math.round((await run(first, 'window.duration')) * fps));
  const type = flags.quality === 'final' ? 'png' : 'jpeg';
  const shoot = async (tab, i, type) => {
    let data = await run(tab, `(async () => { const c = await window.renderAt(${i} / ${fps}, ${i}); return c?.toDataURL ? c.toDataURL('image/${type}', .96).split(',')[1] : null; })()`);
    data ??= (await call('Page.captureScreenshot', { format: type, ...(type === 'jpeg' ? { quality: 96 } : {}), optimizeForSpeed: true }, tab)).data;
    return Buffer.from(data, 'base64');
  };
  if (one !== null) fs.writeFileSync(flags.out, await shoot(first, Math.min(one, total - 1), 'png'));
  else {
    const tabs = [first, ...(await Promise.all(Array.from({ length: Math.min(Number(flags.tabs), total) - 1 }, open)))];

    const bytes = await run(first, `(async () => {
      if (!window.renderSound) return 0;
      const audio = new OfflineAudioContext(2, Math.round(${total} / ${fps} * 48000), 48000);
      await window.renderSound(audio);
      const made = await audio.startRendering(), l = made.getChannelData(0), r = made.getChannelData(1), both = new Float32Array(l.length * 2);
      for (let i = 0; i < l.length; i++) { both[i * 2] = l[i]; both[i * 2 + 1] = r[i]; }
      return (window.__sound = new Blob([both])).size;
    })()`);
    const tone = `${flags.out}.f32`;
    if (bytes) {
      fs.writeFileSync(tone, '');
      for (let at = 0; at < bytes; at += 6e6) fs.appendFileSync(tone, Buffer.from(await run(first, `new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.readAsDataURL(window.__sound.slice(${at}, ${at + 6e6})); })`), 'base64'));
    }

    const encoder = spawn(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', type === 'png' ? 'png' : 'mjpeg', '-i', '-',
      ...(bytes ? ['-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', tone, '-map', '0:v', '-map', '1:a', '-c:a', 'alac'] : []), '-c:v', 'libx264', '-preset', 'veryfast',
      '-crf', flags.quality === 'final' ? '6' : '14', '-vf', `scale=${width}:${height}:out_color_matrix=bt709:out_range=tv,format=yuv420p`, '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', flags.out], { stdio: ['pipe', 'inherit', 'inherit'] });
    const encoded = new Promise((r, j) => encoder.on('close', (c) => (c ? j(new Error('ffmpeg failed')) : r())));
    encoded.catch(() => {});
    encoder.stdin.on('error', () => {});
    let full = null; // set while the encoder is catching up

    // Tabs take frames as they come free; frames go to the encoder in order.
    const ready = new Map();
    let next = 0, written = 0;
    await Promise.all(tabs.map(async (tab) => {
      while (next < total) {
        if (full) { await Promise.race([full, encoded]); continue; }
        if (next - written > 48) { await new Promise((r) => setTimeout(r, 4)); continue; }
        const i = next++;
        ready.set(i, await shoot(tab, i, type));
        while (ready.has(written)) {
          const frame = ready.get(written);
          ready.delete(written++);
          if (!encoder.stdin.write(frame)) full ??= new Promise((r) => encoder.stdin.once('drain', () => { full = null; r(); }));
        }
        console.log(`${written}/${total}`);
      }
    }));
    encoder.stdin.end();
    await encoded;
    fs.rmSync(tone, { force: true });
  }
  if (said.length) console.log([...new Set(said)].slice(0, 10).join('\n'));
  await close();
} catch (e) {
  console.error(e.message);
  code = 1;
  chrome?.kill();
  await new Promise((r) => setTimeout(r, 300));
}
files.close();
await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}); // the browser may hold it a little longer; what was captured is no worse for it
process.exit(code);
