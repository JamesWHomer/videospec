// Whether the film goes on after the last frame shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toCome } from '../.claude/skills/videospec/ui/end.js';

const part = (id, more = {}) => ({ id, ...more }), next = (parts, ...shown) => toCome([part('video'), ...parts], shown.map((id) => ({ id })))?.id;

test('only a part after the last one shown is still to come', () => {
  const all = [part('a'), part('b'), part('c')];
  assert.equal(next(all, 'a', 'b', 'c'), undefined);
  assert.equal(next(all, 'a', 'b'), 'c');
  assert.equal(next(all, 'a', 'c'), undefined, 'one in the middle is not after the end');
  assert.equal(next([part('a', { job: 'rendering' }), part('b', { note: 'warmer' }), part('c', { job: 'rendering', stale: true })], 'a', 'b', 'c'), undefined, 'made again is not missing');
  assert.equal(next(all), undefined, 'nothing is shown yet');
  assert.equal(next(all, 'gone'), undefined, 'the last one left the spec; the new video is on its way');
});

test('what is not filmed does not count', () => {
  const after = (more) => next([part('a'), part('b', more)], 'a');
  assert.deepEqual([after({}), after({ direction: true }), after({ unsorted: true }), after({ inside: true })], ['b', undefined, undefined, undefined]);
});
