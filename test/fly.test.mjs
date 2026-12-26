// Flying through a paused moment: the wire on its own, and a whole flight with a command that draws one colour.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reader, door, lane, viewpoint, area } from '../.claude/skills/videospec/fly.mjs';
import { between } from '../.claude/skills/videospec/ui/warp.js';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ok, ms = 15e3) => { const end = Date.now() + ms; for (;;) { let is; try { is = await ok(); } catch { /* being written */ } if (is) return is; if (Date.now() > end) assert.fail(`never: ${what}`); await nap(30); } };
const picture = (n, more = {}) => Buffer.concat([Buffer.from(`${JSON.stringify({ width: 2, height: 1, bytes: 8, samples: 1, of: 4, n, ...more })}\n`), Buffer.alloc(8, n)]);

test('pictures are read whole, however they are cut up', () => {
  const all = Buffer.concat([picture(1), picture(10), picture(3)]); // 10 is also the end of a line
  for (const size of [1, 7, 100, all.length]) {
    const got = [], read = reader((head, data) => got.push([head.n, [...data]]));
    for (let i = 0; i < all.length; i += size) read(all.subarray(i, i + size));
    assert.deepEqual(got, [1, 10, 3].map((n) => [n, Array(8).fill(n)]));
  }
  assert.throws(() => reader(() => {})(picture(1, { width: 5 })), /does not add up/);
  const deep = [];
  reader((head, data) => deep.push(data.length))(Buffer.concat([picture(1, { bytes: 12, depth: { width: 2, height: 1 } }), Buffer.alloc(4)]));
  assert.deepEqual(deep, [12]);
});

const camera = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1];
test('only a real camera and a real area get through', () => {
  assert.deepEqual(viewpoint({ camera, extra: 1 }), { camera });
  for (const bad of [{}, { camera: [1] }, { camera: camera.map(String) }, { camera: camera.map(() => 1e9) }]) assert.equal(viewpoint(bad), null);
  assert.deepEqual(area([0.5, 0, 0.5, 1]), [0.5, 0, 0.5, 1]);
  for (const bad of [null, [0, 0, 1], [0.6, 0, 0.5, 1], [0, 0, 0, 1], [-0.1, 0, 0.5, 1]]) assert.equal(area(bad), null);
});

