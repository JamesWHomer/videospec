// The queue as the app shows it, through the real command and server: what the human asks for goes first, stops and moves; and work outside.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-')), data = path.join(dir, '.videospec', 'film');
let server, port;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const web = async (url, body) => { const r = await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ok, ms = 20e3) => { const end = Date.now() + ms; for (;;) { let is; try { is = await ok(); } catch { /* being written */ } if (is) return is; if (Date.now() > end) assert.fail(`never: ${what}`); await nap(40); } };
/** What the page would show now. */
async function view() {
  const stop = new AbortController(), res = await fetch(`http://127.0.0.1:${port}/events`, { signal: stop.signal });
  let text = '';
  for await (const piece of res.body) { text += Buffer.from(piece); if (text.includes('\n\nevent: spec')) break; }
  stop.abort();
  return JSON.parse(text.match(/^event: state\ndata: (.*)$/m)[1]);
}
const rows = async () => (await view()).queue, row = async (what) => (await rows()).find((r) => r.what === what);
const shot = (body) => until('the frame', async () => { const { data } = await web('/frame', body); return data.state === 'done' && data; });
const begun = () => { try { return fs.readFileSync(path.join(dir, 'begun.txt'), 'utf8').trim().split('\n'); } catch { return []; } };
const size = (file) => { const { width, height } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', file])).streams[0]; return `${width}x${height}`; };
const grey = (file) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'scale=2:2:flags=area', '-pix_fmt', 'rgb24', '-frames:v', '1', '-f', 'rawvideo', '-'])[0];

before(async () => {
  fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n- three\n');
  // One second in one grey. `slow` milliseconds go by first, in twenty steps.
  fs.writeFileSync(path.join(dir, 'make.mjs'), `import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const [name, lum, slow, out, size, fps, frame, quality] = process.argv.slice(2), one = frame !== 'all';
fs.appendFileSync('begun.txt', [name, quality, frame, size].join(' ') + '\\n');
for (let i = 1; i <= 20; i++) { await new Promise((r) => setTimeout(r, slow / 20)); console.log(i + '/20'); }
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=' + size + ':r=' + fps + ':d=1,geq=lum=' + lum + ':cb=128:cr=128', ...(one ? ['-frames:v', '1'] : ['-pix_fmt', 'yuv420p']), out]);`);
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4950', '--size', '640x360', '--fps', '12', '--preview', '180', '--jobs', '1'], { cwd: dir, env: { ...process.env, VIDEOSPEC_QUICK: '0' } });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port;
});
after(async () => { await new Promise((r) => { server.once('exit', r); server.kill(); }); await nap(300); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
const make = (name, lum, slow) => ['--', process.execPath, 'make.mjs', name, String(lum), String(slow), '{out}', '{width}x{height}', '{fps}', '{frame}', '{quality}'];
const calm = () => until('nothing left to do', async () => !(await rows()).length);

test('a frame is drawn while a whole video renders, which goes on where it was', { timeout: 40e3 }, async () => {
  await Promise.all([cli('render', 'one', '--full', ...make('one', 60, 100)), cli('render', 'two', '--full', ...make('two', 120, 1500))]);
  assert.deepEqual((await web('/final', { height: 360 })).status, 200);
  await until('the slow part', () => begun().includes('two final all 640x360'));
  const film = await until('its row', () => row('The whole video'));
  assert.deepEqual([film.quality, film.work, film.human], ['full 640x360', 'rendering', true]);
  const { status, data: asked } = await web('/frame', { clip: 'one', local: 3 });
  assert.deepEqual([status, asked.state], [200, 'rendering'], 'it used to say that a render is already running');
  const line = await rows();
  assert.deepEqual(line.map((r) => [r.what, r.work, r.after?.what]), [['Frame 3', 'rendering', undefined], ['The whole video', 'paused', 'Frame 3']]);
  const done = await shot({ clip: 'one', local: 3 });
  assert.ok(Math.abs(grey(done.path) - 51) < 3, 'the grey of part one');
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).final.state, 'rendering', 'the video was still under way');
  await until('the video', () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).final.state === 'done');
  assert.equal(begun().filter((l) => l === 'two final all 640x360').length, 1, 'it did not start over');
  await calm();
});

test('a render can be moved to the front and stopped, and stays stopped', { timeout: 40e3 }, async () => {
  await cli('pause');
  const both = Promise.all([cli('render', 'one', ...make('one', 60, 100)), cli('render', 'two', ...make('two', 120, 100))]);
  await until('both in the queue', async () => (await rows()).length === 2);
  assert.deepEqual((await rows()).map((r) => [r.quality, r.work]), [['rough', 'waiting'], ['rough', 'waiting']]);
  const from = begun().length, last = (await rows())[1];
  assert.equal((await web('/queue', { key: last.key, do: 'front' })).status, 200);
  await until('it runs, though all else is paused', () => begun().length > from);
  assert.match(begun()[from], new RegExp(`^${last.what} `));
  const other = (await rows()).find((r) => r.what !== last.what);
  assert.equal((await web('/queue', { key: other.key, do: 'stop' })).status, 200);
  await cli('resume');
  assert.match((await both).find((r) => r.text.startsWith(other.what)).text, /the human stopped this in the app/);
  // Between two passes the queue is empty for a moment, so wait for the last one itself.
  await until('the one that was not stopped is as good as it gets', () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).clips[last.what].pass === 3);
  await calm();

  await cli('render', 'two', ...make('two', 120, 600));
  const sharper = await until('a sharper one', async () => (await rows()).find((r) => r.id === 'two' && r.quality !== 'rough'));
  await web('/queue', { key: sharper.key, do: 'stop' });
  await calm();
  await nap(300);
  assert.deepEqual([(await rows()).length, (await view()).parts.find((p) => p.id === 'two').made.enough], [0, true]);
  assert.equal((await web('/queue', { key: sharper.key, do: 'stop' })).status, 400);
});

