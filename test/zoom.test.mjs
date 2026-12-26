// What the human enlarges: only that area is drawn, before everything else, and it says honestly when there is nothing better.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { words } from '../.claude/skills/videospec/ui/queue.js';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-')), data = path.join(dir, '.videospec', 'film');
let server, port;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const web = async (url, body) => { const r = await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ok, ms = 40e3) => { const end = Date.now() + ms; for (;;) { let is; try { is = await ok(); } catch { /* being written */ } if (is) return is; if (Date.now() > end) assert.fail(`never: ${what}`); await nap(40); } };
async function view() {
  const stop = new AbortController(), res = await fetch(`http://127.0.0.1:${port}/events`, { signal: stop.signal });
  let text = '';
  for await (const piece of res.body) { text += Buffer.from(piece); if (text.includes('\n\nevent: spec')) break; }
  stop.abort();
  return JSON.parse(text.match(/^event: state\ndata: (.*)$/m)[1]);
}
/** What pages hear of single pictures. */
const heard = [];
const listening = new AbortController();
async function listen() {
  const res = await fetch(`http://127.0.0.1:${port}/events`, { signal: listening.signal });
  let text = '';
  try { for await (const piece of res.body) { text += Buffer.from(piece); let end; while ((end = text.indexOf('\n\n')) >= 0) { const [, name, said] = text.slice(0, end).match(/^event: (.*)\ndata: ([^]*)$/) ?? []; if (name === 'shot') heard.push(JSON.parse(said)); text = text.slice(end + 2); } } } catch { /* the end */ }
}
const rows = async () => (await view()).queue;
const begun = () => { try { return fs.readFileSync(path.join(dir, 'begun.txt'), 'utf8').trim().split('\n'); } catch { return []; } };
const slowly = (ms) => fs.writeFileSync(path.join(dir, 'slow.txt'), String(ms));
const size = (file) => { const { width, height } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', file])).streams[0]; return `${width}x${height}`; };
const box = [0.5, 0.25, 0.25, 0.25], calm = () => until('nothing left to do', async () => !(await rows()).length);

before(async () => {
  fs.writeFileSync(path.join(dir, 'film.md'), '- area\n- whole\n- file\n- broken\n');
  fs.writeFileSync(path.join(dir, 'make.mjs'), `import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const [name, out, size, fps, frame, area = '-'] = process.argv.slice(2), one = frame !== 'all';
fs.appendFileSync('begun.txt', [name, frame, area, size].join(' ') + '\\n');
if (one && name === 'broken') { console.error('Error: the lamp is missing'); process.exit(3); }
const slow = one ? Number(fs.readFileSync('slow.txt', 'utf8')) : 0;
for (let i = 1; i <= 20 && slow; i++) { await new Promise((r) => setTimeout(r, slow / 20)); console.log(i + '/20'); }
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=' + size + ':r=' + fps + ':d=1', ...(one ? ['-frames:v', '1'] : ['-pix_fmt', 'yuv420p']), out]);`);
  fs.writeFileSync(path.join(dir, 'ticks.mjs'), `import fs from 'node:fs'; for (let i = 1; !fs.existsSync('enough'); i++) { fs.writeFileSync('ticks.txt', String(i)); await new Promise((r) => setTimeout(r, 50)); }`);
  for (const [name, s] of [['small', '320x180'], ['big', '640x360']]) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=gray:s=${s}:r=12:d=1`, '-pix_fmt', 'yuv420p', path.join(dir, `${name}.mp4`)]);
  slowly(0);
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4850', '--size', '640x360', '--fps', '12', '--preview', '180', '--jobs', '1'], { cwd: dir, env: process.env });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port;
  listen();
  const make = (name, ...more) => ['--', process.execPath, 'make.mjs', name, '{out}', '{width}x{height}', '{fps}', '{frame}', ...more];
  await cli('direction', 'none');
  await cli('render', 'area', ...make('area', '{box}'));
  await cli('render', 'whole', ...make('whole'));
  await cli('use', 'file', 'small.mp4');
  await cli('render', 'broken', ...make('broken'));
  await calm();
});
after(async () => { listening.abort(); fs.writeFileSync(path.join(dir, 'enough'), ''); await new Promise((r) => { server.once('exit', r); server.kill(); }); await nap(300); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
const ended = (key) => until('its end', () => heard.find((s) => s.key === key && s.state !== 'rendering'));

test('only the area is drawn, as large as a screen shows it, by a command that can', { timeout: 60e3 }, async () => {
  assert.ok(begun().every((l) => !l.startsWith('area') || l.includes(' all all ')), 'the whole part has {box} as all');
  const { data: shot } = await web('/frame', { clip: 'area', local: 3, box });
  assert.deepEqual([shot.state, shot.box, shot.size.width, shot.size.height, shot.title], ['rendering', box, 1600, 900, 'The area you boxed']);
  const done = await ended(shot.key);
  assert.equal(done.state, 'done', done.error);
  assert.equal(begun().at(-1), 'area 3 0.5,0.25,0.75,0.5 1600x900');
  assert.equal(size(done.path), '1600x900');
  assert.equal((await fetch(`http://127.0.0.1:${port}/shot/${shot.key}/area.png`)).status, 200);
  assert.equal((await web('/frame', { clip: 'area', local: 3, box })).data.state, 'done', 'it is kept');
  for (const wrong of [[0, 0, 2, 1], [0.1, 0.1], 'all']) assert.equal((await web('/frame', { clip: 'area', local: 3, box: wrong })).status, 400);
});

test('any other command draws the whole frame, for the page to cut the area out of', { timeout: 60e3 }, async () => {
  const { data: shot } = await web('/frame', { clip: 'whole', local: 5, box });
  const done = await ended(shot.key);
  assert.deepEqual([done.state, done.box, size(done.path)], ['done', undefined, '640x360']);
  assert.equal((await web('/frame', { clip: 'whole', local: 5 })).data.key, shot.key, 'the same as the eye shows');
});

test('everything else stands still for it, and goes on when it is there or not wanted any more', { timeout: 90e3 }, async () => {
  const ticks = () => Number(fs.readFileSync(path.join(dir, 'ticks.txt'), 'utf8'));
  cli('run', '--', process.execPath, path.join(dir, 'ticks.mjs'));
  await until('the work of the agent', () => ticks() > 3);
  await cli('outside', 'film', '--title', 'Full HD', '--done', '3', '--of', '10', '--state', 'paused');
  slowly(60e3);
  const older = (await web('/frame', { clip: 'whole', local: 7 })).data;
  const mine = (await web('/frame', { clip: 'area', local: 7, box })).data;
  await until('its command', () => begun().at(-1).startsWith('area 7'));
  const line = await until('the others held', async () => { const l = await rows(); return l.find((r) => r.what === 'Other work of the agent')?.work === 'paused' && l; });
  assert.deepEqual([line[0].key, line[0].work], [`shot:${mine.key}`, 'rendering'], 'the newest click first');
  assert.notEqual(line.find((r) => r.key === `shot:${older.key}`).work, 'rendering');
  assert.match(words(line.find((r) => r.what === 'Other work of the agent')), /^Paused while your picture is drawn/);
  assert.match(words(line.find((r) => r.outside)), /^Paused at 30% while your picture is drawn/);
  await nap(300);
  const still = ticks();
  await nap(700);
  assert.equal(ticks(), still, 'it does not move');
  for (const { key } of [mine, older]) await web('/queue', { key: `shot:${key}`, do: 'stop' });
  assert.equal((await ended(mine.key)).state, 'gone');
  await until('it goes on', () => ticks() > still);
  // Asked for again, it is drawn again, though the stopped one may still be ending.
  slowly(0);
  const again = (await web('/frame', { clip: 'area', local: 7, box })).data;
  assert.equal(again.key, mine.key);
  await until('the picture', () => heard.find((s) => s.key === mine.key && s.state === 'done'));
  fs.writeFileSync(path.join(dir, 'enough'), ''); // the work of the agent ends
  await cli('outside', 'film', 'done');
  assert.match((await cli('outside', 'film', '--title', 'x', '--state', 'asleep')).text, /paused/);
});

test('it says when there is only a file, when that is rough, and when drawing failed', { timeout: 60e3 }, async () => {
  const { data: shot } = await web('/frame', { clip: 'file', local: 2, box });
  const done = shot.state === 'done' ? shot : await ended(shot.key);
  assert.deepEqual([done.state, done.plain, done.size.width, done.size.height], ['done', true, 320, 180]);
  const { data: bad } = await web('/frame', { clip: 'broken', local: 2, box });
  const failed = await ended(bad.key);
  assert.deepEqual([failed.state, failed.error], ['failed', 'Error: the lamp is missing']);
  assert.equal((await web('/frame', { clip: 'broken', local: 2, box })).data.state, 'rendering', 'it can be tried again');
  const isRough = async () => (await view()).parts.find((p) => p.id === 'file').made.rough;
  assert.equal(await isRough(), true, 'a small file');
  await cli('use', 'file', 'big.mp4');
  assert.equal(await isRough(), false);
  await cli('use', 'file', 'big.mp4', '--rough');
  assert.equal(await isRough(), true, 'the agent said so');
  await cli('use', 'file', 'big.mp4');
  assert.equal(await isRough(), false, 'and then no more');
});
