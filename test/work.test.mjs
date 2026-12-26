// The queue on its own: what goes first, what is held, and what makes way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { queue, RANK } from '../.claude/skills/videospec/work.mjs';

const nap = (ms = 5) => new Promise((r) => setTimeout(r, ms));
/** A queue whose work runs until it is told to finish. `now` is what settings() gives, to change as it goes. */
function bench(now = {}) {
  const parts = ['a', 'b', 'c', 'd'], state = { jobs: 1, limit: 100, paused: null, on: null, playing: false, ...now }, log = [], jobs = {};
  const away = (id) => { const at = parts.indexOf(state.on), n = parts.indexOf(id); return at < 0 ? n + 1 : (n - at + parts.length) % parts.length; };
  const q = queue({ settings: () => ({ ...state, away }), changed: () => {} });
  const add = (name, how) => {
    const job = (jobs[name] = { starts: 0 });
    job.task = q.add(how, (on) => new Promise((yes, no) => { job.starts++; job.on = on; log.push(name); job.finish = yes; on.signal.addEventListener('abort', () => no(new Error('stopped'))); }));
    return job;
  };
  return { q, add, log, jobs, state, set: (more) => { Object.assign(state, more); q.plan(); }, is: () => Object.fromEntries(Object.entries(jobs).map(([k, j]) => [k, j.task.info().work])) };
}
const sharpen = (id, order) => ({ rank: RANK.sharpen, id, order });

test('a frame goes before a first look, that before a finished video, and sharpening is last', async () => {
  const b = bench();
  b.add('sharper', sharpen('a', 2));
  b.add('final', { rank: RANK.final });
  assert.deepEqual(b.is(), { sharper: 'paused', final: 'rendering' });
  b.add('rough', { rank: RANK.rough, id: 'b' });
  assert.deepEqual(b.is(), { sharper: 'paused', final: 'paused', rough: 'rendering' });
  for (const name of ['rough', 'final']) { b.jobs[name].finish(); await nap(); }
  assert.equal(b.is().sharper, 'rendering');
  assert.equal(b.jobs.sharper.starts, 1, 'it was held, not started over');
});

test('nothing else runs beside a frame somebody is waiting for', async () => {
  const b = bench({ jobs: 3 });
  b.add('one', { rank: RANK.rough, id: 'a' });
  b.add('two', sharpen('b', 2));
  b.add('frame', { rank: RANK.frame, human: true });
  assert.deepEqual(b.is(), { one: 'paused', two: 'paused', frame: 'rendering' });
  b.jobs.frame.finish();
  await nap();
  assert.deepEqual([b.is().one, b.is().two], ['rendering', 'rendering']);
});

test('the roughest part gets better first, but the one on screen before all others', async () => {
  const b = bench();
  b.add('first', { rank: RANK.rough, id: 'a' });
  b.add('a3', sharpen('a', 3));
  b.add('b2', sharpen('b', 2));
  b.add('c4', sharpen('c', 4));
  b.jobs.first.finish();
  await nap();
  assert.equal(b.is().b2, 'rendering');
  b.set({ on: 'c' });
  assert.deepEqual([b.is().b2, b.is().c4], ['paused', 'rendering']);
  b.set({ on: 'a' });
  assert.deepEqual([b.is().a3, b.is().c4], ['rendering', 'paused']);
});

test('while the video plays, what is getting sharper finishes first', async () => {
  const b = bench({ on: 'a', playing: true });
  b.add('a2', sharpen('a', 2));
  b.add('b2', sharpen('b', 2));
  b.add('d2', sharpen('d', 2));
  b.set({ on: 'd' });
  assert.equal(b.is().a2, 'rendering');
  b.jobs.a2.finish();
  await nap();
  b.q.enough('a');
  assert.deepEqual([b.is().b2, b.is().d2], ['waiting', 'rendering']);
});

test('a part that just got sharper keeps its turn for its next pass', async () => {
  const b = bench({ on: 'b' });
  b.add('b2', sharpen('b', 2));
  b.add('a2', sharpen('a', 2));
  b.jobs.b2.finish();
  await nap();
  assert.equal(b.is().a2, 'waiting', 'nothing starts only to be held again');
  b.add('b3', sharpen('b', 3));
  assert.deepEqual([b.is().a2, b.is().b3], ['waiting', 'rendering']);
});

test('pause holds everything, and what is asked for after it still runs', () => {
  const b = bench({ jobs: 2 });
  b.add('final', { rank: RANK.final, human: true });
  b.add('sharper', sharpen('a', 2));
  b.set({ paused: Date.now() + 1 });
  assert.deepEqual(b.is(), { final: 'paused', sharper: 'paused' });
  b.state.paused = Date.now() - 1000;
  b.jobs.final.task.info();
  b.set({ paused: Date.now() });
  const until = Date.now() + 3; while (Date.now() < until);
  b.add('frame', { rank: RANK.frame, human: true });
  assert.deepEqual(b.is(), { final: 'paused', sharper: 'paused', frame: 'rendering' });
  b.set({ paused: null });
  b.jobs.frame.finish();
});

