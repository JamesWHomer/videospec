// Full quality renders with every option, through the real command and server.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-render-'));
const spec = path.join(dir, 'tall film.md');
const data = path.join(dir, '.videospec', 'tall film');
let server, port;

const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const web = async (url, body, method = 'POST') => { const r = await fetch(`http://127.0.0.1:${port}${url}`, body === undefined ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => null) }; };
const state = () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,nb_frames,duration', '-of', 'json', file])).streams;

async function open() {
  server = spawn(process.execPath, [TOOL, 'open', spec, '--no-browser', '--port', '4910', '--size', '1080x1920', '--fps', '30', '--preview', '180'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port;
}
const close = () => new Promise((r) => { server.once('exit', r); server.kill(); });

// Every frame is a flat grey that says which frame it is: base + 4 per frame.
const clip = (base, seconds, sound) => ['--', 'ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', `nullsrc=s={width}x{height}:r={fps}:d=${seconds},geq=lum=${base}+N*4:cb=128:cr=128`,
  ...(sound ? ['-f', 'lavfi', '-i', `sine=440:d=${seconds}`, '-shortest'] : []), '-pix_fmt', 'yuv420p', '-crf', '4', '{out}'];
const grey = (file, frame) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame}),scale=2:2:flags=area`, '-pix_fmt', 'yuv420p', '-frames:v', '1', '-f', 'rawvideo', '-'])[0];
const near = (a, b, m) => assert.ok(Math.abs(a - b) <= 2, `${m ?? ''} got ${a}, wanted ${b}`);

before(async () => { fs.writeFileSync(spec, '- opening\n- middle\n  - inner one\n  - inner two\n- end\n'); await open();
  await Promise.all([cli('render', 'opening', ...clip(100, 0.7)), cli('render', 'middle', ...clip(40, 1, true)), cli('render', 'end', ...clip(20, 0.5))]);
});
after(async () => { await close(); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const last = async () => { await settle(); return state().final; }; // saved a moment after the command returns

test('a finished video can be a stretch, at another frame rate, as any kind of file', async () => {
  // 66 frames at 30: 21 of "opening", 30 of "middle", 15 of "end". Frames 15 to 36 cross the first cut.
  const cut = await cli('final', '360', '--from', '0.5', '--to', '1.2'), twice = await last();
  assert.equal(cut.code, 0, cut.text);
  assert.equal(twice.file, 'tall film-0.50s-to-1.20s-360p.mp4');
  assert.equal(Number(probe(twice.path)[0].nb_frames), 21);
  const seg = state().timeline.segs[1].start;
  near(grey(twice.path, seg - 15), 40); // the first frame of "middle", right where the cut is
  near(grey(twice.path, seg - 15 + 3), 52);

  // Twice the frame rate is twice the frames, made by the commands and not by repeating: a new grey on every one.
  assert.equal((await cli('final', '360', 'middle', '--fps', '60', '--silent')).code, 0);
  const quick = await last();
  assert.equal(quick.file, 'tall film-middle-360p-60fps-silent.mp4');
  const fast = probe(quick.path);
  assert.deepEqual([fast.length, Number(fast[0].nb_frames)], [1, 60]);
  near(grey(quick.path, 1), 44);

  const kinds = { h265: 'hevc', webm: 'vp9', mov: 'prores', gif: 'gif' };
  for (const [format, codec] of Object.entries(kinds)) {
    const out = await cli('final', '144', '--to', '1', '--format', format, '--quality', 'small');
    assert.equal(out.code, 0, out.text);
    const film = await last();
    assert.equal(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-count_frames', '-show_entries', 'stream=codec_name,nb_read_frames', '-of', 'csv=p=0', film.path], { encoding: 'utf8' }).trim(), `${codec},30`);
    assert.equal(probe(film.path).some((s) => s.codec_type === 'audio'), format !== 'gif');
    assert.equal(film.bytes, fs.statSync(film.path).size);
  }
  assert.equal((await cli('final', '144', '--to', '1', '--format', 'png')).code, 0);
  const folder = (await last()).path;
  assert.deepEqual([fs.readdirSync(folder).length, fs.existsSync(path.join(folder, 'sound.wav'))], [31, true]);
  near(grey(path.join(folder, '00023.png'), 0), 40 + 4);
});

test('it learns how long full quality takes, from one frame or from a whole render', async () => {
  const one = path.join(dir, 'one.mjs'); // half a second to begin, then a quarter of a second a frame
  fs.writeFileSync(one, `import { execFileSync } from 'node:child_process';
const [out, frame, size, fps] = process.argv.slice(2), nap = (ms) => new Promise((r) => setTimeout(r, ms)), n = frame === 'all' ? 6 : 1;
await nap(500); console.log('0%'); for (let i = 0; i < n; i++) { await nap(250); console.log(Math.round(100 * (i + 1) / n) + '%'); }
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=' + size + ':r=' + fps + ':d=' + n / fps, ...(frame === 'all' ? ['-pix_fmt', 'yuv420p'] : ['-frames:v', '1']), out]);`);
  assert.equal((await cli('render', 'end', '--', 'node', one, '{out}', '{frame}', '{width}x{height}', '{fps}')).code, 0);
  const before = await cli('time', 'end'); await settle();
  assert.match(before.text, /end: 0\.\d s a frame at 1080x1920/);
  const { ms, area } = state().pace.end;
  assert.equal(area, 1080 * 1920); assert.ok(ms >= 200 && ms < 900, `${ms} ms, without the half second it takes to begin`);
  assert.match((await cli('time', 'opening')).text, /cannot make one frame alone/);
  await cli('final', '360', 'end'); await settle();
  assert.equal(state().pace.end.area, 360 * 640); assert.ok(state().pace.end.ms < 900);
});

test('a finished video stays under the size asked for, and wrong options say so', async () => {
  const busy = await cli('render', 'end', '--', 'ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s={width}x{height}:r={fps}:d=4,noise=alls=12:allf=t', '-pix_fmt', 'yuv420p', '{out}');
  assert.equal(busy.code, 0, busy.text);
  const free = await cli('final', '360', 'end'), full = await last();
  assert.equal(free.code, 0, free.text);
  for (const format of ['mp4', 'h265', 'webm']) {
    const out = await cli('final', '360', 'end', '--under', '0.25', '--format', format);
    assert.equal(out.code, 0, out.text);
    const { path: file, bytes } = await last();
    assert.ok(full.bytes > 5e5 && bytes <= 2.5e5 && bytes > 1.5e5, `${format}: ${bytes} of 250000, ${full.bytes} without a limit`); // under it, and not wasting it
    assert.equal(probe(file)[0].width, 360);
  }
  for (const wrong of [['--fps', '500'], ['--format', 'avi'], ['--quality', 'great'], ['--under', '0.0001'], ['--from', '2', '--to', '1'], ['--to', '99'], ['--format', 'gif', '--fps', '60'], ['--format', 'mov', '--under', '5']])
    assert.equal((await cli('final', '360', ...wrong)).code, 1, wrong.join(' '));
  assert.equal((await web('/final', { height: 360, format: 'constructor' })).status, 400);
});
