// How a note stands: pending, read, being worked on, rendering, finished. In the words the app shows, and through the real command and server.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FACES, WORDS, inBrief, nextNote, ordered, says, stacks, tally, when } from '../.claude/skills/videospec/ui/notes.js';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-')), data = path.join(dir, '.videospec', 'film'), saved = path.join(data, 'state.json');
let server, port;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const web = async (url, body) => { const r = await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return r.json(); };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
/** What the page has now. */
async function notes() {
  const stop = new AbortController(), res = await fetch(`http://127.0.0.1:${port}/events`, { signal: stop.signal });
  let text = '';
  for await (const piece of res.body) { text += Buffer.from(piece); if (text.includes('\n\nevent: spec')) break; }
  stop.abort();
  return JSON.parse(text.match(/^event: state\ndata: (.*)$/m)[1]).prompts;
}
const note = async (id) => (await notes()).find((p) => p.id === id);
async function open() {
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4970', '--size', '640x360'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port;
}
const close = async () => { await new Promise((r) => { server.once('exit', r); server.kill(); }); await nap(300); };

before(async () => { fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n'); await open(); });
after(async () => { await close(); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('it says where a note stands, and nothing it does not know', () => {
  const at = (h, m, day = 26) => new Date(2026, 11, day, h, m).getTime(), now = at(12, 30);
  assert.equal(when(at(9, 5), now), '9:05');
  assert.equal(when(at(9, 5, 24), now), '24 Dec, 9:05');
  assert.equal(says({ stage: 'sent', sentAt: at(10, 40) }, now), 'Sent 10:40, not read yet');
  assert.equal(says({ stage: 'sent', sentAt: at(10, 40), seenAt: at(10, 41) }, now), 'Sent 10:40, not read yet', 'handed over is not read');
  const work = { stage: 'work', sentAt: at(10, 40), seenAt: at(10, 41), readAt: at(10, 51), onAt: at(10, 55) };
  assert.equal(says({ ...work, stage: 'read', onAt: undefined }, now), 'Sent 10:40, read 10:51');
  assert.equal(says(work, now), 'Sent 10:40, read 10:51, being worked on since 10:55');
  assert.equal(says({ ...work, stage: 'render' }, now), 'Sent 10:40, read 10:51, being worked on since 10:55, rendering now');
  assert.equal(says({ ...work, stage: 'render', renderAt: at(11, 2) }, now), 'Sent 10:40, read 10:51, being worked on since 10:55, rendering since 11:02');
  assert.equal(says({ ...work, stage: 'done', doneAt: at(11, 20) }, now), 'Sent 10:40, read 10:51, worked on from 10:55, done 11:20');
  assert.equal(says({ stage: 'read', seenAt: at(10, 41) }, now), 'Read 10:41', 'a server from before says it like this');
  assert.deepEqual(['sent', 'read', 'work', 'done'].map((stage) => says({ stage })), ['Sent, not read yet', 'Read', 'Being worked on', 'Done'], 'from before the times were kept');
  assert.equal(WORDS.sent, 'Pending');
  assert.deepEqual([Object.keys(FACES), Object.keys(WORDS)], Array(2).fill(['sent', 'read', 'ask', 'work', 'render', 'done']));
  assert.equal(new Set(Object.values(FACES)).size, 6, 'no two stages look the same');
});

test('a part counts only its open notes', () => {
  const list = (...stages) => stages.map((stage) => ({ stage }));
  assert.deepEqual(tally(list('draft', 'sent', 'read', 'work', 'work', 'render', 'done')), { open: 6, asks: 0, done: 1, says: '1 not sent, 1 pending, 1 read, 2 being worked on, 1 rendering, 1 finished' });
  assert.deepEqual(tally(list('done', 'done')), { open: 0, asks: 0, done: 2, says: '2 finished' });
  assert.deepEqual(tally([]), { open: 0, asks: 0, done: 0, says: '' });
});

test('a note stays pending until the agent says that it read it, and is at work once somebody begins', { timeout: 40e3 }, async () => {
  const begun = Date.now();
  for (const text of ['warmer', 'slower', 'later']) await web('/prompts', { node: 'one', text });
  assert.match((await cli('on', 'p1')).text, /p1 has not been sent yet/);
  await web('/send', { ids: ['p1', 'p2'] });
  let p = await note('p1');
  assert.deepEqual([p.state, p.sentAt >= begun, p.seenAt], ['sent', true, undefined]);
  assert.match((await cli('wait')).text, /2 prompts from the human/);
  p = await note('p1');
  assert.deepEqual([p.stage, p.seenAt >= p.sentAt, p.readAt], ['sent', true, undefined], 'handed over, which says nothing');
  assert.match((await cli('status')).text, /not confirmed as read[^\n]*pending: p1, p2\. Once you have read them: read p1 p2/);
  assert.match((await cli('read', 'p3')).text, /p3 has not been sent yet/);
  assert.equal((await cli('read')).code, 1);
  assert.deepEqual(await cli('read', 'p1', 'p2'), { code: 0, text: 'ok' });
  p = await note('p1');
  assert.deepEqual([p.stage, p.readAt >= p.seenAt, p.onAt], ['read', true, undefined]);
  const status = (await cli('status')).text;
  assert.match(status, /\[p1\] .*read\n/);
  assert.doesNotMatch(status, /not confirmed/);
  assert.deepEqual(await cli('on', 'p1'), { code: 0, text: 'ok' });
  assert.deepEqual([(await note('p1')).stage, (await note('p2')).stage], ['work', 'read'], 'only the one that somebody began on');
  p = await note('p1');
  assert.ok(p.state === 'seen' && p.onAt >= p.readAt);
  assert.match((await cli('status')).text, /\[p1\] .*being worked on/);
  await cli('on', 'p1');
  await cli('read', 'p1');
  assert.deepEqual([(await note('p1')).stage, (await note('p1')).onAt], ['work', p.onAt], 'saying it again changes nothing');
  assert.equal((await cli('done', 'p1', 'It is warmer.')).text, 'Closed. 1 still open.');
  p = await note('p1');
  assert.deepEqual([p.state, p.reply, p.doneAt >= p.onAt], ['done', 'It is warmer.', true]);

  assert.match((await cli('on', 'p1')).text, /p1 is closed/);
  assert.match((await cli('on', 'p2', 'p9')).text, /No prompt called p9/);
  assert.equal((await cli('on')).code, 1);
});

test('a note is handed over once, also when it was taken without wait or never confirmed', { timeout: 40e3 }, async () => {
  await web('/send', { ids: ['p3'] });
  await cli('on', 'p3');
  const p = await note('p3');
  assert.ok(p.stage === 'work' && p.readAt === p.onAt, 'whoever begins on it has read it');
  await web('/prompts', { node: 'two', text: 'the next one', send: true });
  const { text } = await cli('wait');
  assert.match(text, /^1 prompt from the human/);
  assert.doesNotMatch(text, /later/);
  assert.equal((await note('p4')).stage, 'sent');
  await web('/prompts', { node: 'two', text: 'and one more', send: true });
  const again = (await cli('wait')).text;
  assert.match(again, /^1 prompt from the human[\s\S]*and one more/);
  assert.doesNotMatch(again, /the next one/, 'pending, but the agent has it');
  await cli('done', 'p4', 'Done at once.');
  const done = await note('p4');
  assert.ok(done.stage === 'done' && done.readAt && !done.onAt);
});

test('in a project from before, notes at work stay so, and those nobody confirmed are pending', { timeout: 40e3 }, async () => {
  await close();
  const old = JSON.parse(fs.readFileSync(saved, 'utf8'));
  const began = Date.now() - 60e3;
  for (const p of old.prompts) { delete p.sentAt; delete p.readAt; delete p.onAt; if (p.id !== 'p3') delete p.seenAt; }
  Object.assign(old.prompts.find((p) => p.id === 'p3'), { seenAt: began - 60e3, onAt: began });
  fs.writeFileSync(saved, JSON.stringify(old));
  await open();
  const [p1, p2, p3] = await notes();
  assert.deepEqual([p1.stage, p2.stage, p3.stage], ['done', 'sent', 'work']);
  await cli('on', 'p3');
  const p = await note('p3');
  assert.deepEqual([p.onAt, p.readAt], [began, undefined], 'no time is made up afterwards');
  assert.match(says(p), /^Read .*, being worked on since /);
});

test('rendering shows by itself, for a note that is at work', { timeout: 60e3 }, async () => {
  const stage = async (id) => (await note(id)).stage, first = await web('/prompts', { node: 'one', text: 'brighter' }), all = await web('/prompts', { node: 'video', text: 'calmer' });
  assert.equal(await stage(first.id), 'draft');
  await web('/send', { ids: [first.id, all.id] });
  assert.equal(await stage(first.id), 'sent');
  assert.match((await cli('wait')).text, /read <id>\.\.\. as soon as[^.]*on <id> when you or a subagent[^.]*rendering <id>/);
  assert.equal(await stage(first.id), 'sent');

  const making = cli('render', 'one', '--', 'node', '-e', 'setTimeout(() => process.exit(1), 6000)', '{out}');
  await cli('outside', 'film', '--title', 'Full HD film', '--part', 'one');
  for (let i = 0; i < 40 && !/one .*rendering/.test((await cli('status')).text); i++) await nap(100);
  assert.equal(await stage(first.id), 'sent', 'its part renders, but not for this');
  await cli('read', first.id, all.id);
  assert.equal(await stage(first.id), 'read', 'nor for this');
  await cli('outside', 'film', 'done');
  await cli('on', first.id, all.id);
  assert.deepEqual([await stage(first.id), await stage(all.id)], ['render', 'work'], 'the whole video is not rendering because one part is');
  assert.equal((await making).code, 1);
  assert.equal(await stage(first.id), 'work', 'a render that ended is not a finished prompt');

  await cli('outside', 'film', '--title', 'Full HD film', '--part', 'one');
  assert.equal(await stage(first.id), 'render');
  await cli('outside', 'film', '--title', 'Full HD film', '--part', 'two');
  assert.equal(await stage(first.id), 'work', 'it draws another part now');
  assert.match((await cli('outside', 'film', '--title', 'Full HD film', '--part', 'nine')).text, /nine/);
  await cli('outside', 'film', 'done');

  await cli('rendering', all.id);
  assert.equal(await stage(all.id), 'render');
  assert.match((await cli('status')).text, new RegExp(`\\[${all.id}\\] .*rendering`));
  await cli('on', all.id);
  assert.equal(await stage(all.id), 'work', 'there was more to do');
  await cli('done', all.id, 'Calmer.');
  assert.equal(await stage(all.id), 'done');
});

test('a change to the spec goes through the same stages, one entry for each part', { timeout: 40e3 }, async () => {
  const was = '- one\n- two\n', waiting = cli('wait');
  await nap(1500);
  await web('/spec', { base: was, text: '- one, but red\n- two\n- three\n' });
  assert.ok(!(await notes()).some((p) => p.edit), 'not sent yet');
  await web('/send', { spec: true });
  const { text } = await waiting;
  assert.match(text, /edited the spec[\s\S]*\+ - three[\s\S]*e1 \(in one[^)]*\), e2 \(in three\)/);
  const [a, b] = (await notes()).filter((p) => p.edit);
  assert.deepEqual([a.id, a.stage, a.edit.map((c) => c.sign + c.text), a.text], ['e1', 'sent', ['-- one', '+- one, but red'], '- one, but red']);
  assert.deepEqual([b.id, b.stage, b.edit.map((c) => c.sign + c.text)], ['e2', 'sent', ['+- three']]);
  await cli('read', 'e1', 'e2');
  await cli('on', 'e1');
  assert.deepEqual([(await note('e1')).stage, (await note('e2')).stage], ['work', 'read']);
  assert.match((await cli('status')).text, /\[e1\] .*being worked on\n.*changed the spec here:\n {2}- - one\n {2}\+ - one, but red/);
  await cli('done', 'e1', 'It is red.');
  assert.equal((await note('e1')).stage, 'done');

  await web('/spec', { base: '- one, but red\n- two\n- three\n', text: '- one, but red\n- three\n' });
  await web('/send', { spec: true });
  assert.match((await cli('sync')).text, /e3/, 'taken without wait');
  const gone = await note('e3');
  assert.deepEqual([gone.stage, gone.text], ['sent', 'Removed: - two']);
});

test('a click on the symbols of one place goes through them, the ones that need you first', () => {
  const note = (id, stage) => ({ id, stage, state: stage === 'done' ? 'done' : 'sent' }), here = [note('p1', 'done'), note('p2', 'sent'), note('p3', 'ask'), note('p4', 'work')];
  assert.deepEqual(ordered(here).map((p) => p.id), ['p3', 'p2', 'p4', 'p1']);
  const went = [];
  for (let i = 0; i < 5; i++) went.push(nextNote(here, went.at(-1)).id);
  assert.deepEqual(went, ['p3', 'p2', 'p4', 'p1', 'p3']);
  assert.equal(nextNote(here, 'p99').id, 'p3', 'coming from somewhere else, the first');
  assert.equal(nextNote([], 'p1'), undefined);
});

test('symbols that hide each other share one place, the others do not', () => {
  const at = (...xs) => stacks(xs.map((x) => ({ x }))).map((s) => s.map((m) => m.x));
  assert.deepEqual(at(100, 40, 100, 104), [[40], [100, 100, 104]]);
  assert.deepEqual(at(10, 18, 26), [[10, 18], [26]], 'a row of them does not become one');
  assert.deepEqual(at(), []);
  assert.equal(inBrief('short'), 'short');
  assert.equal(inBrief('a long note about the lamp', 10), 'a long not…');
});
