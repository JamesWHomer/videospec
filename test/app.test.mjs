// Runs the real command and server against a throwaway spec, with ffmpeg as the renderer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-'));
const spec = path.join(dir, 'tall film.md');
const data = path.join(dir, '.videospec', 'tall film');
let server, port;

const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const web = async (url, body, method = 'POST') => { const r = await fetch(`http://127.0.0.1:${port}${url}`, body === undefined ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => null) }; };
const state = () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,nb_frames,duration', '-of', 'json', file])).streams;

async function open() {
  server = spawn(process.execPath, [TOOL, 'open', spec, '--no-browser', '--port', '4870', '--size', '1080x1920', '--fps', '30', '--preview', '180'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port;
}
const close = () => new Promise((r) => { server.once('exit', r); server.kill(); });

// Every frame is a flat grey that says which frame it is: base + 4 per frame.
const clip = (base, seconds, sound) => ['--', 'ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', `nullsrc=s={width}x{height}:r={fps}:d=${seconds},geq=lum=${base}+N*4:cb=128:cr=128`,
  ...(sound ? ['-f', 'lavfi', '-i', `sine=440:d=${seconds}`, '-shortest'] : []), '-pix_fmt', 'yuv420p', '-crf', '4', '{out}'];
const grey = (file, frame) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame}),scale=2:2:flags=area`, '-pix_fmt', 'yuv420p', '-frames:v', '1', '-f', 'rawvideo', '-'])[0];
const near = (a, b, m) => assert.ok(Math.abs(a - b) <= 2, `${m ?? ''} got ${a}, wanted ${b}`);
const preview = () => path.join(data, `preview-${state().timeline.version}.mp4`);

before(async () => { fs.writeFileSync(spec, '- opening\n- middle\n  - inner one\n  - inner two\n- end\n'); await open(); });
after(async () => { await close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

test('parts rendered at once join in spec order, and every frame number is exact', async () => {
  const done = await Promise.all([cli('render', 'end', ...clip(20, 0.5)), cli('render', 'middle', '--mark', 'inner-two=0.5', ...clip(40, 1, true)), cli('render', 'opening', ...clip(100, 0.7))]);
  for (const d of done) assert.equal(d.code, 0, d.text);
  await settle(); // state is saved a moment after it changes
  const { timeline } = state();
  assert.deepEqual(timeline.segs.map((s) => [s.id, s.start, s.frames]), [['opening', 0, 21], ['middle', 21, 30], ['end', 51, 15]]);
  const file = preview();
  for (const [frame, want] of [[0, 100], [20, 180], [21, 40], [50, 156], [51, 20], [65, 76]]) near(grey(file, frame), want, `frame ${frame}`);
  const [picture, sound] = probe(file);
  assert.deepEqual([picture.width, picture.height, Number(picture.nb_frames)], [180, 320, 66]);
  assert.ok(Math.abs(sound.duration - 66 / 30) < 0.05, `sound lasts ${sound.duration}`);
});

test('a frame prompt reaches the agent with the exact frame, box and picture', async () => {
  const waiting = cli('wait');
  await settle(300);
  await web('/prompts', { node: 'inner-two', frame: { clip: 'middle', local: 17 }, region: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, text: 'softer here' });
  await web('/prompts', { node: 'video', text: 'warmer' });
  await web('/send', {});
  const { text } = await waiting;
  assert.match(text, /2 prompts/);
  assert.match(text, /frame 38 of the video = frame 17 \(0\.567s\) of clip "middle"/);
  assert.match(text, /x 25% to 75%, y 50% to 75%/);
  assert.match(text, /about the whole video/);
  near(grey(text.match(/what they saw: (.+\.png)/)[1], 0), 40 + 17 * 4, 'still');
});

test('open prompts and clips survive a restart', async () => {
  await close();
  await open();
  const { text } = await cli('status');
  assert.match(text, /not closed[\s\S]*softer here/);
  assert.match(text, /opening {2}"opening" {2}built/);
  assert.equal((await cli('done', 'p1', 'Softened it.')).text, 'Closed. 1 still open.');
  assert.equal((await cli('done', 'p2')).text, 'Closed. None left open.');
});

test('a spec edit marks only what it touches, and goes out when the human sends it', async () => {
  fs.writeFileSync(spec, '- opening\n- middle\n  - inner one\n  - inner two, but slower\n- end\n');
  await settle(700);
  const { text } = await cli('status');
  assert.deepEqual(text.split('\n').filter((l) => /OUT OF DATE/.test(l)).map((l) => l.trim().split(' ')[0]), ['middle']);
  const waiting = cli('wait');
  await settle(300);
  await web('/send', { ids: [], spec: true });
  assert.match((await waiting).text, /edited the spec[\s\S]*\+ {3}- inner two, but slower/);
  await cli('render', 'middle');
  assert.doesNotMatch((await cli('status')).text, /OUT OF DATE/);
});

test('reordering the spec reorders the video without rendering', async () => {
  fs.writeFileSync(spec, '- end\n- opening\n- middle\n  - inner one\n  - inner two, but slower\n');
  await settle(1200);
  assert.deepEqual(state().timeline.segs.map((s) => s.id), ['end', 'opening', 'middle']);
  near(grey(preview(), 0), 20);
});

test('a failed render says why and keeps the old clip', async () => {
  const bad = await cli('render', 'end', '--', process.execPath, '-e', 'console.error("lamp.obj is missing"); process.exit(3)', '{out}');
  assert.equal(bad.code, 1);
  assert.match(bad.text, /lamp\.obj is missing/);
  assert.match((await cli('status')).text, /end {2}"end" {2}FAILED: lamp\.obj is missing/);
  assert.equal(state().timeline.total, 66);
  assert.equal((await cli('render', 'end')).code, 0);
});

test('full quality repeats the kept commands at the chosen size, with the soundtrack', async () => {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=220:d=10', path.join(dir, 'music.wav')]);
  await cli('audio', 'music.wav');
  const out = await cli('final', '720');
  assert.equal(out.code, 0, out.text);
  const file = path.join(dir, 'renders', 'tall film-720p.mp4');
  const [picture, sound] = probe(file);
  assert.deepEqual([picture.width, picture.height, Number(picture.nb_frames)], [720, 1280, 66]);
  assert.ok(Math.abs(sound.duration - 2.2) < 0.05);
  near(grey(file, 15), 100);
  assert.equal((await cli('final', '360', 'opening')).code, 0);
  assert.equal(Number(probe(path.join(dir, 'renders', 'tall film-opening-360p.mp4'))[0].nb_frames), 21);
});

const rendered = async () => { for (let i = 0; i < 200; i++) { await settle(100); const { final } = state(); if (final && final.state !== 'rendering') return final; } throw new Error('never finished'); };

test('one frame at full quality is that exact frame, from any command', async () => {
  await web('/frame', { height: 720, clip: 'middle', local: 17 });
  const whole = await rendered();
  assert.equal(whole.state, 'done', whole.error);
  assert.equal(whole.file, `tall film-frame-${state().timeline.segs.find((s) => s.id === 'middle').start + 17}-720p.png`);
  assert.equal(whole.whole, 30); // and the human is told why it is slow
  const [picture] = probe(whole.path);
  assert.deepEqual([picture.width, picture.height], [720, 1280]);
  near(grey(whole.path, 0), 40 + 17 * 4);

  // A command that can make a frame alone is asked for just that one.
  fs.writeFileSync(path.join(dir, 'one.mjs'), `import { execFileSync } from 'node:child_process';
    const [out, w, h, fps, frame] = process.argv.slice(2);
    const lum = frame === 'all' ? '20+N*4' : 200 + Number(frame);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'nullsrc=s=' + w + 'x' + h + ':r=' + fps + ':d=0.5,geq=lum=' + lum + ':cb=128:cr=128', ...(frame === 'all' ? ['-pix_fmt', 'yuv420p', '-crf', '4'] : ['-frames:v', '1']), out]);`);
  assert.equal((await cli('render', 'end', '--', process.execPath, 'one.mjs', '{out}', '{width}', '{height}', '{fps}', '{frame}')).code, 0);
  await web('/frame', { height: 360, clip: 'end', local: 3 });
  const alone = await rendered();
  assert.equal(alone.state, 'done', alone.error);
  assert.equal(alone.whole, undefined);
  assert.deepEqual(state().frames.map((f) => [f.clip, f.local, f.height]), [['middle', 17, 720], ['end', 3, 360]]); // both stay to come back to
  near(grey(alone.path, 0), 203);
  assert.equal((await web('/frame', { height: 360, clip: 'end', local: 999 })).status, 400);
});

test('changing the preview quality keeps the video, its frames, and what is out of date', async () => {
  fs.writeFileSync(spec, fs.readFileSync(spec, 'utf8').replace('- opening', '- opening, slower'));
  await settle(500);
  const was = state().timeline;
  assert.match((await cli('status')).text, /opening, slower" {2}OUT OF DATE/);
  assert.equal((await web('/settings', { preview: 5000 })).status, 400);
  await web('/settings', { preview: 240, full: 1440, jobs: 3 });
  for (let i = 0; i < 200; i++) { await settle(100); const s = state(); if (Object.values(s.clips).every((c) => c.short === 240) && !/rendering|queued/.test((await cli('status')).text)) break; }
  const now = state();
  assert.deepEqual([now.preview, now.full, now.jobs], [240, 1440, 3]);
  assert.deepEqual(now.timeline.segs.map((s) => [s.id, s.start, s.frames]), was.segs.map((s) => [s.id, s.start, s.frames]));
  const [picture] = probe(preview());
  assert.deepEqual([picture.width, picture.height, Number(picture.nb_frames)], [240, 426, was.total]);
  const seg = now.timeline.segs.find((s) => s.id === 'middle');
  near(grey(preview(), seg.start + 17), 40 + 17 * 4);
  assert.match((await cli('status')).text, /opening, slower" {2}OUT OF DATE/);
});

test('other websites cannot reach it', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/prompts`, { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{"node":"video","text":"x"}' });
  assert.equal(r.status, 403);
});
