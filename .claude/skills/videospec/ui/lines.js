// Changes to text, line by line. The server and the page both use this.
const split = (s) => s.split(/\r?\n/);

/** How a turns into b: [sign, i, j], '=' for a line both have, '-' for one that went, '+' for one that came. What both begin and end with is left out. */
function steps(a, b) {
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
    if (i < n && j < m && a[start + i] === b[start + j]) out.push(['=', start + i++, start + j++]);
    else if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) out.push(['-', start + i++, start + j]);
    else out.push(['+', start + i, start + j++]);
  }
  return out;
}

/** Changed lines only: [{ sign: '-' | '+', line, text }]. */
export function diff(before, after) {
  const a = split(before), b = split(after);
  return steps(a, b).filter(([sign]) => sign !== '=').map(([sign, i, j]) => (sign === '-' ? { sign, line: i + 1, text: a[i] } : { sign, line: j + 1, text: b[j] })).filter((d) => d.text.trim());
}

/** Runs of change: `at` to `end` in a, which became `lines`, `to` being where they start in b. */
export function hunks(before, after) {
  const a = split(before), b = split(after), out = [];
  let open = null;
  for (const [sign, i, j] of steps(a, b)) {
    if (sign === '=') { open = null; continue; }
    if (!open) out.push((open = { at: i, end: i, to: j, lines: [] }));
    if (sign === '-') open.end = i + 1; else open.lines.push(b[j]);
  }
  return out;
}

/** The words that differ between two lines: [[from, to] in a], [[from, to] in b]. Nothing if they have little in common. */
export function wordDiff(a, b) {
  const words = (s) => s.match(/[\p{L}\p{N}_'’]+|\s+|./gu) ?? [], x = words(a), y = words(b), out = [[], []];
  const mark = (list, all, n) => {
    const from = all.slice(0, n).join('').length, to = from + all[n].length;
    if (list.at(-1)?.[1] === from) list.at(-1)[1] = to; else list.push([from, to]);
  };
  for (const [sign, i, j] of steps(x, y)) if (sign === '-') mark(out[0], x, i); else if (sign === '+') mark(out[1], y, j);
  const same = a.length - out[0].reduce((n, [from, to]) => n + to - from, 0);
  return same * 3 > Math.max(a.length, b.length) ? out : [[], []];
}

/** Both sets of changes to one text. Where they changed the same lines, `mine` stands. */
export function merge(base, mine, theirs) {
  if (mine === theirs || base === theirs) return mine;
  if (base === mine) return theirs;
  const a = split(base), M = hunks(base, mine), T = hunks(base, theirs), out = [];
  const same = (x, y) => x.at === y.at && x.end === y.end && x.lines.join('\n') === y.lines.join('\n');
  let done = 0;
  while (M.length || T.length) {
    if (M.length && T.length && same(M[0], T[0])) T.shift();
    // At one spot, lines that only come in go before lines that are changed.
    const first = !M.length || (T.length && (T[0].at < M[0].at || (T[0].at === M[0].at && T[0].end === T[0].at))) ? T : M;
    const ours = [], others = [], { at } = first[0];
    let end = at;
    const add = (list) => { const h = list.shift(); (list === M ? ours : others).push(h); end = Math.max(end, h.end); };
    add(first);
    for (let more = true; more;) {
      more = false;
      for (const list of [M, T]) if (list.length && list[0].at < end && (list[0].at > at || list[0].end > at)) { add(list); more = true; }
    }
    out.push(...a.slice(done, at));
    done = at;
    for (const h of ours.length ? ours : others) { out.push(...a.slice(done, h.at), ...h.lines); done = h.end; }
    out.push(...a.slice(done, end));
    done = end;
  }
  return [...out, ...a.slice(done)].join('\n');
}

export const showDiff = (changes) => changes.map((d) => `${d.sign} ${d.text}`).join('\n');
