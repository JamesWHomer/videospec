// A spec that is mostly direction, and sound at every level. ffmpeg stands in for the agent's tools.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SKILL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec');
const TOOL = path.join(SKILL, 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-'));
const spec = path.join(dir, 'robot.md');
const data = path.join(dir, '.videospec', 'robot');
const TEXT = '# Overview\nA robot helps at home.\n\n# Style\nPhotoreal.\n\n# Sound\nGentle.\n\n# Scenes\n* Wakes up\n* Makes tea\n* Sleeps\n';
let server, port;

const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const post = async (url, body) => (await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
const info = () => JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8'));
const state = () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: dir, maxBuffer: 1e8 });
const row = async (id) => (await cli('status')).text.split('\n').find((l) => l.trim().startsWith(`${id} `));
const outOfDate = async () => (await cli('status')).text.split('\n').filter((l) => /OUT OF DATE/.test(l)).map((l) => l.trim().split(' ')[0]);
const clip = (seconds) => ['--', 'ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=gray:s={width}x{height}:r={fps}:d=${seconds}`, '{out}'];
const preview = () => path.join(data, `preview-${state().timeline.version}.mp4`);
/** How loud one pitch is over a stretch of the video, so mixed sounds can be told apart. */
function level(file, hz, from, to) {
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-af', `atrim=${from}:${to}`, '-ac', '1', '-ar', '8000', '-f', 'f32le', '-'], { maxBuffer: 1e8 });
  const s = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
  let a = 0, b = 0;
  s.forEach((v, i) => { a += v * Math.cos((2 * Math.PI * hz * i) / 8000); b += v * Math.sin((2 * Math.PI * hz * i) / 8000); });
  return (2 * Math.hypot(a, b)) / s.length;
}
const heard = (hz, from, to, file = preview()) => level(file, hz, from, to) > 0.05;

async function open() {
  server = spawn(process.execPath, [TOOL, 'open', spec, '--no-browser', '--port', '4890', '--size', '320x180', '--fps', '25', '--preview', '180'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = info().port;
}
/** What the app is told, as it is told it: every state and progress event until `until` settles. */
async function told(until = Promise.resolve()) {
  const stop = new AbortController(), out = [];
  const body = (await fetch(`http://127.0.0.1:${port}/events`, { signal: stop.signal })).body.pipeThrough(new TextDecoderStream());
  let text = '', first;
  const opened = new Promise((r) => { first = r; });
  const reading = (async () => { for await (const chunk of body) {
    const events = (text += chunk).split('\n\n');
    text = events.pop();
    for (const e of events) { const kind = e.match(/^event: (.+)$/m)?.[1]; if (kind) out.push({ kind, ...JSON.parse(e.match(/^data: (.+)$/m)[1]) }); if (kind === 'state') first(); }
  } })().catch(() => {});
  await opened;
  await (typeof until === 'function' ? until() : until);
  await settle(100);
  stop.abort();
  await reading;
  return out;
}
const now = async () => (await told()).findLast((e) => e.kind === 'state');
const unsorted = (v) => v.parts.filter((p) => p.unsorted).map((p) => p.id);

before(async () => {
  fs.writeFileSync(spec, TEXT);
  for (const [name, hz, seconds] of [['music', 400, 6], ['other', 900, 6], ['kettle', 1500, 1]]) ff('-f', 'lavfi', '-i', `sine=${hz}:d=${seconds},volume=2`, `${name}.wav`);
  await open();
});
after(async () => { await new Promise((r) => { server.once('exit', r); server.kill(); }); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('nothing counts as a scene until the agent has sorted the spec', async () => {
  assert.deepEqual(unsorted(await now()), ['overview', 'style', 'sound', 'scenes', 'wakes-up', 'makes-tea', 'sleeps']);
  assert.match((await cli('status')).text, /^Not sorted yet: overview, style, sound, scenes\./m);
  assert.match((await cli('direction', 'overview', 'style', 'sound')).text, /^The video is: scenes$/m);
  assert.deepEqual(unsorted(await now()), []);
  assert.doesNotMatch((await cli('status')).text, /not sorted/i);
});

test('direction is told apart from what is filmed, and cannot be rendered', async () => {
  assert.match((await cli('direction', 'overview', 'style', 'sound')).text, /^style: direction for the whole video$/m);
  assert.match(await row('style'), /direction for the whole video/);
  const no = await cli('render', 'style', ...clip(1));
  assert.equal(no.code, 1);
  assert.match(no.text, /marked as direction/);
  assert.equal((await cli('direction', 'video')).code, 1);
  await cli('direction', 'off', 'overview');
  assert.doesNotMatch(await row('overview'), /direction/);
  await cli('direction', 'overview');
});

test('a sound on a line of direction plays under what that line applies to', async () => {
  assert.match((await cli('audio', 'sound', 'music.wav')).text, /video is not in the video yet|waits for it/);
  for (const d of await Promise.all([cli('render', 'wakes-up', ...clip(2)), cli('render', 'makes-tea', ...clip(2)), cli('render', 'sleeps', ...clip(2))])) assert.equal(d.code, 0, d.text);
  await settle();
  assert.equal(state().timeline.total, 150);
  assert.ok(heard(400, 0.2, 1.8) && heard(400, 4.2, 5.7), 'music runs across every cut');
  assert.deepEqual(await outOfDate(), []);
});

test('a sound on one part starts and stops with it', async () => {
  const { text } = await cli('audio', 'makes-tea', 'kettle.wav');
  assert.match(text, /kettle\.wav: 1\.00s, -?[\d.]+ LUFS, peak -?[\d.]+ dB/);
  assert.ok(fs.existsSync(text.match(/every 1s: (.+\.jpg)/)[1]));
  await settle();
  assert.ok(!heard(1500, 0, 1.98) && heard(1500, 2.02, 2.98) && !heard(1500, 3.05, 6), 'only at the start of its part');
  assert.ok(heard(400, 2, 3), 'the music carries on under it');
});

test('the human picks a take, and the agent can see which', async () => {
  assert.match((await cli('audio', 'sound', 'music.wav', 'other.wav')).text, /picks a take/);
  await settle();
  assert.ok(heard(400, 0, 6) && !heard(900, 0, 6));
  assert.equal(await post('/take', { id: 'sound', take: 1 }), 200);
  await settle();
  assert.ok(!heard(400, 0, 6) && heard(900, 0, 6));
  assert.match(await row('sound'), /other\.wav \(take 2 of 2, the human's pick\)/);
  assert.equal(await post('/take', { id: 'sound', take: 7 }), 400);
  const waiting = cli('wait');
  await settle(300);
  await post('/prompts', { node: 'sound', text: 'warmer', send: true });
  const { text } = await waiting;
  assert.match(text, /about this direction, which applies to the whole video/);
  assert.match(text, /its sound: .*other\.wav \(take 2 of 2\)/);
});

test('changing direction puts everything it covers out of date, and ok clears it', async () => {
  fs.writeFileSync(spec, TEXT.replace('Photoreal.', 'Photoreal, evening light.'));
  await settle(700);
  assert.deepEqual(await outOfDate(), ['wakes-up', 'makes-tea', 'sleeps']);
  await cli('ok', 'wakes-up', 'makes-tea');
  assert.deepEqual(await outOfDate(), ['sleeps']);
  await cli('ok', 'all');
  // Words about sound are for the sound, not for the picture.
  fs.writeFileSync(spec, TEXT.replace('Photoreal.', 'Photoreal, evening light.').replace('Gentle.', 'Gentle, with strings.'));
  await settle(700);
  assert.deepEqual(await outOfDate(), ['sound']);
  await cli('ok', 'sound');
});

test('a longer cut puts the music out of date', async () => {
  await cli('render', 'sleeps', ...clip(3));
  assert.match(await row('sound'), /OUT OF DATE \(made for 6\.0s, now 7\.0s\)/);
  await cli('render', 'sleeps', ...clip(2));
  assert.deepEqual(await outOfDate(), []);
});

test('full quality has the same sound, and one part gets its own piece of it', async () => {
  assert.equal((await cli('final', '360')).code, 0);
  const whole = path.join(dir, 'renders', 'robot-360p.mp4');
  assert.ok(heard(900, 0.2, 5.7, whole) && heard(1500, 2.02, 2.98, whole) && !heard(1500, 0, 1.98, whole));
  assert.equal((await cli('final', '360', 'makes-tea')).code, 0);
  const part = path.join(dir, 'renders', 'robot-makes-tea-360p.mp4');
  assert.ok(heard(900, 0.2, 1.8, part) && heard(1500, 0.02, 0.98, part) && !heard(1500, 1.05, 2, part));
});

test('open replaces a server left over from an older version, and keeps everything', async () => {
  await settle();
  const old = info();
  assert.match((await cli('open', spec, '--no-browser')).text, /Already open/);
  fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ ...old, code: 'older' }));
  const gone = new Promise((r) => server.once('exit', r));
  await open();
  await gone;
  assert.notEqual(info().pid, old.pid);
  assert.equal(info().port, old.port);
  assert.match(await row('sound'), /direction.*other\.wav/);
  assert.match(await row('makes-tea'), /built.*kettle\.wav/);
  assert.deepEqual(await outOfDate(), []);
});

test('a page can make its own sound, on the frame it happens', async (t) => {
  fs.writeFileSync(path.join(dir, 'page.html'), `<canvas id="c" width="160" height="90"></canvas><script>
    window.duration = 1;
    window.renderAt = (t) => { const g = c.getContext('2d'); g.fillStyle = t >= 0.6 ? '#fff' : '#222'; g.fillRect(0, 0, 160, 90); return c; };
    window.renderSound = (audio) => { const o = audio.createOscillator(); o.frequency.value = 1000; o.connect(audio.destination); o.start(0.6); };
  </script>`);
  const made = await new Promise((r) => execFile(process.execPath, [path.join(SKILL, 'capture.mjs'), 'page.html', '--out', 'page.mp4', '--width', '160', '--height', '90', '--fps', '25'], { cwd: dir }, (e, out, err) => r({ e, err })));
  if (/No Chrome or Edge/.test(made.err)) return t.skip('no browser here');
  assert.ifError(made.e);
  const file = path.join(dir, 'page.mp4');
  assert.ok(!heard(1000, 0, 0.59, file) && heard(1000, 0.61, 1, file));
  const grey = ff('-i', file, '-vf', 'select=between(n\\,14\\,15),scale=1:1', '-fps_mode', 'vfr', '-pix_fmt', 'gray', '-f', 'rawvideo', '-');
  assert.ok(grey[0] < 60 && grey[1] > 200, `frames 14 and 15: ${[...grey]}`);
  for (const [frame, bright] of [[14, false], [15, true]]) { // and one frame alone
    const png = path.join(dir, `page-${frame}.png`);
    execFileSync(process.execPath, [path.join(SKILL, 'capture.mjs'), 'page.html', '--out', png, '--width', '320', '--height', '180', '--fps', '25', '--frame', String(frame)], { cwd: dir });
    assert.equal(ff('-i', png, '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')[0] > 200, bright);
  }

  // The app asks our renderer for just the frame, even when the kept command does not mention it.
  const drew = await cli('render', 'makes-tea', '--', process.execPath, path.join(SKILL, 'capture.mjs'), 'page.html', '--out', '{out}', '--width', '{width}', '--height', '{height}', '--fps', '{fps}', '--quality', '{quality}');
  assert.equal(drew.code, 0, drew.text);
  await settle();
  const { port } = info();
  await fetch(`http://127.0.0.1:${port}/frame`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ height: 360, clip: 'makes-tea', local: 20 }) });
  let shot;
  for (let i = 0; i < 100 && shot?.state !== 'done'; i++) { await settle(100); [shot] = Object.values(JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).shots); }
  assert.equal(shot.state, 'done');
  assert.equal(shot.whole, undefined);
  assert.ok(ff('-i', shot.path, '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')[0] > 200);
});

test('a new section stays off the timeline until the agent says what it is', async () => {
  const base = fs.readFileSync(spec, 'utf8').replaceAll('\r\n', '\n');
  await fetch(`http://127.0.0.1:${port}/spec`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base, text: `${base}\n# Bloopers\nHe drops a cup.\n` }) });
  assert.deepEqual(unsorted(await now()), ['bloopers']);
  assert.doesNotMatch((await cli('status')).text, /^Not sorted yet/m, 'not while the human is still typing it');
  await cli('direction', 'overview');
  assert.deepEqual(unsorted(await now()), ['bloopers'], 'sorting the rest says nothing about it');
  const waiting = cli('wait');
  await settle(300);
  await post('/send', { spec: true });
  assert.match((await waiting).text, /Not sorted yet: bloopers\./);
  assert.match((await cli('direction', 'none')).text, /^The video is: scenes, bloopers$/m);
  assert.deepEqual(unsorted(await now()), []);
});
