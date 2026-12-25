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

test('a failed part says what went wrong, not the last thing its tool printed', async () => {
  await cli('render', 'end', '--', process.execPath, '-e', 'throw new Error("no table model")', '{out}');
  assert.match((await cli('status')).text, /FAILED: Error: no table model  0/);
  await cli('render', 'end', ...clip(20, 0.5));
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

const rendered = async (what = 'final') => { for (let i = 0; i < 200; i++) { await settle(100); const f = state()[what]; if (f && f.state !== 'rendering') return f; } throw new Error('never finished'); };

test('one frame at full quality is that exact frame, from any command', async () => {
  await web('/frame', { height: 720, clip: 'middle', local: 17 });
  const whole = await rendered('frame');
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
  const alone = await rendered('frame');
  assert.equal(alone.state, 'done', alone.error);
  assert.equal(alone.whole, undefined);
  near(grey(alone.path, 0), 203);
  assert.equal((await web('/frame', { height: 360, clip: 'end', local: 999 })).status, 400);
});

test('a frame is made at once, while clips and the full quality video render', async () => {
  // A part that takes as long as we like: it holds its place until the file "go" is there. One frame alone is quick.
  const go = path.join(dir, 'go');
  fs.writeFileSync(path.join(dir, 'held.mjs'), `import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
    const [out, w, h, fps, frame] = process.argv.slice(2), all = frame === 'all';
    while (all && !fs.existsSync('go')) await new Promise((r) => setTimeout(r, 50));
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=' + w + 'x' + h + ':r=' + fps + ':d=0.5', ...(all ? ['-pix_fmt', 'yuv420p', '-crf', '4'] : ['-frames:v', '1']), out]);`);
  const held = ['--', process.execPath, 'held.mjs', '{out}', '{width}', '{height}', '{fps}', '{frame}'];
  fs.writeFileSync(go, '');
  assert.equal((await cli('render', 'end', ...held)).code, 0);
  fs.rmSync(go);
  await web('/settings', { jobs: 1 });

  const making = cli('render', 'end', ...held); // takes the only place
  for (let i = 0; i < 50 && !/end.*rendering/s.test((await cli('status')).text); i++) await settle(50);
  await web('/frame', { height: 360, clip: 'end', local: 2 });
  assert.equal((await rendered('frame')).state, 'done');
  assert.ok((await now()).parts.some((p) => p.id === 'end' && p.job === 'rendering'), 'the clip is still being made');
  fs.writeFileSync(go, '');
  assert.equal((await making).code, 0);
  fs.rmSync(go);

  await web('/final', { height: 360, id: 'end' });
  const first = (await now()).frame.stamp;
  await web('/frame', { height: 360, clip: 'end', local: 5 });
  const during = await rendered('frame');
  assert.ok(during.state === 'done' && during.stamp > first && during.frame === state().timeline.segs.find((s) => s.id === 'end').start + 5, JSON.stringify(during));
  assert.equal(state().final.state, 'rendering');
  assert.equal((await web('/final', { height: 360 })).status, 400, 'one full quality video at a time');

  // Each is cancelled on its own, and a new frame takes the place of one still on its way.
  fs.writeFileSync(path.join(dir, 'never.mjs'), "import fs from 'node:fs'; import { execFileSync } from 'node:child_process'; const [out, w, h, fps, frame] = process.argv.slice(2); if (frame === '1') await new Promise((r) => setTimeout(r, 60000)); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=' + w + 'x' + h + ':r=' + fps + ':d=0.5', ...(frame === 'all' ? ['-pix_fmt', 'yuv420p'] : ['-frames:v', '1']), out]);");
  await web('/settings', { jobs: 2 });
  assert.equal((await cli('render', 'opening', '--', process.execPath, 'never.mjs', '{out}', '{width}', '{height}', '{fps}', '{frame}')).code, 0);
  await web('/frame', { height: 360, clip: 'opening', local: 1 });
  await settle(300);
  assert.equal(state().frame.state, 'rendering');
  await web('/frame', { height: 360, clip: 'opening', local: 2 });
  const second = await rendered('frame');
  assert.deepEqual([second.state, second.frame], ['done', state().timeline.segs.find((s) => s.id === 'opening').start + 2]);
  await web('/frame', { height: 360, clip: 'opening', local: 1 });
  await web('/cancel', { what: 'frame' });
  await settle(400);
  assert.deepEqual([state().frame, state().final.state], [null, 'rendering']);
  await web('/cancel', { what: 'final' });
  await settle(400);
  assert.equal(state().final, null);
  // As it was, for the tests after this one.
  for (const [id, ...how] of [['opening', ...clip(100, 0.7)], ['end', '--', process.execPath, 'one.mjs', '{out}', '{width}', '{height}', '{fps}', '{frame}']]) assert.equal((await cli('render', id, ...how)).code, 0);
});

test('pausing freezes what renders where it is, starts nothing new, and goes on from there', async () => {
  // Counts to 60 in a file, through a process of its own, as render commands do.
  fs.writeFileSync(path.join(dir, 'count.mjs'), "import fs from 'node:fs'; for (let i = 1; i <= 60; i++) { fs.appendFileSync(process.argv[2], '.'); console.log(i + '/60'); await new Promise((r) => setTimeout(r, 30)); }");
  fs.writeFileSync(path.join(dir, 'steady.mjs'), `import { spawnSync, execFileSync } from 'node:child_process';
    const [name, out, w, h, fps] = process.argv.slice(2);
    spawnSync(process.execPath, ['count.mjs', name + '.count'], { stdio: 'inherit' });
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=' + w + 'x' + h + ':r=' + fps + ':d=0.5', '-pix_fmt', 'yuv420p', out]);`);
  const steady = (name) => ['--', process.execPath, 'steady.mjs', name, '{out}', '{width}', '{height}', '{fps}'];
  const count = (name) => { try { return fs.statSync(path.join(dir, `${name}.count`)).size; } catch { return 0; } };
  const queue = async () => (await now()).queue.map((q) => q.id ?? q.of);
  await web('/settings', { jobs: 1 });
  const heard = cli('wait');
  const one = cli('render', 'end', ...steady('one'));
  for (let i = 0; i < 100 && count('one') < 5; i++) await settle(30);
  const two = cli('render', 'opening', ...steady('two'));
  for (let i = 0; i < 50 && (await queue()).length < 2; i++) await settle(30);
  assert.deepEqual(await queue(), ['end', 'opening']);

  assert.equal((await web('/pause', { on: true })).status, 200);
  const at = count('one');
  assert.match((await heard).text, /paused all rendering.*start no renders of your own/s);
  assert.match((await cli('status')).text, /paused all rendering/);
  await settle(500);
  assert.ok(at < 60 && count('one') === at, `went from ${at} to ${count('one')}`);
  assert.ok((await now()).paused);

  // One frame asked for now is still made. A whole video waits its turn, and can be cancelled while it does.
  await web('/frame', { height: 360, clip: 'middle', local: 3 });
  const still = await rendered('frame');
  assert.deepEqual([still.state, still.frame], ['done', state().timeline.segs.find((s) => s.id === 'middle').start + 3]);
  await web('/final', { height: 360 });
  assert.deepEqual(await queue(), ['end', 'opening', 'final']);
  await web('/cancel', { what: 'final' });
  assert.deepEqual([await queue(), (await now()).final], [['end', 'opening'], null]);

  const again = cli('wait');
  await web('/pause', { on: false });
  assert.match((await again).text, /resumed rendering/);
  assert.deepEqual([(await one).code, (await two).code, count('one'), count('two')], [0, 0, 60, 60]);
  assert.deepEqual([await queue(), (await now()).paused], [[], false]);
  for (const [id, ...how] of [['opening', ...clip(100, 0.7)], ['end', '--', process.execPath, 'one.mjs', '{out}', '{width}', '{height}', '{fps}', '{frame}']]) assert.equal((await cli('render', id, ...how)).code, 0);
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

test('a prompt on a stretch of time says exactly when, in the video and in each clip', async () => {
  const { segs } = state().timeline;
  const waiting = cli('wait');
  await settle(300);
  assert.equal((await web('/prompts', { node: 'video', range: { from: { clip: 'end', local: 4 }, to: { clip: 'gone', local: 1 } }, text: 'x' })).status, 400);
  const [first, second] = segs;
  // Picked backwards, which is as good.
  await web('/prompts', { node: 'video', range: { from: { clip: second.id, local: 4 }, to: { clip: first.id, local: first.frames - 6 } }, text: 'hold this longer', send: true });
  const { text } = await waiting, from = first.start + first.frames - 6, to = second.start + 4;
  assert.ok(text.includes(`frames ${from} to ${to} of the video, ${(from / 30).toFixed(2)}s to ${((to + 1) / 30).toFixed(2)}s (0.37s long)`), text);
  assert.ok(text.includes(`frames ${first.frames - 6} to ${first.frames - 1} `) && text.includes(`frames 0 to 4 (0.000s to 0.167s) of clip "${second.id}"`), text);
  const sheet = text.match(/what they saw: (.+\.jpg)/)[1];
  assert.ok(fs.existsSync(sheet));
  assert.ok(text.includes(`(frames ${from}, `), text);
  const p = state().prompts.at(-1);
  near(grey(sheet, 0), grey(preview(), from), 'the sheet starts where the stretch does');
  await cli('done', p.id, 'Held.');
});

test('typing in the app saves the file, and the agent only gets it once it is sent', async () => {
  await cli('sync');
  const start = fs.readFileSync(spec, 'utf8'), put = (base, text) => web('/spec', { base, text }, 'PUT');
  const typed = start.replace('- end', '- end\n- c');
  assert.equal((await put(start, typed)).data.text, typed);
  const more = start.replace('- end', '- end\n- credits');
  assert.equal((await put(typed, more)).data.text, more);
  assert.equal(fs.readFileSync(spec, 'utf8'), more);
  assert.match((await cli('status')).text, /still changing the spec[\s\S]*\+ - credits/);
  assert.match((await cli('status')).text, /credits {2}"credits"/); // the id is from the finished word, not its first letter

  // The agent edits the file at the same time. Its sync covers its own change and leaves the human's for later.
  fs.writeFileSync(spec, more.replace('- opening, slower', '- opening, slower still'));
  await settle(500);
  assert.equal((await cli('sync')).text.includes('credits'), false);
  const status = (await cli('status')).text;
  assert.match(status, /still changing the spec[\s\S]*\+ - credits/);
  assert.doesNotMatch(status, /still changing the spec[\s\S]*slower still\n/);

  // The page was still showing the old text when the human typed again: both stay.
  const both = (await put(more, more.replace('- credits', '- credits, slow'))).data.text;
  assert.ok(both.includes('- opening, slower still\n') && both.includes('- credits, slow\n'), both);

  const waiting = cli('wait');
  await settle(300);
  await web('/send', { spec: true });
  const { text } = await waiting;
  assert.match(text, /\+ - credits, slow/);
  assert.doesNotMatch(text, /slower still/);
  assert.doesNotMatch((await cli('status')).text, /changing the spec|since your last sync/);
});

test('undo takes back only what the human typed', async () => {
  const start = fs.readFileSync(spec, 'utf8');
  await web('/spec', { base: start, text: `${start}- more\n` }, 'PUT');
  fs.writeFileSync(spec, fs.readFileSync(spec, 'utf8').replace('- opening', '- the opening'));
  await settle(500);
  assert.equal((await web('/spec', {}, 'DELETE')).data.text, start.replace('- opening', '- the opening'));
  assert.equal(fs.readFileSync(spec, 'utf8'), start.replace('- opening', '- the opening'));
  await cli('sync');
});

test('a part cut and pasted back keeps its clip, and Windows line ends stay', async () => {
  fs.writeFileSync(spec, `\uFEFF${fs.readFileSync(spec, 'utf8').replaceAll('\n', '\r\n')}`);
  await settle(500);
  assert.doesNotMatch((await cli('status')).text, /since your last sync/); // only the line ends did
  const before = state().text, line = before.split('\n').find((l) => l.startsWith('- the opening'));
  await web('/spec', { base: before, text: before.replace(`${line}\n`, '') }, 'PUT');
  await settle(300);
  assert.equal(state().timeline.segs.some((s) => s.id === 'opening'), false);
  const now = state().text;
  await web('/spec', { base: now, text: `${now}${line}\n` }, 'PUT');
  await settle(1500);
  assert.equal(state().timeline.segs.at(-1).id, 'opening');
  const file = fs.readFileSync(spec, 'utf8');
  assert.ok(file.startsWith('\uFEFF') && !/[^\r]\n/.test(file));
});

test('other websites cannot reach it', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/prompts`, { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{"node":"video","text":"x"}' });
  assert.equal(r.status, 403);
});

test('the app shows an agent only while one listens, and only what is known of its work', async () => {
  const part = (v, id) => v.parts.find((p) => p.id === id);
  await cli('status');
  await cli('building', 'opening', 'mixing paint');
  let v = await now();
  assert.equal(v.listening, false, 'running other commands is not listening');
  assert.equal(part(v, 'opening').note, undefined, 'nobody is there to be doing it');

  const agent = spawn(process.execPath, [TOOL, 'wait'], { cwd: dir });
  await settle(400);
  await cli('building', 'opening', 'mixing paint');
  v = await now();
  assert.equal(v.listening, true);
  assert.equal(part(v, 'opening').note, 'mixing paint');
  agent.kill();
  await settle(300);
  v = await now();
  assert.deepEqual([v.listening, part(v, 'opening').note], [false, undefined], 'what it said goes when it does');

  fs.writeFileSync(path.join(dir, 'slow.mjs'), `import { execFileSync } from 'node:child_process';
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
await nap(300); console.log('1/4'); await nap(300);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=' + process.argv[3] + ':r=30:d=0.5', process.argv[2]]);`);
  const heard = await told(() => cli('render', 'end', '--', process.execPath, 'slow.mjs', '{out}', '{width}x{height}'));
  const far = heard.map((e) => (e.kind === 'progress' ? e.progress : e.kind === 'state' && part(e, 'end').job === 'rendering' ? part(e, 'end').progress : undefined)).filter((x) => x !== undefined);
  assert.equal(far[0], null, 'unknown until the command says');
  assert.deepEqual([...new Set(far)], [null, 0.25]);
});
