// Rough first, then sharper by itself; and programs that really are held. Its server never thinks a part is quick.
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
const web = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const state = () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ok, ms = 15e3) => { const end = Date.now() + ms; for (;;) { let is; try { is = await ok(); } catch { /* being written */ } if (is) return is; if (Date.now() > end) assert.fail(`never: ${what}`); await nap(50); } };
const size = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };

before(async () => {
  fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n- three\n');
  // Notes what it was asked for, says what it is made with, and makes it. "wait" first ticks into a file, from a program of its own.
  fs.writeFileSync(path.join(dir, 'make.mjs'), `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [name, out, w, h, fps, pass, wait] = process.argv.slice(2);
fs.appendFileSync('asked.txt', [name, w, h, fps, pass].join(' ') + '\\n');
console.log('settings Samples: ' + pass * 8);
if (wait) spawnSync(process.execPath, ['-e', "const fs=require('fs');let n=0;setInterval(()=>{fs.appendFileSync('" + name + ".ticks','x');if(++n>=" + wait + ")process.exit()},20)"], { stdio: 'inherit' });
process.exit(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=' + w + 'x' + h + ':r=' + fps + ':d=1', '-pix_fmt', 'yuv420p', out]).status);`);
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4910', '--size', '640x360', '--fps', '24', '--preview', '320', '--jobs', '1'], { cwd: dir, env: { ...process.env, VIDEOSPEC_QUICK: '0' } });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port;
});
after(async () => { await new Promise((r) => { server.once('exit', r); server.kill(); }); await nap(300); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const make = (name, wait = '') => ['--', process.execPath, 'make.mjs', name, '{out}', '{width}', '{height}', '{fps}', '{pass}', String(wait)];
const asked = () => fs.readFileSync(path.join(dir, 'asked.txt'), 'utf8').trim().split('\n');

test('a part is shown rough, then gets better by itself up to the full look', async () => {
  const { text } = await cli('render', 'one', ...make('one'));
  assert.match(text, /^one: a rough version, 24 frames, 1\.00s, now in the video\. It gets sharper by itself/);
  await until('the best version', () => state().clips.one.pass === 4);
  assert.deepEqual(asked(), ['one 320 180 6 1', 'one 568 320 12 2', 'one 568 320 24 3', 'one 568 320 24 4']);
  const { made, frames } = state().clips.one;
  assert.deepEqual([frames, made.width, made.height, made.fps, made.settings], [24, 568, 320, 24, ['Samples: 32']]);
  assert.match((await cli('status')).text, /one {2}"one" {2}built {2}/);
});

test('without {pass} a command gets three, and --full waits for the best', async () => {
  const plain = ['--', process.execPath, 'make.mjs', 'two', '{out}', '{width}', '{height}', '{fps}', '0'];
  await cli('render', 'two', ...plain);
  await until('the best version', () => state().clips.two.pass === 3);
  assert.deepEqual(asked().filter((l) => l.startsWith('two')), ['two 320 180 6 0', 'two 568 320 12 0', 'two 568 320 24 0']);
  assert.match((await cli('render', 'two', '--full', ...plain)).text, /^two: 24 frames/);
  assert.equal(asked().length, 8);
});

test('what is on screen gets better first', async () => {
  await cli('pause');
  const both = Promise.all([cli('render', 'one', ...make('one')), cli('render', 'three', ...make('three'))]), from = asked().length;
  await web('/at', { id: 'three' });
  await nap(700); // both are in the queue
  await cli('resume');
  await both;
  await until('all at their best', () => ['one', 'three'].every((id) => state().clips[id].pass === 4));
  const order = asked().slice(from).map((l) => l.split(' ')[0] + l.at(-1));
  assert.ok(order.indexOf('three1') < order.indexOf('one1'), order.join(' '));
  assert.ok(order.indexOf('three4') < order.indexOf('one2'), order.join(' '));
});

test('pause holds a program and what it started where they are, and resume goes on', async () => {
  const ticks = path.join(dir, 'two.ticks');
  const done = cli('render', 'two', '--full', ...make('two', 150));
  await until('it runs', () => size(ticks) > 10);
  assert.match((await cli('pause')).text, /held/);
  await nap(process.platform === 'win32' ? 1200 : 400);
  const held = size(ticks);
  await nap(500);
  assert.equal(size(ticks), held);
  assert.match((await cli('status')).text, /PAUSED by the human[\s\S]*paused/);
  await cli('resume');
  assert.match((await done).text, /^two: 24 frames/);
  assert.equal(size(ticks), 150, 'it went on, it did not start over');
});

test('a single frame goes before what renders', async () => {
  const done = cli('render', 'two', '--full', ...make('two', 100).slice(0, -1), '100');
  await until('it runs', () => size(path.join(dir, 'two.ticks')) > 160);
  await cli('render', 'one', '--full', '--', 'ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s={width}x{height}:r={fps}:d=1', '-pix_fmt', 'yuv420p', '{out}').catch(() => {});
  await done;
  const slow = cli('render', 'two', '--full', ...make('two', 100));
  const from = size(path.join(dir, 'two.ticks'));
  await until('it runs again', () => size(path.join(dir, 'two.ticks')) > from + 5);
  await web('/frame', { height: 360, clip: 'one', local: 3 });
  await until('the frame', () => Object.values(state().shots).some((s) => s.state === 'done'));
  assert.ok(size(path.join(dir, 'two.ticks')) < from + 100, 'the other one was still under way');
  await slow;
  assert.equal(size(path.join(dir, 'two.ticks')), from + 100);
});

test('sound can be changed while a part gets sharper', async () => {
  await cli('render', 'three', ...make('three', 40));
  await until('a sharper one on its way', () => state().clips.three.pass < 4);
  assert.deepEqual(await cli('audio', 'three', 'none'), { code: 0, text: 'No sound on three.' });
  assert.deepEqual((await cli('direction', 'three')).code, 0);
  assert.deepEqual((await cli('direction', 'off', 'three')).code, 0);
  await until('the best version', () => state().clips.three.pass === 4);
});

test('a limit is kept and said, other work joins the queue, and wrong numbers are refused', async () => {
  assert.match((await cli('limit', '50')).text, /at most 50%/);
  assert.match((await cli('status')).text, /may use 50% of the graphics card/);
  assert.equal((await cli('run', '--', process.execPath, '-e', 'console.log("tested")')).text, 'tested');
  assert.equal((await cli('run', '--', process.execPath, '-e', 'process.exit(3)')).code, 1);
  assert.equal((await cli('limit', '5')).code, 1);
  assert.match((await cli('limit', '100')).text, /all of/);
});

test('stopping videospec stops what it was rendering', { skip: process.platform !== 'win32' }, async () => {
  const ticks = path.join(dir, 'three.ticks');
  cli('render', 'three', '--full', ...make('three', 1000));
  await until('it runs', () => size(ticks) > 40);
  await nap(500);
  server.kill('SIGKILL');
  await nap(1500);
  const then = size(ticks);
  await nap(500);
  assert.equal(size(ticks), then);
});
