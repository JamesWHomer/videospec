// A grid of neighbouring frames: which ones, in which order they are drawn, what goes before them, and how the page shows it.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { browse } from './browser.mjs';

const SKILL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec'), TOOL = path.join(SKILL, 'videospec.mjs');
registerHooks({ resolve: (what, context, next) => next(what === '/queue.js' ? new URL('./queue.js', context.parentURL).href : what, context) }); // the page asks its server for it
const { framesOf, seat, fit, takes } = await import('../.claude/skills/videospec/ui/grid.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-')), data = path.join(dir, '.videospec', 'film');
let server, base, page;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const post = async (where, body) => { const r = await fetch(`${base}${where}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const drawn = () => (fs.existsSync(path.join(dir, 'drawn.txt')) ? fs.readFileSync(path.join(dir, 'drawn.txt'), 'utf8').trim().split('\n') : []);
const shots = () => Object.values(JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).shots);
const until = async (what, is, ms = 15e3) => { for (const end = Date.now() + ms; ;) { const got = await is(); if (got) return got; if (Date.now() > end) throw new Error(`never: ${what}`); await wait(50); } };
async function start() {
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4820', '--size', '320x180', '--fps', '12', '--preview', '180', '--jobs', '2'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  base = `http://127.0.0.1:${JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port}`;
}
const stop = () => new Promise((r) => { server.once('exit', r); server.kill(); });

before(async () => {
  fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n- three\n');
  // Every frame has a grey of its own, so that a test can tell which one it sees. At full quality it is blue as well.
  fs.writeFileSync(path.join(dir, 'draw.mjs'), `import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const [first, out, size, fps, frame = 'all', off = 'none'] = process.argv.slice(2), one = frame !== 'all', grey = Number(first) + (one ? Number(frame) * 8 : 0);
fs.appendFileSync('drawn.txt', [first, frame, off].join(' ') + '\\n');
if (one) for (let i = 1; i <= 5; i++) { await new Promise((r) => setTimeout(r, 60)); console.log(i + '/5'); }
const c = one ? '' : '+N*8';
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'nullsrc=s=' + size + ':r=' + fps + ':d=1', '-vf', 'format=rgb24,geq=r=' + grey + c + ':g=' + grey + c + ':b=' + (one ? 255 : grey + c), ...(one ? ['-frames:v', '1'] : ['-pix_fmt', 'yuv420p']), out]);`);
  await start();
  await cli('direction', 'none');
  const command = (first) => ['--', process.execPath, 'draw.mjs', String(first), '{out}', '{width}x{height}', '{fps}'];
  for (const [id, first] of [['one', 20], ['two', 120]]) assert.equal((await cli('render', id, '--full', '--can-hide', 'motion=Motion blur', ...command(first), '{frame}', '{off}')).code, 0);
  assert.equal((await cli('render', 'three', '--full', ...command(60))).code, 0);
});
after(async () => { await page?.close(); await stop(); await wait(300); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('which frames a grid has', () => {
  const of = (across, down, gap, at, now, total) => framesOf({ across, down, gap, at }, now, total);
  assert.deepEqual(of(3, 1, 1, null, 10, 100), [9, 10, 11]);
  assert.deepEqual(of(3, 2, 5, [0, 1], 30, 40), [15, 20, 25, 30, 35, null], 'the current one where it was put, and nothing after the end');
  assert.deepEqual(of(2, 2, 1, [1, 1], 1, 9), [null, null, 0, 1]);
  assert.deepEqual([seat({ across: 6, down: 3, at: null }), seat({ across: 2, down: 1, at: [5, 2] })], [[2, 1], [1, 0]], 'in the middle, and inside a grid that became smaller');
  const { w, h } = fit({ across: 6, down: 3 }, 16 / 9, 1000, 400);
  assert.ok(w * 6 <= 1000 && h * 3 <= 400 && Math.abs(w / h - 16 / 9) < 0.05);
});

test('what the menu says of the time', () => {
  assert.equal(takes({ ms: 240e3, there: 3, stay: 0 }, 18), 'Full quality: about 4 min, 3 there already');
  assert.equal(takes({ there: 0, stay: 0, off: ['Motion blur'] }, 18), 'Full quality: time not known yet, without motion blur');
  assert.equal(takes({ ms: 0, there: 18, stay: 0 }, 18), 'Full quality: all are there already');
  assert.equal(takes({ ms: 11e3, there: 0, stay: 1 }, 18), 'Full quality: about 10 s, 1 stays as the preview');
  assert.match(takes({ ms: 0, there: 0, stay: 4 }, 4), /not possible here/);
});

test('its frames are drawn in the order asked for, a single picture goes before the rest, and what is dropped is not drawn', async () => {
  const frames = [6, 5, 7, 4, 8].map((local) => ({ clip: 'one', local })), from = drawn().length, asks = () => post('/grid', { frames, ask: true }).then((r) => r.body);
  assert.deepEqual([(await post('/grid', { frames: [] })).status, (await post('/grid', { frames: [{ clip: 'one', local: 99 }] })).status], [400, 400]);
  assert.deepEqual(await asks(), { there: 0, stay: 0, off: [] }, 'nobody knows how long it takes');
  const { body: { key, shots: got } } = await post('/grid', { frames });
  assert.equal(got.length, 5);
  await until('the first', () => drawn().length > from);
  await post('/frame', { clip: 'two', local: 3 });
  await until('two of them', () => shots().filter((s) => s.clip === 'one' && s.state === 'done').length >= 2);
  const { ms, there } = await asks();
  assert.ok(there >= 2 && ms > 300 && ms < 30e3, `${there} there, ${ms} ms for the others, by what the first ones took`);
  await post('/grid', { stop: key });
  await wait(900);
  const order = drawn().slice(from).map((l) => l.split(' ').slice(0, 2).join(' '));
  assert.deepEqual(order.slice(0, 3), ['20 6', '120 3', '20 5']);
  assert.ok(order.length < 6, `not all five: ${order}`);
  assert.equal(shots().filter((s) => s.state === 'rendering').length, 0);
});

test('a frame of a grid that the human opens alone is theirs, and stays when the grid is dropped', async () => {
  const { body: { key } } = await post('/grid', { frames: [9, 10, 11].map((local) => ({ clip: 'two', local })) });
  await post('/frame', { clip: 'two', local: 11 });
  await post('/grid', { stop: key });
  await until('it', () => shots().some((s) => s.clip === 'two' && s.local === 11 && s.state === 'done'));
  assert.ok(!shots().some((s) => s.clip === 'two' && s.local === 10));
});

test('how it was made outlasts a restart', async () => {
  const grid = { across: 4, down: 2, gap: 1, at: null, full: false, area: true };
  assert.equal((await post('/settings', { grid: { ...grid, across: 0 } })).status, 400);
  assert.equal((await post('/settings', { grid: { ...grid, at: [0, 'x'] } })).status, 400);
  await post('/settings', { grid });
  await stop(); await start();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).grid, grid);
});

const at = (n) => page.run(`{ const f = document.getElementById('frame'); f.value = ${n}; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); }`);
/** What each cell shows: its number, and red and blue in the middle of its picture. */
const cells = () => page.run(`[...document.querySelectorAll('#sheet > div > *')].map((n) => { const c = n.querySelector('canvas'); if (!c) return null; const [r, , b, a] = c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data; return { f: Number(n.querySelector('span').textContent), r, b, a, here: n.classList.contains('here') }; })`);
const LINE = `(document.querySelector('#sheet p')?.textContent ?? '')`, SAYS = `document.querySelector('.says').textContent`, NOTE = `document.querySelector('.time').textContent`, OPEN = `document.getElementById('grid-menu').matches(':popover-open')`;
const greyOf = (f) => [20, 120, 60][Math.floor(f / 12)] + (f % 12) * 8;

test('the menu, and a grid of previews over a cut', { timeout: 60e3 }, async (t) => {
  page = await browse(`${base}/`);
  if (!page) return t.skip('no browser here');
  await page.until('the film', `document.querySelector('#screen video.on')?.readyState >= 2 && !document.getElementById('grid').hidden`);
  await at(11);
  await page.click('#grid');
  await page.until('what comes out', `${OPEN} && ${SAYS} === '8 frames, 0:00.83 to 0:01.42'`);
  await page.key('Escape', 'Escape', 27);
  await page.until('it closed', `!${OPEN}`);
  await page.key('g', 'KeyG', 71);
  await page.click('#grid-menu [aria-label="More across"]');
  await page.until('one more column', `${SAYS} === '10 frames, 0:00.75 to 0:01.50'`);
  await page.click('.seats button'); // the first cell
  await page.until('the current frame first', `${SAYS} === '10 frames, 0:00.92 to 0:01.67'`);
  await page.click('.seats button:nth-child(3)');
  await page.click('#grid-menu [type=submit]');
  await page.until('ten pictures', `document.querySelectorAll('#sheet canvas').length === 10`);
  const got = await until('all previews', async () => { const all = await cells(); return all.every((c) => c.a) && all; });
  assert.deepEqual(got.map((c) => c.f), [9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  for (const { f, r, b } of got) assert.ok(Math.abs(r - greyOf(f)) < 5 && Math.abs(b - r) < 8, `frame ${f} shows ${r}, not ${greyOf(f)}`);
  assert.deepEqual(got.filter((c) => c.here).map((c) => c.f), [11]);
  assert.equal(await page.run(LINE), '10 frames, 0:00.75 to 0:01.50, preview');
  await page.click('#sheet > div button:nth-child(5)');
  await page.until('that frame, and no grid', `!document.getElementById('sheet') && document.getElementById('frame').value === '13'`);
  await until('the choice kept', () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).grid.across === 5);
});

test('at full quality each cell is replaced as its frame comes, with what the human switched off', { timeout: 60e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  await post('/settings', { off: ['motion'] });
  await at(22);
  const from = drawn().length;
  await page.click('#grid');
  await page.click('#grid-menu [value=full]');
  await page.until('its time', `/^Full quality: (about|there in|time not).*without motion blur, 6 stay as the preview$/.test(${NOTE})`);
  await page.click('#grid-menu [type=submit]');
  await page.until('the first', `/^Full quality: [1-3] of 10/.test(${LINE})`);
  const some = (await cells()).filter((c) => c.b - c.r > 40).map((c) => c.f);
  assert.ok(some.includes(22) && some.length < 4, `${some} came so far`);
  await page.until('all that can be drawn', `${LINE} === 'Full quality: 4 of 10, without motion blur. 6 stay as the preview, because their part can only be drawn as a whole'`);
  assert.deepEqual(drawn().slice(from), ['120 10 motion', '120 9 motion', '120 11 motion', '120 8 motion'], 'the current one first, then outwards');
  for (const { f, r, b } of await cells()) assert.ok(Math.abs(r - greyOf(f)) < 5 && (f < 24 ? b > 245 : Math.abs(b - r) < 8), `frame ${f} shows ${r} ${b}`);

  await page.run(`URL.createObjectURL = (b) => { window.saved = b; return 'blob:x'; }; HTMLAnchorElement.prototype.click = function () { window.savedAs = this.download; }; 0`);
  await page.click('#sheet footer button');
  await page.until('the picture', 'window.saved');
  assert.deepEqual(await page.run(`createImageBitmap(saved).then((i) => [savedAs, i.width > 5 * 300, i.height > 2 * 170])`), ['film frames 20 to 29.png', true, true]);

  await page.key('Escape', 'Escape', 27);
  await page.until('it closed', `!document.getElementById('sheet')`);
  await post('/settings', { off: [] });
});

test('playing drops what is not drawn yet, and over the end cells stay empty', { timeout: 60e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  await at(1);
  const from = drawn().length;
  await page.click('#grid');
  await page.until('fewer frames', `${SAYS} === '9 frames, 0:00.00 to 0:00.67'`);
  await page.click('#grid-menu [type=submit]');
  await until('one more than were there before', () => drawn().length > from);
  assert.equal((await cells())[0], null);
  await page.click('#play');
  await page.until('no grid', `!document.getElementById('sheet')`);
  await wait(900);
  assert.ok(drawn().length - from < 4, `${drawn().length - from} were begun`);
  assert.equal(shots().filter((s) => s.state === 'rendering').length, 0);
  assert.deepEqual(page.errors, []);
});

test('the menu and the grid fit at both sizes', { timeout: 60e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  if (!(await page.run(`document.body.classList.contains('paused')`))) await page.click('#play');
  for (const [w, h] of [[1600, 900], [1280, 800], [800, 700]]) {
    await page.size(w, h);
    await at(15);
    await page.click('#grid');
    await wait(150);
    const cut = (inside) => page.run(`(() => { const o = document.querySelector('${inside}').getBoundingClientRect(); return [...document.querySelectorAll('${inside} *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < o.left - 1 || r.right > o.right + 1 || r.top < o.top - 1 || r.bottom > o.bottom + 1 || (e.matches('p, label, button, small') && e.scrollWidth > e.clientWidth + 1)); }).map((e) => e.outerHTML.slice(0, 80)).concat(o.left < 0 || o.top < 0 || o.right > innerWidth || o.bottom > innerHeight ? ['all of it'] : []); })()`);
    assert.deepEqual(await cut('#grid-menu'), [], `the menu at ${w}`);
    await page.click('#grid-menu [type=submit]');
    await page.until('the grid', `document.querySelectorAll('#sheet canvas').length === 10`);
    assert.deepEqual(await cut('#sheet'), [], `the grid at ${w}`);
    await page.key('Escape', 'Escape', 27);
  }
});

test('a frame that cannot be drawn keeps its preview, and the reason is said', { timeout: 60e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  fs.writeFileSync(path.join(dir, 'dark.mjs'), `if (process.argv[6] !== 'all') throw new Error('the lamp is missing');\nawait import('./draw.mjs');`);
  assert.equal((await cli('render', 'three', '--full', '--', process.execPath, 'dark.mjs', '60', '{out}', '{width}x{height}', '{fps}', '{frame}')).code, 0);
  await page.size(1280, 800);
  await at(24);
  await page.click('#grid');
  await page.click('#grid-menu [type=submit]');
  await page.until('what went wrong', `/^Full quality: 2 of 10\\. 8 could not be drawn$/.test(${LINE})`);
  assert.equal(await page.run(`document.querySelector('#sheet p').title`), 'Error: the lamp is missing');
  for (const { f, r, b } of await cells()) assert.ok(Math.abs(r - greyOf(f)) < 5 && (f < 24 ? b > 245 : Math.abs(b - r) < 8), `frame ${f} shows ${r} ${b}`);
  await page.key('Escape', 'Escape', 27);
});

test('by keyboard, and after a break in the line to the server', { timeout: 60e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  await page.size(1280, 800);
  await at(6);
  await page.key('g', 'KeyG', 71);
  await page.until('the menu, ready to go', `${OPEN} && document.activeElement.textContent === 'Make grid'`);
  await page.run(`document.querySelector('.seats [aria-checked="true"]').focus()`);
  await page.key('ArrowRight', 'ArrowRight', 39);
  await page.until('one to the right', `document.activeElement.getAttribute('aria-label') === 'Row 1, column 4' && document.activeElement.getAttribute('aria-checked') === 'true'`);
  await page.run(`{ const i = document.getElementById('grid-gap'); i.focus(); i.value = '2'; i.dispatchEvent(new Event('input')); }`);
  await page.until('every 2nd', `/every 2nd/.test(${SAYS})`);
  await stop(); await start(); // what it was drawing is forgotten, what it had is not
  await page.key('Enter', 'Enter', 13, '\r');
  await page.until('the grid', `!!document.getElementById('sheet')`);
  await page.until('one of it', `/^Full quality: [1-9]/.test(${LINE})`);
  await stop(); await wait(300); await start();
  await page.until('all of it, asked for again', `/^10 frames, .*, full quality$/.test(${LINE})`, 30e3);
  await wait(100); // it is saved a moment later
  assert.equal(shots().filter((s) => s.state === 'rendering').length, 0);
  assert.ok((await cells()).every((c) => c.b > 245));
  await page.key('Escape', 'Escape', 27);
});
