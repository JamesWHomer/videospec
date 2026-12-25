// A plain text editor with things between its lines. A textarea cannot show a change or a prompt under
// the line it is about, so this keeps the text itself and draws it: every line is a block, and whatever
// `dress` returns goes above or below it.

import { hunks } from './lines.js';

const LIST = /^(\s*)([-*+]|\d+[.)])(\s+)/;
const letters = new Intl.Segmenter();

/** How far one key press deletes, in the text before the caret or after it. Never past the end of the line, except to join two. */
function reach(type, before, after) {
  const back = type.endsWith('Backward'), rest = back ? before : after;
  if (!rest) return 1;
  if (/Line/.test(type)) return rest.length;
  if (/Word/.test(type)) return rest.match(back ? /([\p{L}\p{N}_'’]+|[^\p{L}\p{N}_\s]+|)\s*$/u : /^\s*([\p{L}\p{N}_'’]+|[^\p{L}\p{N}_\s]+|)/u)[0].length;
  const all = [...letters.segment(rest)]; // an emoji can be many characters
  return all.at(back ? -1 : 0).segment.length;
}

/** Turns a place in one text into the same place in the next: the same spot in the same line, wherever that line is now. */
function follow(was, next) {
  const moved = hunks(was, next), from = was.split('\n'), into = next.split('\n');
  return (offset) => {
    let i = 0, by = 0;
    while (i < from.length - 1 && offset > from[i].length) offset -= from[i++].length + 1;
    for (const h of moved) {
      if (h.end > i) { if (h.at <= i) i = Math.min(i, h.at + Math.max(0, h.lines.length - 1)); break; }
      by = h.to + h.lines.length - h.end;
    }
    const to = Math.max(0, Math.min(i + by, into.length - 1));
    return into.slice(0, to).reduce((n, l) => n + l.length + 1, 0) + Math.min(offset, into[to].length);
  };
}

/**
 * dress(lines, caret) returns { look(i) => class name, above: Map(i => [element]), below: Map(i => [element]) }.
 * typed(text) runs after every change made here. picked(i) runs when a line is clicked.
 */