test('what one camera sees is placed right for another', () => {
  const at = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
  const left = [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 4, 5, 6, 1], point = [0.5, -0.2, -3], world = at(left, point);
  assert.deepEqual(world, [1, 5.5, 5.8]);
  assert.deepEqual(at([...between(left, camera)], point).map((x) => +x.toFixed(5)), [-3, 0.5, -0.2]);
  assert.deepEqual([...between(left, left)].map((x) => +x.toFixed(5) + 0), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
});

test('what is said before the command is there reaches it, and a page that is behind gets the newest picture', async () => {
  const got = [], wire = await door({ crop: 1 }, (head) => got.push(head.n), () => {});
  wire.tell({ n: 1 });
  const line = net.connect(wire.port, '127.0.0.1');
  let text = '';
  line.on('data', (d) => (text += d));
  await until('what was said', () => text === '{"crop":1}\n{"n":1}\n');
  line.write(picture(5));
  await until('a picture', () => got[0] === 5);
  wire.close();
  await until('it hangs up', () => line.destroyed || line.readableEnded);
  const said = [], res = { write: (d) => { said.push(d); return typeof d === 'string'; }, once: (_, f) => (res.drain = f), end() {} }, out = lane(res);
  for (const n of [1, 2, 3]) out.show({ n }, Buffer.alloc(1));
  res.drain();
  assert.deepEqual(said.filter((d) => typeof d === 'string'), ['{"n":1}\n', '{"n":3}\n']);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-'));
let server, port;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const web = (url, body, more) => fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...more });
before(async () => {
  fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n');
  // A film, or live: a picture in the colour of how far the camera went, again after every movement.
  fs.writeFileSync(path.join(dir, 'make.mjs'), `import net from 'node:net'; import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [out, w, h, fps, frame, live] = process.argv.slice(2);
if (live === '0' || live === undefined) process.exit(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=' + w + 'x' + h + ':r=' + fps + ':d=1', '-pix_fmt', 'yuv420p', out]).status);
fs.writeFileSync('flown.txt', [w, h, frame, process.pid].join(' '));
if (frame === '9') { console.error('no such moment'); process.exit(3); }
const line = net.connect(Number(live), '127.0.0.1'); let far = 0, crop = null, most = null, at = Number(frame);
const draw = (samples = 1) => { const b = Buffer.alloc(w * h * 4, far); line.write(JSON.stringify({ width: +w, height: +h, bytes: b.length, samples, of: 4, crop, most, frame: at }) + '\\n'); line.write(b); };
line.on('data', (d) => { for (const l of String(d).trim().split('\\n')) { const m = JSON.parse(l); far = m.camera?.[14] ?? far; crop = m.crop ?? crop; most = m.samples ?? most; at = m.frame ?? at; } draw(); if (most) setTimeout(draw, 60, 4); }).on('close', () => process.exit());`);
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4930', '--size', '640x360', '--fps', '24', '--preview', '180'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(dir, '.videospec', 'film', 'server.json'), 'utf8')).port;
  const make = (...more) => ['--', process.execPath, 'make.mjs', '{out}', '{width}', '{height}', '{fps}', '{frame}', ...more];
  await Promise.all([cli('render', 'one', '--full', ...make('{live}')), cli('render', 'two', '--full', ...make())]);
});
after(async () => { await new Promise((r) => { server.once('exit', r); server.kill(); }); await nap(300); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a flight: pictures come, the camera follows, and it ends when the page goes', async () => {
  const stop = new AbortController(), got = [], res = await web('/fly', { clip: 'one', local: 7 }, { signal: stop.signal }), read = reader((head, data) => got.push([head.width, head.height, data[0], ...head.crop]));
  (async () => { for await (const piece of res.body) read(Buffer.from(piece)); })().catch(() => {});
  await until('the first picture', () => got.length);
  assert.deepEqual(got[0], [320, 180, 0, 0, 0, 1, 1]);
  assert.equal((await web('/fly-to', { camera })).status, 200);
  await until('the picture from there', () => got.at(-1)[2] === 6);
  assert.equal((await web('/fly-to', { camera: 'x' })).status, 400);
  const [w, h, frame, pid] = fs.readFileSync(path.join(dir, 'flown.txt'), 'utf8').split(' ').map(Number);
  assert.deepEqual([w, h, frame], [320, 180, 7]);
  stop.abort();
  await until('the command ends', () => !alive(pid));
});

test('a boxed area is drawn large, in its own shape', async () => {
  const stop = new AbortController(), got = [], res = await web('/fly', { clip: 'one', local: 3, box: [0.5, 0.25, 0.25, 0.5] }, { signal: stop.signal }), read = reader((head) => got.push([head.width, head.height, ...head.crop]));
  (async () => { for await (const piece of res.body) read(Buffer.from(piece)); })().catch(() => {});
  await until('the first picture', () => got.length);
  assert.deepEqual(got[0], [888, 1000, 0.5, 0.25, 0.25, 0.5]);
  stop.abort();
  assert.equal((await web('/fly', { clip: 'one', local: 3, box: [0, 0, 2, 1] })).status, 400);
});

test('what cannot be flown through says why', async () => {
  assert.match((await (await web('/fly', { clip: 'two', local: 0 })).json()).error, /cannot be drawn live/);
  assert.match((await (await web('/fly', { clip: 'one', local: 999 })).json()).error, /not in the video/);
  assert.match(await (await web('/fly', { clip: 'one', local: 9 })).text(), /^\{"error":"The scene could not be shown\. .*no such moment/);
});

test('a paused frame gets as good as it can, rests, and goes on with the next one', async () => {
  const stop = new AbortController(), got = [], res = await web('/fly', { page: 'p', clip: 'one', local: 5, still: true }, { signal: stop.signal }), read = reader((head) => got.push([head.samples, head.frame, head.most]));
  (async () => { for await (const piece of res.body) read(Buffer.from(piece)); })().catch(() => {});
  await until('the best picture', () => got.at(-1)?.[0] === 4);
  assert.equal(got.at(-1)[2], 96);
  const pid = Number(fs.readFileSync(path.join(dir, 'flown.txt'), 'utf8').split(' ')[3]);
  await nap(200);
  assert.ok(alive(pid), 'it does not wait for the next frame');
  assert.equal((await web('/fly-to', { page: 'p', frame: 6 })).status, 200);
  await until('the next frame', () => got.at(-1)[1] === 6 && got.at(-1)[0] === 4);
  assert.equal(Number(fs.readFileSync(path.join(dir, 'flown.txt'), 'utf8').split(' ')[3]), pid);
  assert.equal((await web('/fly-to', { page: 'p', frame: 999 })).status, 400);
  stop.abort();
  await until('the command ends', () => !alive(pid));
});
