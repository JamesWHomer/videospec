// The spec is any markdown file. This turns it into a tree and keeps each part's id
// stable while the human edits, so nothing has to be written into the spec itself.

const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s*(```|~~~)/;

const plain = (s) =>
  s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`)/g, '').replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, '$1$2').trim();

const make = (kind, text, line) => ({ id: null, kind, text: plain(text), body: '', line, children: [] });

export function parse(markdown, fallbackTitle = 'Video') {
  // Comments are the human's private notes: hidden from the tree, line numbers kept.
  const lines = markdown.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, '')).split(/\r?\n/);
  const root = make('heading', fallbackTitle, 1);
  let stack = [{ node: root, heading: 0 }];
  let fenced = false;
  let blank = true;
  const top = () => stack[stack.length - 1];
  const addBody = (node, line) => { node.body = node.body ? `${node.body}\n${line}` : line; };

  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) { addBody(root, lines.slice(1, end).join('\n')); i = end + 1; }
  }

  for (; i < lines.length; i++) {
    const line = lines[i].replace(/\t/g, '    ');
    if (FENCE.test(line)) { fenced = !fenced; continue; }
    if (fenced) { addBody(top().node, line); continue; }
    if (!line.trim()) { blank = true; continue; }
    if (RULE.test(line)) continue;

    const h = line.match(HEADING);
    const li = !h && line.match(ITEM);
    if (h) {
      const level = h[1].length;
      while (top().heading === undefined || top().heading >= level) stack.pop();
      const node = make('heading', h[2], i + 1);
      top().node.children.push(node);
      stack.push({ node, heading: level });
    } else if (li) {
      const indent = li[1].length;
      while (top().indent !== undefined && indent < top().indent + 2) stack.pop();
      const node = make('item', li[2], i + 1);
      top().node.children.push(node);
      stack.push({ node, indent });
    } else {
      const indented = /^ {2,}/.test(line);
      if (top().indent !== undefined && !blank) top().node.text += ` ${plain(line)}`;
      else {
        if (!indented) while (top().indent !== undefined) stack.pop();
        addBody(top().node, line.trim());
      }
    }
    blank = false;
  }

  // One title at the top is the video itself. Otherwise the file is.
  let tree = root;
  if (root.children.length === 1 && root.children[0].kind === 'heading') {
    tree = root.children[0];
    tree.body = [root.body, tree.body].filter(Boolean).join('\n');
  }
  // Bullets sitting beside sub-headings describe the parent; they are not parts of their own.
  walk(tree, (n) => {
    if (n.children.some((c) => c.kind === 'heading'))
      for (const c of n.children) if (c.kind === 'item') walk(c, (d) => { d.detail = true; });
  });
  return tree;
}

export function walk(node, fn, parents = []) {
  fn(node, parents);
  for (const child of node.children) walk(child, fn, [...parents, node]);
}

/** Everything the spec says about a part and what is inside it. Used to tell if a clip is out of date. */
export const wording = (node) => [node.text, node.body, ...node.children.map(wording)].filter(Boolean).join('\n');

const slug = (text) =>
  text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().split(/[\s-]+/).filter(Boolean).slice(0, 4).join('-').slice(0, 40) || 'part';

const words = (s) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
function likeness(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  return (2 * [...x].filter((w) => y.has(w)).length) / (x.size + y.size);
}

/** Give the new tree the ids of the old one: same wording, then similar wording, then same place. */
export function adopt(next, prev) {
  const was = new Map();
  const taken = new Set();
  const pair = (n, p) => { was.set(n, p); taken.add(p); };

  const matchChildren = (a, b) => {
    const open = () => a.children.filter((n) => !was.has(n));
    const free = () => b.children.filter((p) => !taken.has(p));
    for (const n of open()) { const p = free().find((x) => x.text === n.text); if (p) pair(n, p); }
    for (const n of open()) {
      const [best] = free().map((p) => [likeness(n.text, p.text), p]).sort((x, y) => y[0] - x[0]);
      if (best?.[0] >= 0.5) pair(n, best[1]);
    }
    for (const n of open()) {
      const i = a.children.indexOf(n);
      const p = free().find((x) => {
        const j = b.children.indexOf(x);
        const beside = (d) => (a.children[i + d] ? was.get(a.children[i + d]) === b.children[j + d] && !!b.children[j + d] : !b.children[j + d]);
        return beside(-1) && beside(1);
      });
      if (p) pair(n, p);
    }
    for (const n of a.children) if (was.has(n)) matchChildren(n, was.get(n));
  };

  if (prev) {
    pair(next, prev);
    matchChildren(next, prev);
    // Parts moved somewhere else in the tree.
    const left = [];
    walk(prev, (p) => { if (!taken.has(p)) left.push(p); });
    walk(next, (n) => {
      if (was.has(n)) return;
      const p = left.find((x) => !taken.has(x) && x.text === n.text);
      if (p) { pair(n, p); matchChildren(n, p); }
    });
  }

  const ids = new Set(['all', 'video']);
  walk(next, (n) => { if (was.has(n)) { n.id = was.get(n).id; ids.add(n.id); } });
  next.id = 'video';
  walk(next, (n) => {
    if (n.id) return;
    const base = slug(n.text);
    let id = base;
    for (let k = 2; ids.has(id); k++) id = `${base}-${k}`;
    ids.add((n.id = id));
  });
  return next;
}

/** Changed lines only: [{ sign: '-' | '+', line, text }]. */
export function diff(before, after) {
  const a = before.split(/\r?\n/), b = after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = a[start + i] === b[start + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) { i++; j++; }
    else if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) { out.push({ sign: '-', line: start + i + 1, text: a[start + i] }); i++; }
    else { out.push({ sign: '+', line: start + j + 1, text: b[start + j] }); j++; }
  }
  return out.filter((d) => d.text.trim());
}

export const showDiff = (changes) => changes.map((d) => `${d.sign} ${d.text}`).join('\n');