test('what the agent starts does not count as a click', { timeout: 40e3 }, async () => {
  await cli('render', 'one', '--full', ...make('one', 60, 100));
  await calm();
  await cli('pause');
  const from = begun().length, both = Promise.all([cli('final', '360', 'one'), cli('time', 'one')]);
  await until('both in the queue', async () => (await rows()).length === 2);
  assert.deepEqual((await rows()).map((r) => [r.work, !!r.human]), [['waiting', false], ['waiting', false]]);
  await shot({ clip: 'one', local: 7 });
  assert.deepEqual(begun().slice(from), ['one final 7 640x360'], 'only what the human asked for ran');
  await cli('resume');
  assert.deepEqual((await both).map((r) => r.code), [0, 0]);
  await calm();
});

test('work outside is a row too, and is told when to step aside', { timeout: 40e3 }, async () => {
  assert.deepEqual(await cli('outside', 'hd', '--title', 'Full HD render', '--quality', '1920x1080', '--done', '895', '--of', '2952', '--left', '600'), { code: 0, text: 'go' });
  await cli('outside', 'ai', '--title', 'AI pass', '--state', 'waiting', '--why', 'the full HD render has the graphics card', '--starts', '600');
  const line = await rows(), [hd, ai] = line;
  assert.deepEqual([hd.what, hd.quality, hd.work, hd.outside, hd.done, hd.of, Math.round(hd.progress * 100)], ['Full HD render', '1920x1080', 'rendering', true, 895, 2952, 30]);
  assert.ok(hd.left > 590 && hd.left <= 600);
  assert.deepEqual([line.length, ai.work, ai.why], [2, 'waiting', 'the full HD render has the graphics card']);
  assert.equal((await web('/queue', { key: hd.key, do: 'stop' })).status, 400, 'it is not ours to stop');

  await cli('render', 'three', '--full', ...make('three', 180, 800));
  const work = cli('render', 'three', '--full', ...make('three', 180, 800));
  await until('it renders', () => row('three'));
  assert.equal((await cli('outside', 'hd', '--done', '900')).text, 'go', 'nobody waits for what the agent renders');
  await web('/frame', { clip: 'three', local: 5 });
  assert.equal((await cli('outside', 'hd', '--done', '901')).text, 'hold');
  await shot({ clip: 'three', local: 5 });
  assert.equal((await cli('outside', 'hd', '--done', '902')).text, 'go');
  assert.deepEqual([(await row('Full HD render')).of, (await row('Full HD render')).quality], [2952, '1920x1080'], 'what was said once need not be said again');
  await work;
  await cli('outside', 'hd', 'done');
  await cli('outside', 'ai', '--state', 'done');
  await calm();
  assert.equal((await cli('outside', 'new')).code, 1);
  assert.equal((await cli('outside', 'new', '--title', 'x', '--state', 'odd')).code, 1);
  assert.deepEqual(await cli('outside', 'new', '--title', 'x', '-s', path.join(dir, 'other.md')), { code: 0, text: 'go' });
});

test('a file plays, and its command draws single frames and the full quality video', { timeout: 40e3 }, async () => {
  const file = path.join(dir, 'graded.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=426x240:r=12:d=1,geq=lum=200:cb=128:cr=128', '-pix_fmt', 'yuv420p', file]);
  await cli('use', 'one', file);
  assert.equal((await view()).parts.find((p) => p.id === 'one').made.draws, false);
  const plain = await shot({ clip: 'one', local: 4 });
  assert.deepEqual([plain.plain, size(plain.path)], [true, '426x240'], 'from the file, at its own size');

  const from = begun().length, used = await cli('use', 'one', file, ...make('one', 60, 100));
  assert.equal(used.code, 0, used.text);
  assert.equal(begun().length, from, 'the command has nothing to do for the preview');
  const thumb = path.join(dir, 'thumb.jpg');
  fs.writeFileSync(thumb, Buffer.from(await (await fetch(`http://127.0.0.1:${port}${(await view()).parts.find((p) => p.id === 'one').thumb}`)).arrayBuffer()));
  assert.ok(Math.abs(grey(thumb) - 214) < 6, 'the file is what plays');
  const drawn = await shot({ clip: 'one', local: 4 });
  assert.deepEqual([drawn.plain, size(drawn.path), begun().at(-1)], [undefined, '640x360', 'one final 4 640x360']);
  assert.equal((await cli('final', '360', 'one')).code, 0);
  assert.equal(begun().at(-1), 'one final all 640x360');
  assert.equal((await cli('use', 'one', file, '--', 'no', 'place', 'for', 'it')).code, 1);
  assert.ok(fs.existsSync(file));
});