export function makePad(root, { dress, typed, picked, save }) {
  let text = '', lines = [''], blocks = [];
  let sel = [0, 0], line = -1, composing = false;
  let past = [], ahead = [], last = { kind: '', at: 0 };
  let held = false, waiting = false; // nothing may move between pressing the mouse and letting go

  // ---------------------------------------------------------------- where things are

  const isLine = (n) => n?.nodeType === 1 && n.parentNode === root && n.classList.contains('ln');
  const startOf = (i) => { let n = 0; for (let k = 0; k < i; k++) n += lines[k].length + 1; return n; };
  const lineAt = (offset) => { let i = 0; while (i < lines.length - 1 && offset > lines[i].length) offset -= lines[i++].length + 1; return [i, offset]; };
  /** A place in the page as a place in the text. Between lines, or in something that is not text, it is the start of the next line. */
  function offsetOf(node, at) {
    let block = node;
    if (node === root) block = root.childNodes[at] ?? null;
    else while (block && block.parentNode !== root) block = block.parentNode;
    if (node !== root && isLine(block)) {
      const range = document.createRange();
      range.setStart(block, 0);
      range.setEnd(node, at);
      const i = blocks.indexOf(block);
      return startOf(i) + Math.min(range.toString().length, lines[i].length);
    }
    while (block && !isLine(block)) block = block.nextSibling;
    return block ? startOf(blocks.indexOf(block)) : text.length;
  }
  function placeOf(offset) {
    const [i, at] = lineAt(offset);
    const walker = document.createTreeWalker(blocks[i], NodeFilter.SHOW_TEXT);
    let left = at;
    for (let t; (t = walker.nextNode()); left -= t.length) if (left <= t.length) return [t, left];
    return [blocks[i], 0];
  }
  const active = () => document.activeElement === root;
  function look() {
    const s = getSelection();
    if (!active() || !s.anchorNode || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return;
    sel = [offsetOf(s.anchorNode, s.anchorOffset), offsetOf(s.focusNode, s.focusOffset)];
  }
  const span = () => [Math.min(...sel), Math.max(...sel)];

  // ---------------------------------------------------------------- drawing

  function fill(block, words) {
    if (block.words === words) return;
    block.words = words;
    const list = words.match(LIST);
    if (!words) block.replaceChildren(document.createElement('br'));
    else if (list) { const m = document.createElement('span'); m.textContent = list[0]; block.replaceChildren(m, words.slice(list[0].length)); }
    else block.replaceChildren(words);
  }
  function draw() {
    if (composing) return;
    // Lines that did not change keep their block, so nothing else on the page moves.
    let a = 0, z = 0;
    while (a < lines.length && a < blocks.length && blocks[a].words === lines[a]) a++;
    while (z < lines.length - a && z < blocks.length - a && blocks.at(-1 - z).words === lines.at(-1 - z)) z++;
    const spare = blocks.slice(a, blocks.length - z);
    blocks = lines.map((words, i) => (i < a ? blocks[i] : i >= lines.length - z ? blocks[blocks.length - lines.length + i] : spare.shift() ?? document.createElement('div')));
    const { look: style, above, below } = dress(lines, active() ? lineAt(sel[1])[0] : -1);
    const want = [];
    lines.forEach((words, i) => {
      const block = blocks[i], name = `ln ${style(i)}`.trim();
      fill(block, words);
      if (block.className !== name) block.className = name;
      want.push(...(above.get(i) ?? []), block, ...(below.get(i) ?? []));
    });
    const keep = new Set(want);
    for (const n of [...root.childNodes]) if (!keep.has(n)) n.remove();
    want.forEach((n, i) => { if (root.childNodes[i] !== n) root.insertBefore(n, root.childNodes[i] ?? null); });
    if (active()) {
      const s = getSelection(), [a1, a2] = placeOf(sel[0]), [f1, f2] = placeOf(sel[1]);
      if (s.anchorNode !== a1 || s.anchorOffset !== a2 || s.focusNode !== f1 || s.focusOffset !== f2) s.setBaseAndExtent(a1, a2, f1, f2);
    }
  }

  function redraw() {
    if (held) { waiting = true; return; }
    if (!composing) look();
    draw();
  }
  document.addEventListener('pointerdown', () => { held = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { held = false; if (waiting) setTimeout(() => { if (waiting) redraw(); waiting = false; }); }, true);

  // ---------------------------------------------------------------- changing it

  function put(next, at) {
    text = next;
    lines = text.split('\n');
    sel = at;
    line = lineAt(sel[1])[0];
    draw();
  }
  function edit(from, to, words, kind = '') {
    const now = Date.now();
    if (!kind || kind !== last.kind || now - last.at > 800) { past.push({ text, sel }); if (past.length > 200) past.shift(); }
    last = { kind, at: now };
    ahead = [];
    const at = from + words.length;
    put(text.slice(0, from) + words + text.slice(to), [at, at]);
    blocks[line].scrollIntoView({ block: 'nearest' });
    typed(text);
  }
  function step(from, to) {
    const was = from.pop();
    if (!was) return;
    to.push({ text, sel });
    last = { kind: '', at: 0 };
    put(was.text, was.sel);
    blocks[line].scrollIntoView({ block: 'nearest' });
    typed(text);
  }
  function newLine([from, to]) {
    const start = text.lastIndexOf('\n', from - 1) + 1, list = text.slice(start, from).match(LIST);
    if (!list || from !== to) return edit(from, to, '\n');
    if (text.slice(start).split('\n')[0] === list[0]) return edit(start, from, ''); // an empty bullet ends the list
    edit(from, to, `\n${list[1]}${/\d/.test(list[2]) ? list[2].replace(/\d+/, (n) => Number(n) + 1) : list[2]}${list[3]}`);
  }
  /** Tab moves bullets in and out. Anywhere else it leaves, as in any other field. */
  function shift([from, to], out) {
    const [a] = lineAt(from), [b] = lineAt(to);
    if (!LIST.test(lines[a])) return false;
    const start = startOf(a), moved = lines.slice(a, b + 1).map((l) => (out ? l.replace(/^ {1,2}/, '') : LIST.test(l) ? `  ${l}` : l)), before = lines.slice(a, b + 1);
    const total = moved.join('\n').length - before.join('\n').length;
    if (!total) return true;
    edit(start, start + before.join('\n').length, moved.join('\n'));
    sel = from === to ? [from + total, from + total] : [start, to + total];
    draw();
    return true;
  }

  root.addEventListener('beforeinput', (e) => {
    if (e.target !== root || e.inputType === 'insertCompositionText') return; // a prompt between the lines, or letters still being put together
    e.preventDefault();
    look();
    const [from, to] = span(), type = e.inputType;
    if (type === 'historyUndo') return step(past, ahead);
    if (type === 'historyRedo') return step(ahead, past);
    if (type.startsWith('delete')) {
      if (from !== to) return edit(from, to, '');
      const [i, col] = lineAt(from), n = reach(type, lines[i].slice(0, col), lines[i].slice(col));
      const [a, b] = type.endsWith('Backward') ? [from - n, from] : [from, from + n];
      if (a >= 0 && b <= text.length) edit(a, b, '', 'delete');
      return;
    }
    if (type === 'insertParagraph' || type === 'insertLineBreak') return newLine([from, to]);
    const words = e.data ?? e.dataTransfer?.getData('text/plain');
    if (words) edit(from, to, words.replace(/\r\n?/g, '\n'), type === 'insertText' && words !== ' ' ? 'type' : '');
  });
  root.addEventListener('compositionstart', (e) => { if (e.target === root) { look(); past.push({ text, sel }); composing = true; } });
  root.addEventListener('compositionend', (e) => {
    if (e.target !== root) return;
    blocks = [...root.children].filter((n) => n.classList.contains('ln'));
    lines = blocks.map((n) => n.textContent);
    text = lines.join('\n');
    look();
    composing = false;
    for (const b of blocks) b.words = null; // the browser wrote in them
    put(text, sel);
    typed(text);
  });
  for (const type of ['copy', 'cut']) root.addEventListener(type, (e) => {
    if (!active()) return;
    look();
    const [from, to] = span();
    e.preventDefault();
    if (from === to) return;
    e.clipboardData.setData('text/plain', text.slice(from, to));
    if (type === 'cut') edit(from, to, '');
  });
  root.addEventListener('paste', (e) => {
    if (!active()) return;
    e.preventDefault();
    look();
    edit(...span(), e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'));
  });
  for (const type of ['dragstart', 'drop']) root.addEventListener(type, (e) => { if (!e.target.closest?.('textarea')) e.preventDefault(); });
  root.addEventListener('keydown', (e) => {
    if (e.target !== root || e.isComposing) return;
    const key = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    look();
    if (ctrl && key === 'z') step(...(e.shiftKey ? [ahead, past] : [past, ahead]));
    else if (ctrl && key === 'y') step(ahead, past);
    else if (ctrl && key === 's') save(false);
    else if (ctrl && key === 'enter') save(true);
    else if (key === 'escape') root.blur();
    else if (key === 'tab' && !ctrl && shift(span(), e.shiftKey)) { /* moved */ }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.addEventListener('selectionchange', () => {
    if (composing || !active()) return;
    look();
    const now = lineAt(sel[1])[0];
    if (now !== line) { line = now; if (sel[0] === sel[1]) redraw(); }
  });
  root.addEventListener('blur', () => { line = -1; redraw(); });
  root.addEventListener('click', (e) => {
    const block = e.target.closest?.('.ln');
    if (!block || !getSelection().isCollapsed) return;
    look();
    picked(blocks.indexOf(block));
  });

  return {
    get text() { return text; },
    get lines() { return lines; },
    draw: redraw,
    block: (i) => blocks[i],
    indexOf: (block) => blocks.indexOf(block),
    /** Someone else changed the text: put it in without losing the place, and let undo keep their change. */
    set(next, rebase) {
      if (!composing) look();
      if (next === text) return redraw();
      const was = text;
      for (const list of [past, ahead]) for (const h of list) { const old = h.text; h.text = rebase(was, old, next); h.sel = h.sel.map(follow(old, h.text)); }
      put(next, sel.map(follow(was, next)));
    },
  };
}
