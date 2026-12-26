// A part that comes picture by picture: what is asked for first, what the video shows meanwhile, and how it goes on.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planar, wanted } from '../.claude/skills/videospec/reel.mjs';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ok, ms = 20e3) => { const end = Date.now() + ms; for (;;) { let is; try { is = await ok(); } catch { /* being written */ } if (is) return is; if (Date.now() > end) assert.fail(`never: ${what}`); await nap(30); } };

test('colors become what video players expect', () => {
  const of = (...rgb) => { const b = planar(Buffer.from([...rgb, 255, ...rgb, 255, ...rgb, 255, ...rgb, 255]), 2, 2); return [b[0], b[4], b[5]]; };
  assert.deepEqual(of(0, 0, 0), [16, 128, 128]);
  assert.deepEqual(of(255, 255, 255), [235, 128, 128]);
  assert.deepEqual(of(255, 0, 0), [63, 102, 240]);
  assert.deepEqual(of(0, 0, 255), [32, 240, 118]);
});

test('the frame on screen comes first, then the rest around it', () => {
  const rough = wanted({ frames: 48, fps: 24, from: 21, look: 'rough', step: 4, came: new Set() });
  assert.deepEqual(rough.slice(0, 7), [21, 16, 32, 0, 20, 24, 28]);
  assert.deepEqual([...rough].sort((a, b) => a - b), [0, 4, 8, 12, 16, 20, 21, 24, 28, 32, 36, 40, 44]);
  const good = wanted({ frames: 60, fps: 24, from: 10, look: 'good', step: 4, came: new Set([11]) });
  assert.deepEqual(good.slice(0, 26), [10, ...Array.from({ length: 23 }, (_, i) => 12 + i), 36, 38]);
  assert.equal(good.length, 59);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-')), port = 20000 + Math.floor(Math.random() * 20000);
let server;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const web = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const state = () => JSON.parse(fs.readFileSync(path.join(dir, '.videospec', 'spec', 'state.json'), 'utf8'));
const drawn = (look) => fs.readFileSync(path.join(dir, `${look}.txt`), 'utf8').trim().split(/\s+/).map(Number);
/** How bright a frame of the video on screen is. The command below draws frame n as n * 4 in the rough look, and 40 more in the good one. */
const bright = (n) => { const s = state(); return execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(dir, '.videospec', 'spec', `preview-${s.timeline.version}.mp4`), '-vf', `select=eq(n\\,${n}),format=gray,scale=2:2:flags=area`, '-frames:v', '1', '-f', 'rawvideo', '-'])[0]; };

before(async () => {
  fs.writeFileSync(path.join(dir, 'spec.md'), '# Film\n\n## One\n\nSomething.\n');
  fs.writeFileSync(path.join(dir, 'draw.mjs'), `
import fs from 'node:fs'; import net from 'node:net'; import { execFileSync } from 'node:child_process';
const [out, w, h, fps, pass, live] = process.argv.slice(2);
if (live === '0') { fs.appendFileSync('full.txt', pass + ' '); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=white:s=' + w + 'x' + h + ':r=' + fps + ':d=4', out]); process.exit(); }
const line = net.connect(Number(live), '127.0.0.1'); let look = null, todo = [], rest = '';
line.on('data', (d) => { const ls = (rest + d).split('\\n'); rest = ls.pop(); for (const l of ls) { const m = JSON.parse(l); if (m.play) { look = m.play; console.log('settings Look: ' + look); line.write(JSON.stringify({ frames: 96, width: 0, height: 0, bytes: 0 }) + '\\n'); } if (m.draw) todo = m.draw; } });
line.on('error', () => {}).on('close', () => process.exit());
setInterval(() => { if (!todo.length) return; const n = todo.shift(); fs.appendFileSync(look + '.txt', n + ' '); const v = Math.min(255, n * 2 + (look === 'good' ? 40 : 0)), b = Buffer.alloc(w * h * 4, v); line.write(JSON.stringify({ frame: n, width: +w, height: +h, bytes: b.length }) + '\\n'); line.write(b); }, 25);
`);
  server = spawn(process.execPath, [TOOL, 'open', 'spec.md', '--no-browser', '--port', String(port), '--size', '320x180', '--fps', '24'], { cwd: dir, stdio: 'ignore' });
  await until('the server is up', async () => (await fetch(`http://127.0.0.1:${port}/`)).ok);
  await web('/settings', { preview: 180 });
});
after(async () => { await new Promise((r) => { server.once('exit', r); server.kill(); }); await nap(300); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('a part is there roughly before it is done, follows the human, and gets better on its own', async () => {
  const done = cli('render', 'one', '--', 'node', 'draw.mjs', '{out}', '{width}', '{height}', '{fps}', '{pass}', '{live}');
  await until('the first look at it', () => state().timeline.total === 96);
  assert.ok(drawn('rough').length < 25, `it was shown after ${drawn('rough').length} pictures`);
  assert.ok(bright(90) > 100, 'a frame that has not come yet is not filled in');
  const text = (await done).text;
  assert.match(text, /a rough version, 96 frames/);
  assert.equal(new Set(drawn('rough')).size, 24);
  const near = (n, want) => { const is = bright(n); assert.ok(Math.abs(is - want) < 5, `frame ${n} is ${is}, not about ${want}`); };
  assert.equal((await web('/at', { id: 'one', playing: false, frame: 60 })).status, 200);
  await until('the good look has started', () => drawn('good').length > 2);
  await until('it draws what is on screen', () => { const g = drawn('good'); return g.includes(60) && g.includes(61) && g.includes(62); });
  assert.ok(drawn('good').indexOf(60) < 24, 'the frame on screen had to wait');
  await until('the full look came last', () => state().clips.one.pass === 4);
  assert.deepEqual(new Set(drawn('good')).size, 96);
  assert.equal(fs.readFileSync(path.join(dir, 'full.txt'), 'utf8'), '4 ');
  await until('it is in the video', () => { const s = state(); return s.timeline.segs[0].ver === s.clips.one.ver; });
  near(50, 255);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.videospec', 'spec', 'tmp')).filter((f) => f.endsWith('.raw')), []);
});

test('changed again, a part shows its new self and not the old one', async () => {
  await fs.promises.rm(path.join(dir, 'rough.txt'));
  const done = cli('render', 'one');
  await until('the first look at it', () => state().clips.one.pass === 1);
  assert.ok(bright(80) < 190, 'the old picture is still there');
  await done;
});
