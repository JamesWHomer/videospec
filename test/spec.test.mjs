import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, adopt, walk, wording, diff } from '../.claude/skills/videospec/spec.mjs';

const outline = (tree) => {
  const out = [];
  walk(tree, (n, parents) => out.push('  '.repeat(parents.length) + n.text));
  return out.join('\n');
};
const ids = (tree) => {
  const out = {};
  walk(tree, (n) => { out[n.text] = n.id; });
  return out;
};
const build = (md, prev) => adopt(parse(md), prev);

test('headings then nested lists, any depth', () => {
  const t = parse('# Film\nMoody.\n\n## One\n### A\n- wide shot\n  - gulls\n    - one lands\n- close up\n## Two\n');
  assert.equal(outline(t), 'Film\n  One\n    A\n      wide shot\n        gulls\n          one lands\n      close up\n  Two');
  assert.equal(t.body, 'Moody.');
});

test('a list on its own, numbered, tabs, skipped heading levels', () => {
  assert.equal(outline(parse('1. first\n\t- inner\n2. second')), 'Video\n  first\n    inner\n  second');
  assert.equal(outline(parse('# F\n### deep\n## shallow')), 'F\n  deep\n  shallow');
});

test('a single line is a valid spec', () => {
  assert.equal(outline(parse('# A cat falls asleep')), 'A cat falls asleep');
  const t = parse('A cat falls asleep.');
  assert.equal(outline(t), 'Video');
  assert.equal(t.body, 'A cat falls asleep.');
});

test('text after a list belongs to the heading; wrapped bullets stay whole', () => {
  const t = parse('# F\n- a long\n  bullet\n\nAfterwards.\n');
  assert.equal(t.children[0].text, 'a long bullet');
  assert.equal(t.body, 'Afterwards.');
});

test('comments, code and rules do not become parts', () => {
  const t = parse('# F\n<!-- - secret\n## nope -->\n---\n```\n# not a heading\n```\n- real');
  assert.equal(outline(t), 'F\n  real');
});

test('bullets beside sub-headings are direction, not parts', () => {
  const t = parse('# F\n- style: clay\n## One\n- shot');
  assert.equal(t.children[0].direction, true);
  assert.equal(t.children[1].children[0].direction, undefined);
});

test('ids survive rewording, inserting, reordering and moving', () => {
  const a = build('# F\n## Harbour\n- the boat drifts in slowly\n- gulls\n## Storm\n- lightning');
  const was = ids(a);
  const b = ids(build('# F\n## New opening\n## Storm\n- lightning\n## Harbour\n- the boat drifts in quickly\n- gulls', a));
  assert.equal(b.Harbour, was.Harbour);
  assert.equal(b.Storm, was.Storm);
  assert.equal(b['the boat drifts in quickly'], was['the boat drifts in slowly']);
  const c = ids(build('# F\n## Harbour\n- the boat drifts in slowly\n## Storm\n- gulls\n- lightning', a));
  assert.equal(c.gulls, was.gulls);
});

test('a part rewritten in place keeps its id; an unrelated new part does not take one', () => {
  const a = build('# F\n- alpha\n- beta\n- gamma');
  const was = ids(a);
  assert.equal(ids(build('# F\n- alpha\n- something else\n- gamma', a))['something else'], was.beta);
  assert.notEqual(ids(build('# F\n- beta\n- gamma\n- brand new', a))['brand new'], was.alpha);
});

test('ids are unique', () => {
  const t = build('# F\n- same\n- same\n- all\n- video');
  const seen = [];
  walk(t, (n) => seen.push(n.id));
  assert.equal(new Set(seen).size, seen.length);
});

test('wording changes when anything inside changes', () => {
  assert.notEqual(wording(parse('# F\n- a\n  - b')), wording(parse('# F\n- a\n  - c')));
});

test('diff lists only changed lines', () => {
  const d = diff('a\nb\nc\nd', 'a\nB\nc\nd\ne');
  assert.deepEqual(d.map((x) => x.sign + x.text), ['-b', '+B', '+e']);
});