test('under a limit one thing renders at a time', () => {
  const b = bench({ jobs: 4, limit: 50 });
  b.add('one', { rank: RANK.rough, id: 'a' });
  b.add('two', { rank: RANK.rough, id: 'b' });
  assert.deepEqual(b.is(), { one: 'rendering', two: 'waiting' });
  b.set({ limit: 100 });
  assert.deepEqual(b.is(), { one: 'rendering', two: 'rendering' });
});

test('held renders do not pile up: the least urgent starts over later', async () => {
  const b = bench({ on: 'a' });
  for (const id of ['a', 'b', 'c', 'd']) { b.set({ on: id }); b.add(id, sharpen(id, 2)); }
  await nap();
  assert.equal(Object.values(b.is()).filter((w) => w === 'paused').length, 2);
  assert.equal(Object.values(b.is()).filter((w) => w === 'waiting').length, 1);
  const waits = Object.keys(b.is()).find((k) => b.is()[k] === 'waiting');
  for (const id of ['d', 'a', 'b', 'c']) if (id !== waits) { b.set({ on: id }); b.jobs[id].finish(); await nap(); b.q.enough(id); }
  assert.equal(b.jobs[waits].starts, 2);
});

test('what is cancelled leaves, whether it runs or waits', async () => {
  const b = bench(), one = new AbortController(), two = new AbortController();
  b.add('runs', { rank: RANK.rough, signal: one.signal });
  b.add('waits', { rank: RANK.rough, signal: two.signal });
  two.abort();
  await assert.rejects(b.jobs.waits.task.done, /Cancelled/);
  one.abort();
  await assert.rejects(b.jobs.runs.task.done, /stopped/);
  assert.equal(b.q.busy(), false);
});

test('what is left goes by the pace since the first progress, and counts down', async () => {
  const b = bench();
  const { on, task } = b.add('one', { rank: RANK.rough });
  on.heard(0.5); // kept from last time
  assert.equal(task.info().left, undefined);
  await nap(2100);
  on.heard(0.75);
  assert.ok(Math.abs(task.info().left - 2) <= 1, `says ${task.info().left}`);
  await nap(1200);
  assert.ok(task.info().left <= 1, `says ${task.info().left}`);
});

test('what a person clicks goes before all that runs by itself', async () => {
  const b = bench();
  b.add('still', { rank: RANK.frame }); // the frame on screen, getting better by itself
  b.add('timing', { rank: RANK.frame, order: 1e3, alone: true });
  b.add('rough', { rank: RANK.rough, id: 'a' });
  b.add('agents', { rank: RANK.final });
  b.add('final', { rank: RANK.final, human: true });
  assert.deepEqual(b.is(), { still: 'paused', timing: 'waiting', rough: 'waiting', agents: 'waiting', final: 'rendering' });
  b.add('frame', { rank: RANK.frame, human: true });
  assert.deepEqual([b.is().final, b.is().frame], ['paused', 'rendering'], 'and a frame goes even before a video they started');
  for (const name of ['frame', 'final', 'still', 'timing', 'rough']) { assert.equal(b.is()[name], 'rendering', name); b.jobs[name].finish(); await nap(); }
  assert.equal(b.is().agents, 'rendering');
});

test('of the frames a person asks for the latest goes first, with the computer to itself', async () => {
  const b = bench({ jobs: 3 });
  b.add('one', { rank: RANK.frame, human: true });
  await nap();
  b.add('two', { rank: RANK.frame, human: true });
  assert.deepEqual(b.is(), { one: 'paused', two: 'rendering' });
  await nap();
  b.jobs.one.task.ask();
  assert.deepEqual(b.is(), { one: 'rendering', two: 'paused' });
});

test('a part moved to the front starts at once', async () => {
  const b = bench();
  b.add('a2', sharpen('a', 2));
  b.add('b2', sharpen('b', 2));
  b.add('final', { rank: RANK.final, human: true, row: { key: 'final' } });
  b.jobs.final.finish();
  b.jobs.a2.finish();
  await nap();
  assert.equal(b.is().b2, 'waiting', 'it keeps the place free for the next pass of a');
  assert.equal(b.q.front(b.q.list()[0].key), true);
  assert.equal(b.is().b2, 'rendering', 'but not when it was asked for');
  b.add('rough', { rank: RANK.rough, id: 'c' });
  b.add('last', { rank: RANK.final, human: true });
  assert.deepEqual([b.is().b2, b.is().rough, b.is().last], ['rendering', 'waiting', 'waiting']);
  assert.equal(b.q.front('gone'), false);
});

