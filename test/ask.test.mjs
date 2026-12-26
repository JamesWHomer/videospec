// The agent asks something about a prompt, the human answers in the app, and the answer reaches the agent. Through the real command and server.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { says, tally } from '../.claude/skills/videospec/ui/notes.js';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'skills', 'videospec', 'videospec.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'videospec-test-')), data = path.join(dir, '.videospec', 'film'), saved = path.join(data, 'state.json');
let server, port;
const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [TOOL, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e?.code ?? 0, text: (out + err).trim() })));
const web = async (url, body) => { const r = await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return r.json(); };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
/** What the page has now. */
async function view() {
  const stop = new AbortController(), res = await fetch(`http://127.0.0.1:${port}/events`, { signal: stop.signal });
  let text = '';
  for await (const piece of res.body) { text += Buffer.from(piece); if (text.includes('\n\nevent: spec')) break; }
  stop.abort();
  return JSON.parse(text.match(/^event: state\ndata: (.*)$/m)[1]);
}
const note = async (id) => (await view()).prompts.find((p) => p.id === id);
const answer = async (id, text) => web('/answer', { id, at: (await note(id)).asks.at(-1).at, text });
async function open() {
  server = spawn(process.execPath, [TOOL, 'open', path.join(dir, 'film.md'), '--no-browser', '--port', '4990', '--size', '640x360'], { cwd: dir });
  await new Promise((resolve, reject) => { server.stdout.on('data', (d) => /running at/.test(d) && resolve()); server.stderr.on('data', (d) => reject(new Error(String(d)))); });
  port = JSON.parse(fs.readFileSync(path.join(data, 'server.json'), 'utf8')).port;
}
const close = async () => { await new Promise((r) => { server.once('exit', r); server.kill(); }); await nap(300); };
const slow = { timeout: 60e3 };

