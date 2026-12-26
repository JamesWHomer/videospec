// What a part's command can leave out of a picture: asked for, kept with the choice it was drawn with, saved, and never in a video.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browse } from './browser.mjs';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-')), data = path.join(dir, '.videospec', 'film');
let server, base, page;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const post = async (where, body) => { const r = await fetch(`${base}${where}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const drawn = () => (fs.existsSync(path.join(dir, 'drawn.txt')) ? fs.readFileSync(path.join(dir, 'drawn.txt'), 'utf8').trim().split('\n') : []);
const singles = () => drawn().filter((l) => !/ all all /.test(l));
const COMMAND = ['--', process.execPath, 'draw.mjs', '{out}', '{width}x{height}', '{fps}', '{frame}', '{box}', '{off}'], CAN = ['--can-hide', 'motion=Motion blur,focus=Focus blur,shine=Shine'];
async function start() {
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4835', '--size', '640x360', '--fps', '12', '--preview', '180', '--jobs', '2'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  base = `http://127.0.0.1:${JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port}`;
}
const stop = () => new Promise((r) => { server.once('exit', r); server.kill(); });
/** Ask for a picture until it is done. */
async function picture(what) {
  for (let i = 0; i < 200; i++) { const { body } = await post('/frame', what); if (body?.state !== 'rendering') return body; await wait(50); }
  throw new Error('the picture never came');
}

before(async () => {
  fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n');
  fs.writeFileSync(path.join(dir, 'draw.mjs'), `import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const [out, size, fps, frame, box, off] = process.argv.slice(2), one = frame !== 'all';
fs.appendFileSync('drawn.txt', [size, frame, box, off].join(' ') + '\\n');
if (one) for (let i = 1; i <= 10; i++) { await new Promise((r) => setTimeout(r, 90)); console.log(i + '/10'); }
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=' + size + ':r=' + fps + (one ? '' : ':d=2'), ...(one ? ['-frames:v', '1'] : ['-pix_fmt', 'yuv420p']), out]);`);
  await start();
  await cli('direction', 'none');
  assert.equal((await cli('render', 'one', '--full', ...CAN, ...COMMAND)).code, 0);
  assert.equal((await cli('render', 'two', '--full', ...COMMAND.slice(0, -1))).code, 0);
});
after(async () => { await page?.close(); await stop(); await wait(300); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('a command has to say what it can leave out, and ask for it', async () => {
  for (const [said, command, why] of [['motion', COMMAND, /names and what to call them/], ['none=Nothing', COMMAND, /names and what to call them/], ['motion=A,motion=B', COMMAND, /a name twice/], ['motion=Motion blur', COMMAND.slice(0, -1), /needs \{off\}/]]) {
    const { code, text } = await cli('render', 'two', '--can-hide', said, ...command);
    assert.equal(code, 1); assert.match(text, why);
  }
  assert.equal((await post('/settings', { off: ['../x'] })).status, 400);
});

test('a picture is drawn with the choice and belongs to it; the zoom uses it too; a video never does', async () => {
  const first = await picture({ clip: 'one', local: 3 });
  assert.equal(first.off, undefined);
  await post('/settings', { off: ['shine', 'motion', 'steam'] }); // steam is of another project's parts
  const second = await picture({ clip: 'one', local: 3 });
  assert.deepEqual([second.off, second.key === first.key], [['Motion blur', 'Shine'], false]);
  const area = await picture({ clip: 'one', local: 3, box: [0, 0, 0.5, 0.5] });
  assert.deepEqual(area.off, ['Motion blur', 'Shine']);
  assert.equal((await picture({ clip: 'two', local: 3 })).off, undefined, 'this one can leave nothing out');
  assert.deepEqual(singles().map((l) => l.split(' ')[3] || 'not asked'), ['none', 'motion,shine', 'motion,shine', 'not asked']);
  const before = drawn().length;
  await post('/settings', { off: [] });
  assert.equal((await picture({ clip: 'one', local: 3 })).key, first.key);
  await post('/settings', { off: ['motion', 'shine'] });
  assert.equal((await picture({ clip: 'one', local: 3 })).key, second.key);
  assert.equal(drawn().length, before, 'both were kept');
  assert.equal((await cli('render', 'one', '--full')).code, 0);
  assert.match(drawn().at(-1), / all all none$/);
});

test('the choice and the buttons outlast a restart', async () => {
  await stop(); await start();
  const { off } = await picture({ clip: 'one', local: 5 });
  assert.deepEqual(off, ['Motion blur', 'Shine']);
  await post('/settings', { off: [] });
});

const OPEN = `document.getElementById('hides').classList.contains('open') && !document.getElementById('hides').inert`, WORDS = `(document.getElementById('shot-words').hidden ? '' : document.getElementById('shot-words').textContent)`;
const X = `Math.round(document.querySelector('#hides [name=focus]').getBoundingClientRect().left)`, PRESSED = `[...document.querySelectorAll('#hides button')].map((b) => b.textContent + ' ' + b.getAttribute('aria-pressed')).join()`;
const at = (n) => page.run(`{ const f = document.getElementById('frame'); f.value = ${n}; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); }`);

test('the buttons open beside the eye, switch at once and close with the picture', { timeout: 90e3 }, async (t) => {
  page = await browse(`${base}/`);
  if (!page) return t.skip('no browser here');
  await page.until('the film', `document.querySelector('#screen video.on')?.readyState >= 2`);
  assert.equal(await page.run(OPEN), false);
  await at(8);
  await page.click('#eye');
  await page.until('the buttons', OPEN);
  assert.equal(await page.run(PRESSED), 'Motion blur true,Focus blur true,SShine true'); // the S is its sign, for want of a drawn one
  await page.until('it being drawn', `/^Drawing \\d/.test(${WORDS})`);
  await wait(300); // they have slid open
  const x = await page.run(X), high = await page.run(`document.getElementById('desk').offsetHeight`), had = singles().length;
  await page.click('#hides [name=motion]');
  await page.until('the other picture', `${WORDS} === 'Full quality, 640 × 360, without motion blur'`);
  assert.deepEqual([await page.run(X), await page.run(`document.getElementById('desk').offsetHeight`)], [x, high], 'nothing moves under the mouse');
  assert.deepEqual(singles().slice(had).map((l) => l.split(' ').at(-1)), ['motion']);
  await wait(300); // it is saved a moment later
  const shots = Object.values(JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).shots).filter((s) => s.local === 8);
  assert.deepEqual(shots.map((s) => s.off), [['Motion blur']], 'the one with the old choice was dropped');

  await page.key('Escape', 'Escape', 27);
  await page.until('them closed', `!(${OPEN}) && ${WORDS} === ''`);
  await page.run(`location.reload()`); await wait(300);
  await page.until('the film again', `document.querySelector('#screen video.on')?.readyState >= 2`);
  await at(8);
  await page.key('v', 'KeyV', 86);
  await page.until('the kept choice', `${OPEN} && ${WORDS} === 'Full quality, 640 × 360, without motion blur'`);
  await at(9);
  await page.until('them closed by moving on', `!(${OPEN})`);
  await page.click('#eye'); await page.until('the buttons', OPEN);
  await page.click('#play');
  await page.until('them closed by playing', `!(${OPEN})`);
  await page.click('#play');
});

test('by keyboard, and only where the command can leave something out', { timeout: 60e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  await at(6);
  await page.run(`document.getElementById('eye').focus()`);
  await page.key('Enter', 'Enter', 13, '\r');
  await page.until('the buttons', OPEN);
  for (let i = 0; i < 3; i++) await page.key('Tab', 'Tab', 9); // past the grid button and the first of them
  assert.equal(await page.run(`document.activeElement.name`), 'focus');
  await page.key('Enter', 'Enter', 13, '\r');
  await page.until('it switched off', `/without motion blur and focus blur$/.test(${WORDS})`);
  assert.equal(await page.run(`document.activeElement.name`), 'focus', 'ready for the next press');
  await page.key('Escape', 'Escape', 27);
  await page.until('them closed', `!(${OPEN})`);
  assert.equal(await page.run(`document.activeElement.id`), 'eye');
  await at(30); // in the second part
  await page.click('#eye');
  await page.until('its picture', `/^Full quality/.test(${WORDS})`);
  assert.deepEqual([await page.run(OPEN), await page.run(WORDS)], [false, 'Full quality, 640 × 360']);
  assert.deepEqual(page.errors, []);
});

test('the line has room for them in narrow windows', { timeout: 60e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  await at(6);
  await page.click('#eye'); await page.until('the buttons', OPEN);
  for (const [width, signs] of [[1280, false], [800, true], [620, true]]) {
    await page.until('the picture, so that nothing else redraws', `/^Full quality/.test(${WORDS})`);
    await page.size(width, 800);
    await page.until(`${signs ? 'signs' : 'words'} at ${width}`, `document.getElementById('hides').classList.contains('tight') === ${signs}`, 600);
    assert.ok(await page.run(`(() => { const d = document.getElementById('desk'), r = document.querySelector('#hides button:last-child').getBoundingClientRect(); return d.scrollWidth <= d.clientWidth && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`), `it fits at ${width}`);
  }
});