test('what is asked for after a pause runs, also when it began before, and what nobody asked for waits', async () => {
  const b = bench({ jobs: 2 });
  b.add('flight', { rank: RANK.frame, human: true });
  b.add('part', sharpen('a', 2));
  await nap();
  b.set({ paused: Date.now() });
  assert.deepEqual([b.is().flight, b.q.wanted()], ['paused', false], 'paused, nobody waits for anything');
  await nap();
  b.add('timing', { rank: RANK.frame, alone: true });
  b.add('agents', { rank: RANK.final });
  assert.deepEqual([b.is().timing, b.is().agents], ['waiting', 'waiting']);
  b.jobs.flight.task.ask(); // the camera moved
  assert.deepEqual([b.is().flight, b.q.wanted()], ['rendering', true]);
  b.jobs.flight.finish();
  await nap();
  b.q.front(b.q.list().find((r) => r.id === 'a').key);
  assert.equal(b.is().part, 'rendering');
});

test('while a person waits, at most one held render fills the graphics card', async () => {
  const b = bench({ jobs: 3 });
  for (const id of ['a', 'b', 'c']) b.add(id, sharpen(id, 2));
  b.add('frame', { rank: RANK.frame, human: true });
  await nap();
  assert.deepEqual(Object.values(b.is()).sort(), ['paused', 'rendering', 'waiting', 'waiting']);
});

test('a frame that finds the graphics card full is drawn again without the held ones', async () => {
  const b = bench();
  b.add('a', sharpen('a', 2));
  let tries = 0;
  const frame = b.q.add({ rank: RANK.frame, human: true }, async () => { await nap(); if (!tries++) throw new Error('System is out of GPU memory'); return 'drawn'; });
  assert.equal(await frame.done, 'drawn');
  await nap();
  assert.deepEqual([tries, b.jobs.a.starts, b.is().a], [2, 2, 'rendering']);
  await assert.rejects(b.q.add({ rank: RANK.frame, human: true }, async () => { throw new Error('No such file'); }).done, /No such file/);
});

test('the list says what goes when, what waits for what, and no time it cannot know', async () => {
  const b = bench(), row = (what, key) => ({ what, key });
  b.add('one', { ...sharpen('a', 2), expect: () => 10e3, then: () => [{ order: 3, expect: 20e3 }], row: row('One') });
  b.add('two', { ...sharpen('b', 2), expect: () => 30e3, row: row('Two') });
  b.add('three', { ...sharpen('c', 4), row: row('Three') });
  b.add('four', { ...sharpen('d', 5), row: row('Four') });
  const list = () => b.q.list().map((r) => [r.what, r.work, r.after?.what, r.more, r.starts]);
  assert.deepEqual(list(), [['One', 'rendering', undefined, undefined, undefined], ['Two', 'waiting', 'One', 0, 10], ['Three', 'waiting', 'One', 1, 60], ['Four', 'waiting', 'One', 2, undefined]], 'the next pass of One comes before Three');
  for (const i of [1, 2]) b.add(`final ${i}`, { rank: RANK.final, human: true, order: i, row: row('Film', 'final') });
  assert.deepEqual(list().slice(0, 2), [['Film', 'rendering', undefined, undefined, undefined], ['One', 'paused', 'Film', 0, undefined]], 'one row for all of a video');
  assert.equal(b.q.stop('final'), true);
});

test('the frames of a grid go in their order, after a single picture and before everything else', async () => {
  const b = bench(), cell = (order) => ({ rank: RANK.frame, human: true, cell: true, order });
  b.add('sharper', sharpen('a', 2));
  b.add('mine', { rank: RANK.final, human: true });
  for (const n of [0, 1, 2]) b.add(`cell${n}`, cell(n));
  assert.deepEqual(b.is(), { sharper: 'paused', mine: 'paused', cell0: 'rendering', cell1: 'waiting', cell2: 'waiting' });
  b.add('single', { rank: RANK.frame, human: true });
  assert.deepEqual([b.is().cell0, b.is().single], ['paused', 'rendering']);
  b.jobs.cell2.task.ask({ key: 'other' }); // the human looks at this one alone now
  b.jobs.single.finish();
  await nap();
  assert.deepEqual([b.is().cell0, b.is().cell2, b.q.list()[0].key], ['paused', 'rendering', 'other']);
  for (const name of ['cell2', 'cell0', 'cell1']) { b.jobs[name].finish(); await nap(); }
  assert.deepEqual([b.jobs.cell0.starts, b.log.filter((n) => /cell/.test(n)), b.is().mine], [1, ['cell0', 'cell2', 'cell1'], 'rendering']);
});
