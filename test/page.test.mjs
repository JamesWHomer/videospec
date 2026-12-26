// The page itself, pressed and played in a real browser: what the player does at the end of the film.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browse } from './browser.mjs';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-'));
let server, port, page;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const make = (slow = 0, ...more) => ['--', process.execPath, 'make.mjs', String(slow), '{out}', '{width}x{height}', '{fps}', ...more];

before(async () => {
  fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n- three\n');
  fs.writeFileSync(path.join(dir, 'make.mjs'), `import { execFileSync } from 'node:child_process';
const [slow, out, size, fps] = process.argv.slice(2);
await new Promise((r) => setTimeout(r, Number(slow)));
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=' + size + ':r=' + fps + ':d=1', '-pix_fmt', 'yuv420p', out]);`);
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4830', '--size', '640x360', '--fps', '12', '--preview', '180', '--jobs', '2'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(dir, '.videospec', 'film', 'server.json'), 'utf8')).port;
  await cli('direction', 'none');
  for (const id of ['one', 'two', 'three']) await cli('render', id, '--full', ...make());
  page = await browse(`http://127.0.0.1:${port}/`);
});
after(async () => { await page?.close(); await new Promise((r) => { server.once('exit', r); server.kill(); }); await new Promise((r) => setTimeout(r, 300)); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const FRAME = `Number(document.getElementById('frame').value)`, STOPPED = `document.body.classList.contains('paused')`, SAYS = `(document.getElementById('empty').hidden ? '' : document.getElementById('empty').textContent)`;
/** Play the last second up to the last frame, and see what it does then. */
async function toTheEnd(last) {
  await page.until('the film', `document.getElementById('total').textContent === 'of ${last}' && document.querySelector('#screen video.on')?.readyState >= 2`);
  await page.run(`{ const f = document.getElementById('frame'); f.value = ${last - 8}; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); }`);
  await page.until('going there', `${FRAME} === ${last - 8}`);
  await page.click('#play');
  await page.until('playing', `!${STOPPED}`);
  await page.until('the end', `${FRAME} === ${last}`);
  await new Promise((r) => setTimeout(r, 600));
}

test('at the end it stops, though a part before it is being made again', { timeout: 60e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  cli('building', 'one', 'warmer light');
  const again = cli('render', 'two', '--full', ...make(15e3));
  await page.until('the part in work', `/two/.test(document.getElementById('open-queue').textContent)`);
  await toTheEnd(35);
  assert.deepEqual([await page.run(SAYS), await page.run(STOPPED), await page.run(`document.getElementById('play').getAttribute('aria-label')`)], ['', true, 'Play']);
  await page.click('#play');
  await page.until('from the beginning', `!${STOPPED} && ${FRAME} < 24`);
  await page.click('#play');
  await again;
});

test('it waits for a part that is still to come, and carries on or stops when that changes', { timeout: 90e3 }, async (t) => {
  if (!page) return t.skip('no browser here');
  fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n- three\n- four\n');
  while (!/four/.test((await cli('status')).text)); // the file is read a moment after it is written
  await cli('sync');
  await cli('direction', 'none');
  await page.until('the new part', `/four/.test(document.getElementById('parts').textContent)`);
  await toTheEnd(35);
  assert.deepEqual([await page.run(SAYS), await page.run(STOPPED)], ['The next part is not made yet. This carries on when it is ready.', false]);
  await cli('building', 'four', 'the last scene');
  await page.until('that it is in work', `/still being made/.test(${SAYS})`);
  await cli('direction', 'four');
  await page.until('that it is no scene after all', `${SAYS} === '' && ${STOPPED}`);
  assert.equal(await page.run(FRAME), 35);
  await cli('direction', 'off', 'four');
  await toTheEnd(35);
  assert.match(await page.run(SAYS), /^The next part/);
  await cli('render', 'four', '--full', ...make());
  await page.until('the new part to play and the film to end', `${FRAME} === 47 && ${STOPPED} && ${SAYS} === ''`);
  assert.deepEqual(page.errors, []);
});