before(async () => { fs.writeFileSync(path.join(dir, 'film.md'), '- one\n- two\n- three\n'); await open(); });
after(async () => { await close(); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('a note says when it was asked about and answered', () => {
  const at = (h, m) => new Date(2026, 11, 26, h, m).getTime(), now = at(12, 30), sent = { sentAt: at(10, 40) };
  const open = { q: 'Which?', at: at(10, 50) }, closed = { ...open, answer: 'This', answeredAt: at(11, 2) };
  assert.equal(says({ ...sent, stage: 'ask', readAt: at(10, 45), asks: [open] }, now), 'Sent 10:40, read 10:45, asked 10:50, not answered');
  assert.equal(says({ ...sent, stage: 'ask', readAt: at(10, 45), onAt: at(10, 47), asks: [open] }, now), 'Sent 10:40, read 10:45, being worked on since 10:47, asked 10:50, not answered');
  assert.equal(says({ ...sent, stage: 'sent', asks: [closed] }, now), 'Sent 10:40, asked 10:50, answered 11:02, not read yet');
  assert.equal(says({ ...sent, stage: 'work', readAt: at(11, 3), onAt: at(11, 5), asks: [closed] }, now), 'Sent 10:40, asked 10:50, answered 11:02, read 11:03, being worked on since 11:05');
  assert.equal(says({ ...sent, stage: 'done', readAt: at(10, 45), doneAt: at(11, 20), asks: [open] }, now), 'Sent 10:40, read 10:45, asked 10:50, not answered, done 11:20');
  assert.deepEqual(tally([{ stage: 'ask' }, { stage: 'work' }, { stage: 'ask' }]), { open: 3, asks: 2, done: 0, says: '2 questions for you, 1 being worked on' });
});

test('the agent asks, the human answers, and the note goes through its stages again', slow, async () => {
  await web('/prompts', { node: 'one', text: 'Make the lamp warmer', send: true });
  await web('/prompts', { node: 'two', text: 'Slower', send: true });
  await cli('wait');
  assert.match((await cli('ask', 'p1')).text, /ask <prompt> "question"/);
  assert.match((await cli('ask', 'p1', 'Which?', '--choices', 'A')).text, /at least two/);
  assert.match((await cli('ask', 'p9', 'Which?')).text, /No prompt called p9/);
  assert.equal((await note('p1')).asks, undefined);
  assert.match((await cli('ask', 'p1', 'Which lamp do you mean?', '--choices', 'The floor lamp| Ceiling |')).text, /^Asked\..*through wait/);
  let p = await note('p1');
  assert.deepEqual([p.stage, p.asks.length, p.asks[0].q, p.asks[0].choices], ['ask', 1, 'Which lamp do you mean?', ['The floor lamp', 'Ceiling']]);
  assert.ok(p.readAt, 'who asks has read it');
  assert.match((await cli('status')).text, /\[p1\] .*waiting for an answer[\s\S]*has not answered yet[^\n]*\n {2}p1: "Which lamp do you mean\?"/);

  await cli('on', 'p2');
  assert.deepEqual([(await note('p2')).stage, (await note('p1')).stage], ['work', 'ask'], 'everything else goes on');
  assert.equal((await cli('done', 'p2', 'Slower.')).code, 0);
  assert.equal((await view()).agent, 'working');

  const waiting = cli('wait');
  for (let i = 0; i < 40 && (await view()).agent !== 'ready'; i++) await nap(100);
  assert.equal((await view()).agent, 'ready', 'it only waits for the human now');
  assert.match((await web('/answer', { id: 'p1', at: 1, text: 'x' })).error, /asks something else now/);
  assert.match((await answer('p1', '  ')).error, /Write an answer/);
  assert.deepEqual(await answer('p1', 'The floor lamp\nbut not too warm'), {});
  const { text } = await waiting;
  assert.match(text, /^1 answer from the human to what you asked:\n\n\[p1\] .*one.*\n[\s\S]*"Make the lamp warmer"\n {2}you asked: "Which lamp do you mean\?" \(The floor lamp \| Ceiling\)\n {2}they answered: "The floor lamp\nbut not too warm"/);
  p = await note('p1');
  assert.deepEqual([p.stage, p.readAt, p.onAt], ['sent', undefined, undefined], 'pending, until the agent says that it read the answer');
  assert.match((await cli('status')).text, /not confirmed as read[^\n]*p1/);
  await cli('read', 'p1');
  assert.equal((await note('p1')).stage, 'read');
  await cli('on', 'p1');
  assert.equal((await note('p1')).stage, 'work');
  assert.match((await answer('p1', 'again')).error, /not open any more/);
});

test('it asks a second time, and done closes a question that is still open', slow, async () => {
  await cli('ask', 'p1', 'How warm?');
  assert.match((await cli('ask', 'p1', 'How warm, from 1 to 5?')).text, /in place of your question/);
  let p = await note('p1');
  assert.deepEqual([p.stage, p.asks.map((q) => q.q)], ['ask', ['Which lamp do you mean?', 'How warm, from 1 to 5?']]);
  await cli('done', 'p1', 'A bit warmer.');
  p = await note('p1');
  assert.deepEqual([p.stage, p.asks[0].answer, p.asks[1].answer], ['done', 'The floor lamp\nbut not too warm', undefined], 'both stay readable');
  assert.match((await answer('p1', '3')).error, /not open any more/);
  assert.match((await cli('ask', 'p1', 'More?')).text, /p1 is closed/);
  assert.doesNotMatch((await cli('status')).text, /has not answered yet/);
});

test('an answer the agent has not seen is never passed over', slow, async () => {
  await web('/prompts', { node: 'two', text: 'Move it', send: true });
  await web('/prompts', { node: 'three', text: 'Another colour', send: true });
  await cli('wait');
  await cli('ask', 'p3', 'Left or right?');
  await cli('ask', 'p4', 'Which colour?', '--choices', 'Red|Blue');
  await answer('p3', 'Left');
  await answer('p4', 'Blue');
  assert.match((await cli('status')).text, /has answered, and you have not read it yet:[\s\S]*they answered: "Left"[\s\S]*they answered: "Blue"[\s\S]*read p3 p4/);
  const early = await cli('done', 'p3', 'Moved it right.');
  assert.ok(early.code === 1 && /Not closed[\s\S]*they answered: "Left"/.test(early.text));
  assert.equal((await note('p3')).stage, 'sent');
  assert.match((await cli('on', 'p4')).text, /^ok\n\nThe human has answered you meanwhile:[\s\S]*they answered: "Blue"/);
  assert.equal((await cli('done', 'p3', 'Moved it left.')).code, 0);
  assert.equal((await note('p3')).stage, 'done');
  await web('/prompts', { node: 'one', text: 'The next one', send: true });
  const { text } = await cli('wait');
  assert.match(text, /^1 prompt from the human/);
  assert.doesNotMatch(text, /Blue|Left/, 'it has those');
});

test('a change to the spec can be asked about, and a restart loses nothing', slow, async () => {
  const was = '- one\n- two\n- three\n';
  await web('/spec', { base: was, text: '- one, at night\n- two\n- three\n' });
  await nap(600);
  await web('/send', { spec: true });
  await cli('wait');
  assert.equal((await cli('ask', 'e1', 'Is the moon out?', '--choices', 'Yes|No')).code, 0);
  await cli('ask', 'p5', 'Which one?');
  await answer('p5', 'The last');
  await close();
  await open();
  const [e, p] = [await note('e1'), await note('p5')];
  assert.deepEqual([e.stage, e.asks[0].choices, p.stage, p.asks[0].answer], ['ask', ['Yes', 'No'], 'sent', 'The last']);
  await answer('e1', 'Yes');
  const { text } = await cli('wait');
  assert.match(text, /^2 answers from the human/);
  assert.match(text, /\[e1\][\s\S]*changed the spec here:\n {2}- - one\n {2}\+ - one, at night\n {2}you asked: "Is the moon out\?" \(Yes \| No\)\n {2}they answered: "Yes"/);
  assert.match((await cli('done', 'e1', 'It is night.')).text, /^Closed/);
});

test('a project from before questions opens as it was', slow, async () => {
  await close();
  const old = JSON.parse(fs.readFileSync(saved, 'utf8'));
  for (const p of old.prompts) delete p.asks;
  fs.writeFileSync(saved, JSON.stringify(old));
  await open();
  const { prompts } = await view();
  assert.deepEqual(prompts.map((p) => [p.id, p.stage]), [['p1', 'done'], ['p2', 'done'], ['p3', 'done'], ['p4', 'work'], ['p5', 'sent'], ['e1', 'done']]);
  assert.equal((await cli('status')).code, 0);
});
