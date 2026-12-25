import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, adopt, walk, wording } from '../.claude/skills/videospec/spec.mjs';
import { diff, merge, wordDiff } from '../.claude/skills/videospec/ui/lines.js';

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

test('two people changing one text both keep their changes', () => {
  const base = 'a\nb\nc\nd\ne';
  assert.equal(merge(base, 'a\nB\nc\nd\ne', 'a\nb\nc\nd\ne\nf'), 'a\nB\nc\nd\ne\nf');
  assert.equal(merge(base, 'b\nc\nd\ne', 'a\nb\nc\nnew\nd\ne'), 'b\nc\nnew\nd\ne');
  assert.equal(merge(base, 'a\nmine\nb\nc\nd\ne', 'a\ntheirs\nb\nc\nd\ne'), 'a\ntheirs\nmine\nb\nc\nd\ne'); // same spot, nothing lost
  assert.equal(merge(base, 'a\nboth\nb\nc\nd\ne', 'a\nboth\nb\nc\nd\ne!'), 'a\nboth\nb\nc\nd\ne!'); // the same line is not said twice
  assert.equal(merge(base, 'a\nmine\nc\nd\ne', 'a\ntheirs\nc\nd\nE'), 'a\nmine\nc\nd\nE'); // the same line: mine stands, the rest is kept
  assert.equal(merge(base, base, 'x'), 'x');
  assert.equal(merge(base, '', base), '');
});

test('merging never loses a change made to a line only one of them touched', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 16807) % 2147483647) % n;
  for (let round = 0; round < 400; round++) {
    const base = Array.from({ length: 12 }, (_, i) => `line ${i}`), mine = [...base], theirs = [...base], want = [...base];
    for (let i = 0; i < 12; i += 1 + random(3)) {
      const [who, text] = random(2) ? [mine, `mine ${i}`] : [theirs, `theirs ${i}`], gone = random(4) === 0;
      who[i] = want[i] = gone ? null : text;
      i++; // an untouched line between two changes keeps them apart
    }
    const text = (lines) => lines.filter((l) => l !== null).join('\n');
    assert.equal(merge(text(base), text(mine), text(theirs)), text(want), `round ${round}`);
  }
});

test('an id nobody has used yet follows the words, and a cut line gets its own back', () => {
  const doc = (s) => parse(s, 'film');
  let tree = adopt(doc('- a'), null);
  tree = adopt(doc('- a\n- t'), tree);
  tree = adopt(doc('- a\n- the storm'), tree, { loose: (id) => id === 't' });
  assert.deepEqual(ids(tree), { film: 'video', a: 'a', 'the storm': 'the-storm' });
  tree = adopt(doc('- a'), tree);
  tree = adopt(doc('- the storm\n- a'), tree, { gone: { 'the storm': 'the-storm-2' } });
  assert.equal(ids(tree)['the storm'], 'the-storm-2');
});

test('the words that changed inside a line', () => {
  const cut = (a, b) => { const [x, y] = wordDiff(a, b); return [x.map((r) => a.slice(...r)), y.map((r) => b.slice(...r))]; };
  assert.deepEqual(cut('A tiny lighthouse at the edge', 'A small lighthouse at the very edge'), [['tiny'], ['small', ' very']]);
  assert.deepEqual(cut('- it flickers, then catches', '- it flickers, nearly fails, then catches'), [[], ['nearly fails, ']]);
  assert.deepEqual(cut('- one two', '- a different thing altogether'), [[], []]);
});
