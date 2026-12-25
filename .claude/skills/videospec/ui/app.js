import { hunks, merge, wordDiff } from '/lines.js';
import { makePad } from '/pad.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };
const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };
const SPEAKER = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6v4h2.5l3.5 3V3L5 6zM11 5.5q2 2.5 0 5"/></svg>';
const PENCIL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 13.5l.8-3L10.5 3.3a1.5 1.5 0 012.2 2.2L5.5 12.7z"/></svg>';

const CROSS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6"/></svg>';
const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';
const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4.5L10 8l-4 3.5"/></svg>';
/** Small choices about this page, kept in this browser. */
const remembered = (key, otherwise) => { try { return JSON.parse(localStorage.getItem(key)) ?? otherwise; } catch { return otherwise; } };
const remember = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window */ } };

let V = null; // what the server last said
let T = { version: 0, segs: [], total: 0 }; // the timeline of the video on screen
let frame = 0;

async function post(path, body = {}, method = 'POST') {
  try {
    const res = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  } catch (e) {
    toast(e instanceof TypeError ? 'The videospec server is not running.' : e.message);
    return null;
  }
}
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}

const partOf = (id) => V.parts.find((p) => p.id === id);
const segAt = (f) => T.segs.find((s) => f >= s.start && f < s.start + s.frames);
const trail = (id) => { const out = []; for (let p = partOf(id); p; p = partOf(p.parent)) out.unshift(p); return out; };
/** The most specific part on screen at a frame. */
const partAt = (f) => V.parts.reduce((best, p) => (p.start !== undefined && f >= p.start && f < p.end && (!best || p.depth >= best.depth) ? p : best), null);
const clock = (f) => { const s = f / V.fps; return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`; };

// ------------------------------------------------------------------ player
// Two video elements: a new version loads behind the current one and takes over at the same
// moment of the same part, so parts arriving never interrupt watching.

const [a, b] = document.querySelectorAll('#screen video');
let video = a, spare = b;
let wantPlay = false; // stays true at the end of what is rendered, so it carries on when more arrives
let speed = 1, muted = false;
let seekTo = null, loading = 0;

const mid = (f) => (f + 0.5) / V.fps;
const clamp = (f) => Math.max(0, Math.min(T.total - 1, Math.round(f)));

function goto(f, { keepPlaying = false } = {}) {
  if (!T.total) return;
  if (!keepPlaying) pause();
  setFrame(clamp(f));
  seekTo = frame;
  if (!video.seeking) { video.currentTime = mid(seekTo); seekTo = null; }
}
function play() {
  if (!T.total) return;
  wantPlay = true;
  clearBox();
  following = true;
  const from = aim.level === 'range' ? (frame < aim.from || frame >= aim.to ? aim.from : null) : frame >= T.total - 1 ? 0 : null;
  if (from !== null) { setFrame(from); video.currentTime = from ? mid(from) : 0; }
  video.playbackRate = speed;
  video.play().catch(() => {});
  drawPlayer();
}
function pause() {
  wantPlay = false;
  if (!video.paused) { video.pause(); video.currentTime = mid(frame); }
  drawPlayer();
}
for (const v of [a, b]) {
  v.addEventListener('seeked', () => { if (v === video && seekTo !== null) { v.currentTime = mid(seekTo); seekTo = null; } });
  v.addEventListener('ended', () => { if (v === video) { setFrame(T.total - 1); settle(); drawPlayer(); } });
  const tick = (_, meta) => {
    if (v === video && !v.paused && !v.seeking) setFrame(clamp(meta.mediaTime * V.fps));
    v.requestVideoFrameCallback(tick);
  };
  v.requestVideoFrameCallback(tick);
}
/** Stop waiting at the end once nothing more is on its way. */
const settle = () => { if (wantPlay && T.total && frame >= T.total - 1 && T.version === V.timeline.version && !moreComing()) wantPlay = false; };
const moreComing = () => V.parts.some((p) => !p.direction && (p.job || p.note));

function load(next) {
  const mine = ++loading;
  if (!next.total) { T = next; setFrame(0); drawTimeline(); return; }
  spare.src = `/preview/${next.version}.mp4`;
  spare.muted = muted;
  spare.onloadeddata = () => {
    if (mine !== loading) return;
    // The same moment, wherever that part is now.
    const seg = segAt(frame);
    const now = seg && next.segs.find((s) => s.id === seg.id);
    const waiting = wantPlay && frame >= T.total - 1 && next.total > T.total;
    let f = now ? now.start + Math.min(frame - seg.start, now.frames - 1) : Math.min(frame, next.total - 1);
    if (waiting) f = Math.min(f + 1, next.total - 1);
    spare.onseeked = () => {
      if (mine !== loading) return;
      spare.onseeked = null;
      T = next;
      const old = video;
      [video, spare] = [spare, video];
      video.classList.add('on');
      old.classList.remove('on');
      old.pause();
      seekTo = null;
      frame = f;
      drawTimeline();
      if (wantPlay && f < T.total - 1) { video.playbackRate = speed; video.play().catch(() => {}); } // playing from the last frame would start over
      settle();
      drawPlayer();
    };
    spare.currentTime = mid(f);
  };
}

function setFrame(f) {
  if (frame !== f) {
    if (!wantPlay) clearBox();
    if (aim.level !== 'range' && !writing()) aim = { level: 'frame' };
  }
  frame = f;
  if (wantPlay && aim.level === 'range' && f >= aim.to) pause(); // playing a timespan stops at its end
  drawPosition();
}

// ------------------------------------------------------------------ drawing the player

function drawPlayer() {
  drawTarget();
  document.body.classList.toggle('playing-now', wantPlay);
  document.body.classList.toggle('paused', !wantPlay);
  $('play').setAttribute('aria-label', wantPlay ? 'Pause' : 'Play');
  const empty = $('empty');
  const atEnd = wantPlay && T.total && frame >= T.total - 1;
  empty.hidden = !!T.total && !atEnd;
  empty.classList.toggle('over', !!T.total);
  set(empty, 'textContent', atEnd ? 'The next part is still being made. This carries on when it is ready.'
    : V?.agent === 'away' ? 'Nothing rendered yet. Run /videospec in your agent to start building.' : 'Nothing rendered yet. Parts show up here as the agent finishes them.');
}

let shownPart, shownFrame;
function drawPosition() {
  if (!V) return;
  if (shownFrame !== frame) {
    shownFrame = frame;
    if (document.activeElement !== $('frame')) $('frame').value = frame;
    $('strip').setAttribute('aria-valuenow', frame);
    $('strip').setAttribute('aria-valuetext', T.total ? `Frame ${frame}, ${clock(frame)}` : '');
    drawTarget();
  }
  drawHead();
  const here = T.total ? partAt(frame) : null;
  if (shownPart !== here?.id) {
    shownPart = here?.id;
    paintCells();
    pad.draw();
    if (wantPlay && open && document.activeElement !== $('pad')) reveal(shownPart);
  }
}

// ------------------------------------------------------------------ the timeline
// The film, and under it the spec: every level is a row and every line sits under its own frames.
// Parts are to scale, except that a part not made yet is a gap of the usual length and a folded one is a block.

const ROW = 25, FOLDED = 130, READABLE = 90, FILM = 48;
let zoom = null; // times the width at which everything fits; null keeps parts wide enough to read
let folded = new Set(remembered('folded', []));
let L = { slots: [], total: 0, z: 1, max: 1 };
const kids = (p) => V.parts.filter((c) => c.parent === p.id && !c.direction);
const underFold = (p) => trail(p.id).slice(0, -1).some((q) => folded.has(q.id));

function layout() {
  const { segs, total } = V.timeline, usual = segs.length ? total / segs.length : 96, slots = [];
  const visit = (p) => {
    const seg = segs.find((s) => s.id === p.id), inside = kids(p);
    const split = inside.length && !seg && (!p.parent || inside.some((c) => c.kind === 'heading' || c.start !== undefined || c.job || c.error || kids(c).length));
    if (p.parent && inside.length && folded.has(p.id)) {
      const own = seg ? [seg] : segs.filter((s) => trail(s.id).some((q) => q.id === p.id));
      slots.push({ id: p.id, fold: true, start: own[0]?.start, frames: own.reduce((n, s) => n + s.frames, 0), size: own.reduce((n, s) => n + s.frames, 0) || usual });
    } else if (seg) slots.push({ id: p.id, start: seg.start, frames: seg.frames, size: seg.frames });
    else if (split) inside.forEach(visit);
    else slots.push({ id: p.id, frames: 0, size: usual });
  };
  visit(V.parts[0]);
  const room = Math.max(200, $('strip').clientWidth), loose = slots.filter((s) => !s.fold), size = loose.reduce((n, s) => n + s.size, 0);
  const block = Math.min(FOLDED, room / slots.length);
  const fit = size ? Math.max(0.0001, (room - (slots.length - loose.length) * block) / size) : 0;
  const max = Math.max(1, 24 / (fit || 24)); // close enough to pick single frames
  const z = Math.max(1, Math.min(max, zoom ?? (size ? (READABLE * loose.length) / (fit * size) : 1)));
  let x = 0;
  for (const s of slots) { s.x = x; s.w = s.fold ? (z > 1 ? FOLDED : size ? block : room / slots.length) : s.size * fit * z; x += s.w; }
  L = { slots, total: Math.max(x, 1), z, max };
}
const xOf = (f) => { const s = L.slots.find((s) => s.frames && f >= s.start && f <= s.start + s.frames); return s ? s.x + ((f - s.start) / s.frames) * s.w : 0; };
/** The frame at a place. A gap has none, so it is the last one before it. */
const frameAt = (x) => {
  const made = L.slots.filter((s) => s.frames), s = made.findLast((s) => x >= s.x) ?? made[0];
  return s ? s.start + Math.max(0, Math.min(s.frames - 1, Math.floor(((x - s.x) / s.w) * s.frames))) : 0;
};
const place = (node, x, w) => { node.style.left = `${x}px`; if (w !== undefined) node.style.width = `${w}px`; };

const rows = new Map();
function drawTimeline() {
  layout();
  noticeScroll();
  $('track').style.width = `${L.total}px`;
  ours = $('strip').scrollLeft; // a shorter timeline may have moved it
  $('strip').classList.toggle('empty', !V.timeline.total);
  $('total').textContent = T.total ? `of ${T.total - 1}` : '';
  $('strip').setAttribute('aria-valuemax', Math.max(0, T.total - 1));
  drawCells();
  drawReel();
  drawMarks();
  drawRange();
  shownFrame = null;
  drawPosition();
  const foldable = V.parts.filter((p) => p.parent && !p.direction && kids(p).length);
  $('fold-all').hidden = !foldable.length;
  set($('fold-all'), 'textContent', foldable.some((p) => folded.has(p.id)) ? 'Unfold all' : 'Fold all');
  $('zoom-out').disabled = $('fit').disabled = L.z <= 1;
  $('zoom-in').disabled = L.z >= L.max;
}

function drawCells() {
  const parts = V.parts.filter((p) => !p.direction && !underFold(p)), span = new Map(L.slots.map((s) => [s.id, [s.x, s.x + s.w]]));
  for (const p of [...parts].reverse()) { const own = kids(p).map((c) => span.get(c.id)).filter(Boolean); if (!span.has(p.id) && own.length) span.set(p.id, [own[0][0], own.at(-1)[1]]); }
  for (const p of parts) {
    if (span.has(p.id)) continue;
    if (p.start !== undefined) { span.set(p.id, [xOf(p.start), xOf(p.end)]); continue; }
    // Lines of one clip that nobody timed share its width.
    const up = span.get(p.parent), peers = kids(partOf(p.parent)).filter((x) => x.start === undefined), i = peers.indexOf(p);
    if (up) { const w = (up[1] - up[0]) / peers.length; span.set(p.id, [up[0] + i * w, up[0] + (i + 1) * w]); }
  }
  const seen = new Set();
  let deepest = 0;
  for (const p of parts) {
    const at = span.get(p.id);
    if (!at) continue;
    seen.add(p.id);
    deepest = Math.max(deepest, p.depth);
    let cell = rows.get(p.id);
    if (!cell) rows.set(p.id, (cell = newCell(p.id)));
    if (cell.parentNode !== $('parts')) $('parts').append(cell);
    const u = cell.ui, inside = kids(p), shut = folded.has(p.id) && inside.length > 0;
    place(cell, at[0], at[1] - at[0]);
    cell.style.top = `${p.depth * ROW}px`;
    cell.title = [p.text, p.note, p.error, p.body].filter(Boolean).join('\n\n');
    cell.kinds = [p.kind, shut && 'shut', (p.job || p.note) && 'busy', p.start === undefined && !p.inside && 'unmade'];
    set(u.fold, 'hidden', !p.parent || !inside.length);
    u.fold.setAttribute('aria-expanded', !shut);
    u.fold.setAttribute('aria-label', `${shut ? 'Unfold' : 'Fold'} ${p.text}`);
    set(u.name, 'textContent', p.text);
    fact(u.fact, p, shut ? V.parts.filter((c) => c.parent && !c.direction && !kids(c).length && trail(c.id).some((q) => q.id === p.id)).length : 0);
    tally(u.count, p, shut);
    // What is said about it sits in its own row, at the right.
    const said = V.parts.filter((c) => c.parent === p.id && c.direction), key = JSON.stringify(said.map((c) => [c.id, c.text, c.body, waitingOn(c)]));
    if (u.said.key !== key) {
      u.said.key = key;
      u.said.replaceChildren(...said.map((c) => {
        const count = el('b'), chip = el('button', { type: 'button', title: [c.text, c.body, `Applies to ${c.reach}`].filter(Boolean).join('\n\n'), onclick: (e) => { e.stopPropagation(); choose(c.id); $('words').focus(); } }, el('span', { textContent: c.text }), count);
        tally(count, c);
        return Object.assign(chip, { part: c.id });
      }));
    }
  }
  for (const [id, cell] of rows) if (!seen.has(id)) { cell.remove(); rows.delete(id); }

  // Sounds lie under everything, one lane below another where they overlap.
  const lanes = [], old = new Map([...$('parts').querySelectorAll('.sound')].map((n) => [n.part, n]));
  for (const p of V.parts.filter((p) => p.sound)) {
    const at = trail(p.id).reverse().filter((q) => !q.direction).map((q) => span.get(q.id)).find(Boolean);
    if (!at) continue;
    let lane = lanes.findIndex((end) => end <= at[0] + 0.5);
    if (lane < 0) lane = lanes.push(0) - 1;
    lanes[lane] = at[1];
    const bed = old.get(p.id) ?? Object.assign(el('div', { className: 'cell sound' }), { part: p.id });
    old.delete(p.id);
    soundLine(bed, p);
    place(bed, at[0], at[1] - at[0]);
    bed.style.top = `${(deepest + 1 + lane) * ROW}px`;
    if (!bed.parentNode) $('parts').append(bed);
  }
  for (const n of old.values()) n.remove();
  $('parts').style.height = `${(deepest + 1 + lanes.length) * ROW}px`;
  paintCells();
}
const waitingOn = (p) => V.prompts.filter((x) => x.node === p.id && x.state !== 'done').length;
function tally(node, p, within = false) {
  const count = within ? V.prompts.filter((x) => x.state !== 'done' && trail(x.node).some((q) => q.id === p.id)).length : waitingOn(p);
  set(node, 'textContent', count || '');
  set(node, 'hidden', !count);
}
function newCell(id) {
  const cell = el('div', { onclick: (e) => { if (e.shiftKey) return; choose(id); $('words').focus(); } });
  const u = (cell.ui = { fold: el('button', { type: 'button', className: 'fold' }), name: el('button', { type: 'button', className: 'name' }), fact: el('span', { className: 'fact' }), count: el('b'), said: el('span', { className: 'said' }) });
  u.fold.innerHTML = CHEVRON;
  u.fold.onclick = (e) => { e.stopPropagation(); if (!folded.delete(id)) folded.add(id); keepPlace(() => remember('folded', [...folded])); };
  cell.append(el('span', { className: 'label' }, u.fold, u.name, u.fact, u.count), u.said);
  return cell;
}
function fact(node, p, inside = 0) {
  const text = p.job === 'rendering' ? `${Math.round(p.progress * 100)}%` : p.job ? 'waiting' : p.error ? 'failed' : p.stale ? 'out of date' : inside ? `${inside} parts` : '';
  set(node, 'textContent', text);
  set(node, 'hidden', !text);
  set(node, 'className', `fact${p.error && !p.job ? ' bad' : ''}`);
}
/** The sound on a part, and which take of it to use. */
function soundLine(node, p) {
  const key = JSON.stringify([p.sound, p.text]);
  if (node.key === key) return;
  node.key = key;
  const { take, takes, stale } = p.sound;
  const icon = el('span');
  icon.innerHTML = SPEAKER;
  const picks = el('span', { className: 'takes' }, ...takes.map((name, i) => { const button = el('button', { type: 'button', textContent: i + 1, title: name, ariaLabel: `Take ${i + 1}`, onclick: (e) => { e.stopPropagation(); if (i !== take) post('/take', { id: p.id, take: i }); } }); button.setAttribute('role', 'radio'); button.setAttribute('aria-checked', i === take); return button; }));
  picks.setAttribute('role', 'radiogroup');
  picks.setAttribute('aria-label', `Takes for ${p.text}`);
  node.title = [takes[take], stale && `Out of date: ${stale}`].filter(Boolean).join('\n\n');
  node.onclick = () => { choose(p.id); $('words').focus(); };
  node.replaceChildren(el('span', { className: 'label' }, icon, el('button', { type: 'button', className: 'name', textContent: p.direction ? p.text : takes[take] }), ...(stale ? [el('span', { className: 'fact', textContent: 'out of date' })] : [])), ...(takes.length > 1 ? [picks] : []));
}
function paintCells() {
  const here = T.total ? partAt(frame) : null, on = new Set(here ? trail(here.id).map((p) => p.id) : []);
  for (const [id, cell] of rows) set(cell, 'className', ['cell', ...cell.kinds, on.has(id) && 'on', aim.level === id && 'aimed'].filter(Boolean).join(' '));
  for (const n of $('parts').querySelectorAll('.sound, .said button')) n.classList.toggle('aimed', aim.level === n.part);
}

/** Pictures and times, only where the timeline is scrolled to: a long film has thousands. */
const tiles = new Map();
function drawReel() {
  const strip = $('strip'), left = strip.scrollLeft - 300, right = strip.scrollLeft + strip.clientWidth + 300, one = FILM * (V.size[0] / V.size[1]);
  const { segs } = V.timeline, seen = new Set(), ticks = [];
  const tile = (key, make, x, w) => {
    seen.add(key);
    let t = tiles.get(key);
    if (!t) { tiles.set(key, (t = make())); $('film').append(t); }
    place(t, x, w);
    return t;
  };
  const shown = L.slots.filter((s) => s.x + s.w >= left && s.x <= right);
  for (const s of shown) {
    if (s.frames) {
      const n = Math.max(1, Math.round(s.w / one)), w = s.w / n, per = s.frames / n, grain = 2 ** Math.max(0, Math.floor(Math.log2(per / 2)));
      for (let i = Math.max(0, Math.floor((left - s.x) / w)); i < n && s.x + i * w < right; i++) {
        const f = s.start + Math.min(s.frames - 1, Math.floor((i + 0.5) * per)), seg = segs.find((g) => f >= g.start && f < g.start + g.frames);
        if (!seg) continue;
        const src = `/thumb/${seg.id}/${seg.ver}/${Math.min(seg.frames - 1, Math.round((f - seg.start) / grain) * grain)}.jpg`;
        tile(`${s.id} ${i} ${src}`, () => el('img', { src, alt: '', draggable: false }), s.x + i * w, w);
      }
    }
    const p = partOf(s.id);
    set(tile(`box ${s.id}`, () => el('div'), s.x, s.w), 'className', ['slot', !s.frames && 'gap', s.fold && 'shut', p?.job && 'busy'].filter(Boolean).join(' '));
  }
  for (const [key, t] of tiles) if (!seen.has(key)) { t.remove(); tiles.delete(key); }
  const free = shown.filter((s) => s.frames && !s.fold), scale = free.length ? free[0].w / free[0].frames : 0;
  const every = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find((n) => n * V.fps * scale >= 64) ?? 3600;
  for (const s of free) {
    const from = Math.max(s.start, frameAt(left)), to = Math.min(s.start + s.frames, frameAt(right) + 1);
    for (let t = Math.ceil(from / V.fps / every) * every; t * V.fps < to; t += every) ticks.push([xOf(t * V.fps), t]);
  }
  const key = JSON.stringify(ticks);
  if ($('ruler').key !== key) { $('ruler').key = key; $('ruler').replaceChildren(...ticks.map(([x, t]) => { const n = el('span', { textContent: `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` }); place(n, x); return n; })); }
}

let following = true, ours = 0; // where this page last scrolled the timeline to: anywhere else is you
function noticeScroll() {
  const strip = $('strip');
  if (Math.abs(strip.scrollLeft - ours) < 1) return;
  ours = strip.scrollLeft;
  const at = parseFloat($('head').style.left) - ours;
  following = at >= 0 && at <= strip.clientWidth;
}
/** The line for where we are. While it plays the timeline turns the page to keep up, unless you scrolled away. */
function drawHead() {
  const strip = $('strip'), x = T.total ? (xOf(frame) + xOf(frame + 1)) / 2 : 0;
  noticeScroll();
  $('head').hidden = !T.total;
  place($('head'), x);
  if (L.total <= strip.clientWidth || !following || !T.total) return;
  const at = x - strip.scrollLeft;
  if (at < 0 || at > strip.clientWidth - 24) scrollStrip(x - strip.clientWidth * (wantPlay ? 0.1 : 0.5));
}
function scrollStrip(x) {
  $('strip').scrollLeft = x;
  ours = $('strip').scrollLeft;
}
let redraw = 0;
$('strip').addEventListener('scroll', () => {
  noticeScroll();
  redraw ||= requestAnimationFrame(() => { redraw = 0; drawReel(); });
});

/** Change how the timeline is laid out and keep what is at `px` (or else the playhead) where it is. */
function keepPlace(change, px) {
  const strip = $('strip'), head = parseFloat($('head').style.left) - strip.scrollLeft;
  const at = px ?? (head >= 0 && head <= strip.clientWidth ? head : strip.clientWidth / 2);
  const x = strip.scrollLeft + at, s = L.slots.findLast((s) => x >= s.x) ?? L.slots[0], inside = s ? Math.min(1, (x - s.x) / s.w) : 0;
  change();
  following = false;
  drawTimeline();
  const now = s && (L.slots.find((n) => n.id === s.id) ?? L.slots.find((n) => trail(s.id).some((q) => q.id === n.id)) ?? L.slots.find((n) => trail(n.id).some((q) => q.id === s.id)));
  if (now) scrollStrip(now.x + inside * now.w - at);
  drawReel();
  following = true;
}
const zoomBy = (times, px) => keepPlace(() => { zoom = Math.max(1, Math.min(L.max, L.z * times)); }, px);
$('zoom-in').onclick = () => zoomBy(1.6);
$('zoom-out').onclick = () => zoomBy(1 / 1.6);
$('fit').onclick = () => keepPlace(() => { zoom = 1; });
$('fold-all').onclick = () => keepPlace(() => {
  const all = V.parts.filter((p) => p.parent && !p.direction && kids(p).length);
  folded = all.some((p) => folded.has(p.id)) ? new Set() : new Set(all.filter((p) => p.depth === 1).map((p) => p.id));
  remember('folded', [...folded]);
});
$('strip').addEventListener('wheel', (e) => {
  const strip = $('strip');
  if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * 0.002), e.clientX - strip.getBoundingClientRect().left); return; }
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || strip.scrollHeight > strip.clientHeight + 1 || L.total <= strip.clientWidth) return;
  const was = strip.scrollLeft;
  strip.scrollLeft += e.deltaY; // it only goes sideways, so let the wheel do that
  if (strip.scrollLeft !== was) e.preventDefault();
}, { passive: false });

// Press to go there. With shift, choose the time from here to there.
let press = null;
const under = (e) => frameAt(e.clientX - $('strip').getBoundingClientRect().left + $('strip').scrollLeft);
$('strip').addEventListener('pointerdown', (e) => {
  const strip = $('strip'), box = strip.getBoundingClientRect();
  if (e.button || !T.total || e.target.closest('#marks button') || e.clientY > box.top + strip.clientHeight + strip.clientTop) return; // a mark, or the scroll bar
  if (!e.shiftKey && e.target.closest('.cell')) return;
  if (e.target.closest('.fold, .takes')) return;
  e.preventDefault(); // no text selection
  strip.focus({ preventScroll: true });
  strip.setPointerCapture(e.pointerId);
  const f = under(e);
  press = { x: e.clientX, f, span: e.shiftKey, anchor: aim.level === 'range' ? aim.anchor : frame };
  pause();
  if (press.span) choosing(press.anchor, f); else if (aim.level === 'range') aim = { level: 'frame' };
  goto(f);
  drawRange();
});
$('strip').addEventListener('pointermove', (e) => {
  if (!press) return;
  const f = under(e);
  if (press.span && (press.moved ||= Math.abs(e.clientX - press.x) > 4)) choosing(press.f, f); // dragged: from where it began
  if (!press.span || press.moved) goto(f);
});
for (const type of ['pointerup', 'pointercancel']) $('strip').addEventListener(type, () => { if (press?.span && aim.level === 'range') $('words').focus(); press = null; });

function choosing(a, b) {
  clearBox();
  aim = a === b ? { level: 'frame' } : { level: 'range', from: Math.min(a, b), to: Math.max(a, b), anchor: a };
  drawRange();
  drawTarget();
}
function drawRange() {
  const on = aim.level === 'range' && T.total;
  if (on && aim.to > T.total - 1) aim.to = T.total - 1;
  $('range').hidden = !on;
  if (on) place($('range'), xOf(aim.from), Math.max(2, xOf(aim.to + 1) - xOf(aim.from)));
}

/** Where a prompt sits in the video on screen now. */
function spot(p) {
  const at = ({ clip, local }) => { const s = T.segs.find((x) => x.id === clip); return s && s.start + Math.min(local, s.frames - 1); };
  if (p.frame) { const f = at(p.frame); return f === undefined ? null : { start: f }; }
  if (p.range) { const f = at(p.range.from), t = at(p.range.to); return f === undefined || t === undefined || t < f ? null : { start: f, end: t + 1 }; }
  const part = partOf(p.node);
  return part?.start === undefined ? null : { start: part.start, end: part.end };
}
function drawMarks() {
  // Prompts on a whole part are counted on its own cell.
  $('marks').replaceChildren(...V.prompts.filter((p) => p.frame || p.range).flatMap((p) => {
    const s = T.total && spot(p);
    if (!s) return [];
    const m = el('button', { className: `${p.range ? 'over' : 'at'} ${p.state}`, title: p.text, ariaLabel: `Prompt: ${p.text}`, onclick: () => visit(p) });
    if (p.range) place(m, xOf(s.start), Math.max(4, xOf(s.end) - xOf(s.start))); else place(m, (xOf(s.start) + xOf(s.start + 1)) / 2);
    return [m];
  }));
}

/** Go to a part and aim the next prompt at all of it. */
function choose(id, fromPad = false) {
  const chain = !partOf(id).direction && trail(id).reverse().find((p) => p.start !== undefined);
  following = true;
  if (aim.level === 'range') aim = { level: 'frame' };
  if (chain && T.total) goto(chain.start);
  aim = { level: id };
  drawRange();
  drawTarget();
  if (!fromPad) reveal(id);
}

// ------------------------------------------------------------------ writing a prompt

let aim = { level: 'frame' }; // 'frame', 'range' with from and to, or a part's id
let box = null, drawing = null;
const writing = () => $('words').value.trim() !== '';

let targetKey = '';
function drawTarget() {
  if (!V) return;
  if (!['frame', 'range'].includes(aim.level) && !partOf(aim.level)) aim = { level: 'frame' };
  const part = partOf(aim.level === 'frame' && !T.total ? 'video' : aim.level);
  const name = part ? part.text : aim.level === 'range' ? `${clock(aim.from)} to ${clock(aim.to + 1)}` : `Frame ${frame}${box ? ', boxed area' : ''}`;
  $('words').placeholder = part ? (part.direction ? `What should change? This applies to ${part.reach}.` : part.parent ? 'What should change in this part?' : 'What should change in the whole video?')
    : aim.level === 'range' ? 'What should change in this stretch?' : box ? 'What should change in this area?' : 'What should change? Drag on the picture to box one area.';
  const loose = aim.level !== 'frame' && !!T.total, key = JSON.stringify([aim.level, loose]);
  if (key === targetKey) { // rebuilding under the pointer would swallow clicks
    set($('target').querySelector('span'), 'textContent', name);
    return;
  }
  targetKey = key;
  const chip = el('button', { type: 'button', title: loose ? 'Write about this frame instead' : name, disabled: !loose, onclick: () => { aim = { level: 'frame' }; drawRange(); drawTarget(); $('words').focus(); } }, el('span', { textContent: name }));
  if (loose) chip.insertAdjacentHTML('beforeend', CROSS);
  $('target').replaceChildren(chip);
  paintCells();
  pad.draw();
}

function showBox(next) {
  box = next;
  Object.assign($('box').style, { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` });
  $('box').hidden = false;
  drawTarget();
}
function clearBox() { if (!box) return; box = null; $('box').hidden = true; drawTarget(); }
const pointIn = (e) => { const r = $('screen').getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }; };
$('screen').addEventListener('pointerdown', (e) => {
  if (!T.total || e.button) return;
  drawing = { ...pointIn(e), playing: wantPlay };
  $('screen').setPointerCapture(e.pointerId);
});
$('screen').addEventListener('pointermove', (e) => {
  if (!drawing) return;
  const p = pointIn(e);
  const next = { x: Math.min(p.x, drawing.x), y: Math.min(p.y, drawing.y), w: Math.abs(p.x - drawing.x), h: Math.abs(p.y - drawing.y) };
  if (!drawing.moved && Math.max(next.w, next.h) < 0.015) return;
  if (!drawing.moved) { drawing.moved = true; pause(); aim = { level: 'frame' }; drawRange(); }
  showBox(next);
});
$('screen').addEventListener('pointerup', () => {
  if (!drawing) return;
  if (drawing.moved) $('words').focus(); else if (box) clearBox(); else if (drawing.playing) pause(); else play();
  drawing = null;
});

$('words').addEventListener('focus', () => { if (wantPlay) pause(); });
const inClip = (f) => { const seg = segAt(f); return { clip: seg.id, local: f - seg.start }; };
async function submit(send) {
  const text = $('words').value.trim();
  if (!text) return $('words').focus();
  const body = { text, send };
  if (aim.level === 'frame' && T.total) Object.assign(body, { node: partAt(frame).id, frame: inClip(frame), region: box });
  else if (aim.level === 'range' && T.total) {
    const [a, b] = [trail(partAt(aim.from).id), trail(partAt(aim.to).id)];
    Object.assign(body, { node: a.findLast((p) => b.includes(p)).id, range: { from: inClip(aim.from), to: inClip(aim.to) } });
  } else body.node = aim.level === 'frame' ? 'video' : aim.level;
  if (!(await post('/prompts', body))) return; // keep the words if it did not go through
  $('words').value = '';
  clearBox();
  aim = { level: 'frame' };
  drawRange();
  drawTarget();
  if (send) told(); else if (!open) toast('Saved with the spec. Send it when you are ready.');
}
const told = () => toast(V.agent === 'away' ? 'Sent. No agent is connected, so it waits until you run /videospec.' : 'Sent to the agent.');
$('composer').onsubmit = (e) => { e.preventDefault(); submit(false); };
$('send').onclick = () => submit(true);
$('words').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(e.ctrlKey || e.metaKey); }
  if (e.key === 'Escape') { if (!writing()) { aim = { level: 'frame' }; drawRange(); drawTarget(); } $('words').blur(); }
};

// ------------------------------------------------------------------ the spec
// The file itself, open for writing. What you type is saved as you go and waits as a change until you
// send it, the same way a prompt does. The agent writes in the same file, and the two are merged.

let spec = null; // { text, at, read, settled }: the file as the server last said it is, see server.mjs
let sending = null, saving, fresh = { lines: new Set(), until: 0 };
let open = remembered('open', true);
const pad = makePad($('pad'), { dress, typed: () => { clearTimeout(saving); saving = setTimeout(flush, 500); drawOutbox(); }, picked: (i) => { const p = partAtLine(i); if (p) choose(p.id, true); }, save: async (send) => { await flush(); if (send && spec.text !== spec.read) { await post('/send', { ids: [], spec: true }); told(); } } });

/** Save what has been typed. Resolves once nothing is left to save, or it could not be. */
async function flush() {
  clearTimeout(saving);
  if (sending) await sending;
  if (!spec || pad.text === spec.text) return;
  const text = pad.text;
  sending = post('/spec', { base: spec.text, text }, 'PUT');
  const got = await sending;
  sending = null;
  if (!got) return; // it said why; the words are still here and go with the next key
  const now = later && later.at >= got.at ? later : { ...spec, ...got };
  later = null;
  arrive(now, text);
}
let later = null; // news of the file that came while saving
function arrive(next, from = spec?.text) {
  const text = from === undefined ? next.text : merge(from, pad.text, next.text);
  spec = next;
  if (text !== pad.text && from !== undefined) { // somebody else wrote this
    fresh = { lines: new Set(hunks(pad.text, text).flatMap((h) => h.lines.map((_, i) => h.to + i))), until: Date.now() + 3000 };
    setTimeout(() => pad.draw(), 3100);
  }
  pad.set(text, merge);
  drawOutbox();
  if (pad.text !== spec.text) { clearTimeout(saving); saving = setTimeout(flush, 500); }
}
addEventListener('pagehide', () => { if (spec && pad.text !== spec.text) fetch('/spec', { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base: spec.text, text: pad.text }) }); });

/** Lines are counted from 1 in the file as saved, and from 0 in what is on screen, which may be a few keys ahead. */
function toScreen() {
  const a = spec.text.split('\n'), b = pad.lines;
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  return (line) => Math.max(0, Math.min(b.length - 1, line - 1 < top ? line - 1 : line - 1 + b.length - a.length));
}
const partAtLine = (i) => { const at = toScreen(); return V.parts.reduce((best, p) => (at(p.line) <= i && (!best || p.line >= best.line) ? p : best), null); };

const ghosts = new Map(), notes = new Map(), piles = new Map();
/** What the editor shows besides the words: which lines changed, what was there before, and the prompts. */
function dress(lines, caret) {
  const above = new Map(), below = new Map(), looks = lines.map((l) => (/^ {0,3}#{1,6}\s/.test(l) ? ['h'] : []));
  if (!V || !spec) return { look: (i) => looks[i].join(' '), above, below };
  const at = toScreen(), put = (map, i, node) => { if (map.has(i)) map.get(i).push(node); else map.set(i, [node]); };

  const was = spec.read.split('\n'), used = new Map(), words = [];
  for (const h of hunks(spec.read, pad.text)) {
    h.lines.forEach((l, i) => { if (l.trim()) looks[h.to + i].push('add'); });
    // Not while you are on the line: the old words would push it about as you type.
    if (caret >= h.to - (h.lines.length ? 0 : 1) && caret <= h.to + Math.max(0, h.lines.length - 1)) continue;
    const gone = was.slice(h.at, h.end).filter((l) => l.trim());
    for (const [i, old] of gone.entries()) {
      const n = used.get(old) ?? 0, key = `${n} ${old}`;
      used.set(old, n + 1);
      if (!ghosts.has(key)) { const g = el('del', { textContent: old }); g.contentEditable = 'false'; ghosts.set(key, g); }
      if (h.to < lines.length) put(above, h.to, ghosts.get(key)); else put(below, lines.length - 1, ghosts.get(key));
      if (gone.length === h.lines.length) words.push([ghosts.get(key), h.to + i, wordDiff(old, h.lines[i])]); // one line for one line
    }
  }

  if (Date.now() < fresh.until) for (const i of fresh.lines) looks[i]?.push('fresh');
  const sorted = V.parts.map((p) => p.line).sort((x, y) => x - y);
  const color = (id, name) => { // a part's own line and the text under it
    const p = partOf(id);
    if (!p) return;
    const next = sorted.find((l) => l > p.line);
    for (let i = at(p.line), end = next ? at(next) : lines.length; i < end; i++) if (lines[i].trim()) looks[i].push(name);
  };
  if (shownPart) color(shownPart, 'now');
  if (partOf(aim.level)) color(aim.level, 'aimed');

  const root = V.parts[0], titled = V.parts[1]?.line !== root.line; // without a title the first line is a part of its own
  const under = (node, thing) => { const p = partOf(node); if (p === root && !titled) put(above, 0, thing); else put(below, p ? at(p.line) : lines.length - 1, thing); };
  for (const p of V.prompts) if (p.state !== 'done') under(p.node, noteFor(p));
  const done = Map.groupBy(V.prompts.filter((p) => p.state === 'done'), (p) => p.node);
  for (const [node, list] of done) under(node, pileFor(node, list));
  for (const id of notes.keys()) if (!V.prompts.some((p) => p.id === id && p.state !== 'done')) notes.delete(id);
  for (const id of piles.keys()) if (!done.has(id)) piles.delete(id);
  queueMicrotask(() => { placeAsk(); markWords(words); });
  return { look: (i) => looks[i].filter(Boolean).join(' '), above, below };
}
/** Colour the words that changed inside changed lines. This is painted on, so it cannot get in the way of typing. */
function markWords(pairs) {
  if (!globalThis.Highlight) return;
  const removed = [], added = [];
  const range = (block, [from, to]) => {
    const r = document.createRange(), walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let at = 0, begun = false;
    for (let t; (t = walker.nextNode()); at += t.length) {
      if (!begun && from < at + t.length) { r.setStart(t, from - at); begun = true; }
      if (begun && to <= at + t.length) { r.setEnd(t, to - at); return r; }
    }
    return null;
  };
  for (const [ghost, i, [before, after]] of pairs) {
    removed.push(...before.map((s) => range(ghost, s)));
    added.push(...after.map((s) => range(pad.block(i), s)));
  }
  CSS.highlights.set('removed', new Highlight(...removed.filter(Boolean)));
  CSS.highlights.set('added', new Highlight(...added.filter(Boolean)));
}
function placeAsk() {
  const p = V && partOf(aim.level), block = p && spec && pad.block(p === V.parts[0] && V.parts[1]?.line === p.line ? -1 : toScreen()(p.line));
  $('ask').hidden = !block;
  if (block) $('ask').style.top = `${block.offsetTop + $('pad').offsetTop}px`;
}
$('ask').innerHTML = PENCIL;
$('ask').onclick = () => $('words').focus();
/** Bring a part's line into view. */
function reveal(id) {
  const p = V && spec && partOf(id);
  const block = open && p && pad.block(toScreen()(p.line)), page = $('page');
  if (!block || page.scrollHeight <= page.clientHeight) return;
  const top = block.offsetTop + $('pad').offsetTop;
  if (top < page.scrollTop + 20 || top + block.offsetHeight > page.scrollTop + page.clientHeight - 60) page.scrollTop = top - page.clientHeight * 0.3;
}

// ---- prompts, under the line they are about
const STATES = { sent: 'Sent. Waiting for the agent to pick it up.', seen: 'The agent is working on this.' };
const changesList = (changes) => el('div', { className: 'changes' }, ...changes.map((c) => el(c.sign === '-' ? 'del' : 'ins', { textContent: c.text.trim() })));
const island = (tag, name, ...kids) => { const n = el(tag, { className: name }, ...kids); n.contentEditable = 'false'; return n; };
function whereOf(p) {
  if (!p.frame && !p.range) return null;
  const s = spot(p), text = p.range ? `${clock(s ? s.start : p.range.from.global)} to ${clock(s ? s.end : p.range.to.global + 1)}` : `Frame ${s ? s.start : p.frame.global}`;
  return el('button', { className: 'where', type: 'button', onclick: () => visit(p) }, el('img', { src: p.still, alt: '' }), el('strong', { textContent: text }));
}
function noteFor(p) {
  const key = JSON.stringify([p.state, p.state === 'draft' ? '' : p.text, spot(p)]), had = notes.get(p.id);
  if (had?.key === key) return had;
  const note = island('div', `note ${p.state}`, whereOf(p));
  note.key = key;
  if (p.state === 'draft') {
    const words = el('textarea', { value: p.text, rows: 1, ariaLabel: 'Prompt text' });
    words.onchange = () => (words.value.trim() ? post(`/prompts/${p.id}`, { text: words.value }, 'PATCH') : (words.value = p.text));
    note.append(words, el('div', { className: 'row' },
      el('button', { className: 'bare', type: 'button', textContent: 'Delete', onclick: () => post(`/prompts/${p.id}`, {}, 'DELETE') }),
      el('button', { type: 'button', textContent: 'Send', onclick: async () => { if (await post('/send', { ids: [p.id] })) told(); } })));
  } else note.append(el('p', { textContent: p.text }), el('p', { className: 'state', textContent: STATES[p.state] }));
  notes.set(p.id, note);
  return note;
}
/** Finished prompts of a line fold into one row, so they never bury the spec. */
function pileFor(node, list) {
  const key = JSON.stringify(list.map((p) => [p.id, p.reply, p.spec, spot(p)])), had = piles.get(node);
  if (had?.key === key) return had;
  const latest = [...list].sort((x, y) => y.doneAt - x.doneAt), more = list.length - 1;
  const title = el('summary', { title: 'What the agent did' }, el('span', { textContent: latest[0].reply || latest[0].text }), ...(more ? [el('small', { textContent: `and ${more} more` })] : []));
  title.insertAdjacentHTML('afterbegin', CHECK);
  const pile = island('details', 'note done', title, ...latest.map((p) => el('div', {}, whereOf(p), el('p', { className: 'asked', textContent: p.text }), el('p', { textContent: p.reply || 'Done.' }),
    ...(p.spec?.length ? [el('p', { className: 'state', textContent: 'The agent updated the spec:' }), changesList(p.spec)] : []),
    el('div', { className: 'row' }, el('button', { className: 'bare', type: 'button', textContent: 'Clear', onclick: () => post(`/prompts/${p.id}`, {}, 'DELETE') })))));
  pile.open = had?.open ?? false;
  pile.key = key;
  piles.set(node, pile);
  return pile;
}
function visit(p) {
  const s = spot(p);
  following = true;
  if (!s) { if (partOf(p.node)?.direction) choose(p.node); else toast('That part is not in the video right now.'); return; }
  if (p.frame || p.range) aim = { level: 'frame' };
  goto(s.start);
  clearBox();
  if (p.range) choosing(s.start, s.end - 1); else { drawRange(); drawTarget(); }
  if (p.region) showBox(p.region); // what it was about, and what the next prompt is about unless you move on
}

// ---- what is waiting to go to the agent
function drawOutbox() {
  if (!V || !spec) return;
  const changes = (from, to) => { const was = from.split('\n'); return V.specSent ? 0 : hunks(from, to).filter((h) => [...h.lines, ...was.slice(h.at, h.end)].some((l) => l.trim())).length; };
  const edits = changes(spec.settled, pad.text), outside = changes(spec.read, spec.settled);
  const drafts = V.prompts.filter((p) => p.state === 'draft').length, count = edits + outside + drafts;
  const some = (n, one) => (n ? [`${n} ${one}${n > 1 ? 's' : ''}`] : []);
  $('outbox').hidden = !count && !V.specSent;
  $('outbox-what').textContent = count ? `${[...some(edits, 'edit'), ...some(outside, 'outside change'), ...some(drafts, 'prompt')].join(', ')} not sent` : 'Your edits are sent. Waiting for the agent to pick them up.';
  $('undo-edits').hidden = !edits;
  $('send-all').hidden = !count;
  $('send-all').textContent = count > 1 ? 'Send all' : 'Send';
  const yours = V.agent === 'working' ? count - outside : count; // an agent at work is likely writing those itself
  $('unsent').textContent = yours || '';
  $('unsent').hidden = !yours;
}
$('send-all').onclick = async () => { await flush(); if (await post('/send', { spec: true })) told(); };
$('undo-edits').onclick = async () => { await flush(); await post('/spec', {}, 'DELETE'); };

// ---- the panel
function setOpen(on) {
  open = on;
  remember('open', on);
  document.body.classList.toggle('no-spec', !on);
  $('open-spec').setAttribute('aria-expanded', on);
  if (V) { pad.draw(); reveal(shownPart); }
}
$('open-spec').onclick = () => setOpen(!open);
const setWidth = (w) => document.documentElement.style.setProperty('--spec', `${Math.max(260, Math.min(innerWidth * 0.6, w))}px`);
setWidth(remembered('width', 400));
$('edge').addEventListener('pointerdown', (e) => { e.preventDefault(); $('edge').setPointerCapture(e.pointerId); });
$('edge').addEventListener('pointermove', (e) => { if ($('edge').hasPointerCapture(e.pointerId)) setWidth(innerWidth - e.clientX); });
$('edge').addEventListener('pointerup', () => { remember('width', $('spec').offsetWidth); placeAsk(); });

// ------------------------------------------------------------------ full quality render

let scope = 'video';
const radio = (name, value, text, checked, onchange) => el('label', { title: text }, el('input', { type: 'radio', name, value, checked, onchange }), text);
const picked = (name) => Number(document.querySelector(`[name=${name}]:checked`).value);
const choices = (id, name, values, now, text = String) => $(id).replaceChildren($(id).firstElementChild, ...[...new Set([...values, now])].sort((x, y) => x - y).map((v) => radio(name, v, text(v), v === now)));
const sizes = (id, name, values, now) => choices(id, name, values, now, (h) => (h === 2160 ? '4K' : `${h}p`));
$('open-render').onclick = () => {
  sizes('heights', 'height', [720, 1080, 1440, 2160], V.full);
  const here = T.total ? trail(partAt(frame)?.id).filter((p) => p.clip || p.id !== 'video') : [];
  scope = 'video';
  $('scope').replaceChildren($('scope').firstElementChild, radio('scope', 'video', 'Whole video', true, () => (scope = 'video')), ...here.filter((p) => p.start !== undefined && !p.inside).map((p) => radio('scope', p.id, p.text, false, () => (scope = p.id))));
  $('render-note').textContent = !T.total ? 'Nothing has been rendered yet.' : V.parts.some((p) => p.job || p.stale || p.sound?.stale) ? 'Some parts are still changing. This uses each part as it is now.' : 'It opens here when it is done, and is saved to the renders folder next to your spec.';
  $('start-render').disabled = !T.total;
  $('render-dialog').showModal();
};
$('render-dialog').onclose = () => {
  if ($('render-dialog').returnValue === 'go') { asked = true; askedAfter = V.final?.stamp; post('/final', { height: picked('height'), id: scope }).then((ok) => { asked &&= !!ok; }); }
  $('render-dialog').returnValue = '';
};

let asked = false, askedAfter; // this page is waiting to show a render, and which one was there before
const percent = (f) => (f.progress ? `, ${Math.round(f.progress * 100)}%` : '');
const busyTyping = () => (document.activeElement === $('words') && writing()) || $('spec').contains(document.activeElement) || !!document.querySelector('dialog[open]');
function drawFinal() {
  const f = V.final, view = $('render-view');
  $('open-render').disabled = $('render-frame').disabled = f?.state === 'rendering';
  if (asked && f && f.state !== 'rendering' && f.stamp !== askedAfter) {
    asked = false;
    if (f.state === 'done' && !busyTyping()) showRender();
  }
  $('final').replaceChildren(...(!f || (view.open && f.state === 'rendering') ? [] : f.state === 'failed' ? [el('span', { className: 'bad', textContent: `Render failed: ${f.error}`, title: f.error })]
    : f.state === 'done' ? [el('button', { textContent: 'View render', title: `${f.title}, ${f.height}p`, onclick: showRender })]
    : [el('span', { textContent: `Rendering ${f.frame === undefined ? `${f.height}p` : f.title.toLowerCase()}${percent(f)}` }), el('button', { className: 'bare', textContent: 'Cancel', onclick: () => post('/cancel') })]));
  if (view.open) drawRender();
}
$('render-frame').onclick = async () => {
  if (!T.total) return;
  pause();
  const size = V.size[0] > V.size[1] ? { width: Math.round((V.full * V.size[0]) / V.size[1]), height: V.full } : { width: V.full, height: Math.round((V.full * V.size[1]) / V.size[0]) };
  V.final = { state: 'rendering', progress: 0, title: `Frame ${frame}`, frame, height: V.full, size };
  showRender();
  if (!(await post('/frame', { height: V.full, ...inClip(frame) }))) { V.final = null; $('render-view').close(); }
};

/** Renders open over the page, so it is plain that this is the finished picture and not the preview. */
function showRender() {
  pause();
  const before = $('render-before');
  [before.width, before.height] = [video.videoWidth || 16, video.videoHeight || 9];
  if (V.final.state === 'rendering') before.getContext('2d').drawImage(video, 0, 0);
  if (!$('render-view').open) $('render-view').showModal();
  drawRender();
}
function drawRender() {
  const f = V.final, view = $('render-view');
  if (!f) return view.close(); // cancelled
  const still = f.frame !== undefined, done = f.state === 'done', image = $('render-image'), film = $('render-video');
  view.style.setProperty('--of', f.size ? f.size.width / f.size.height : V.size[0] / V.size[1]);
  set($('render-name'), 'textContent', done ? `Full quality render: ${still ? f.title.toLowerCase() : f.title}` : f.state === 'failed' ? 'The render failed' : `Rendering ${still ? f.title.toLowerCase() : f.title}`);
  set($('render-file'), 'textContent', done ? `${f.size ? `${f.size.width} × ${f.size.height}, ` : ''}saved as renders/${f.file}` : `${f.height}p${percent(f)}`);
  $('render-file').title = f.path ?? '';
  $('render-cancel').hidden = f.state !== 'rendering';
  $('render-before').hidden = done && !still; // under a frame until it has loaded
  set($('render-wait'), 'textContent', f.state === 'failed' ? f.error : f.whole ? `This part can only be rendered whole, so this takes all ${f.whole} of its frames. You can close this and carry on.` : '');
  $('render-wait').hidden = !$('render-wait').textContent;
  $('render-bar').hidden = f.state !== 'rendering';
  $('render-bar').style.transform = `scaleX(${f.progress || 0.02})`;
  const src = done ? `/renders/${encodeURIComponent(f.file)}?${f.stamp}` : null, [on, off] = still ? [image, film] : [film, image];
  off.hidden = true;
  off.removeAttribute('src');
  if (!src) { on.hidden = true; on.removeAttribute('src'); return; }
  if (on.getAttribute('src') === src) return;
  on.hidden = false;
  on.src = src;
  $('render-stage').classList.remove('close');
  on.onerror = () => { if (on.getAttribute('src') !== src) return; on.hidden = true; $('render-wait').hidden = false; $('render-wait').textContent = 'The file is not in the renders folder any more.'; };
  if (!still) { film.muted = muted; film.focus(); film.play().catch(() => {}); }
}
$('render-close').onclick = () => $('render-view').close();
$('render-cancel').onclick = () => post('/cancel');
$('render-view').addEventListener('click', (e) => { if (e.target === $('render-view')) $('render-view').close(); }); // outside it
$('render-view').onclose = () => {
  const film = $('render-video'), f = V.final, at = film.currentTime;
  film.pause();
  if (film.getAttribute('src') && at > 0 && f?.version === T.version) goto(f.from + Math.min(Math.floor(at * V.fps), Math.round(film.duration * V.fps) - 1)); // carry on from what you just saw
  for (const n of [film, $('render-image')]) { n.removeAttribute('src'); n.hidden = true; }
  film.load();
  drawFinal();
};
/** Click a frame to see its own pixels, there. */
$('render-image').onclick = (e) => {
  const stage = $('render-stage'), image = $('render-image'), r = image.getBoundingClientRect(), [x, y] = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  image.style.setProperty('--pixels', `${image.naturalWidth / devicePixelRatio}px`);
  if (stage.classList.toggle('close')) stage.scrollTo(x * image.offsetWidth - stage.clientWidth / 2, y * image.offsetHeight - stage.clientHeight / 2);
};

// ------------------------------------------------------------------ settings

$('open-settings').onclick = () => {
  sizes('preview-quality', 'preview', [360, 480, 720, 1080], V.preview);
  sizes('full-quality', 'full', [720, 1080, 1440, 2160], V.full);
  choices('many', 'jobs', [1, 2, 3, 4, 6, 8], V.jobs);
  $('preview-note').hidden = true;
  $('settings').showModal();
};
$('preview-quality').onchange = () => { $('preview-note').hidden = !T.total || picked('preview') === V.preview; };
$('settings').onclose = () => {
  if ($('settings').returnValue === 'save') post('/settings', { preview: picked('preview'), full: picked('full'), jobs: picked('jobs') });
  $('settings').returnValue = '';
};

// ------------------------------------------------------------------ controls

$('play').onclick = () => (wantPlay ? pause() : play());
const stepTo = (f, how) => { following = true; goto(f, how); };
$('back').onclick = () => stepTo(frame - 1);
$('forward').onclick = () => stepTo(frame + 1);
$('prev-part').onclick = () => { const s = segAt(frame); if (s) stepTo(frame > s.start ? s.start : (segAt(s.start - 1)?.start ?? 0), { keepPlaying: true }); };
$('next-part').onclick = () => { const s = segAt(frame); if (s && s.start + s.frames < T.total) stepTo(s.start + s.frames, { keepPlaying: true }); };
$('frame').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); stepTo(parseInt($('frame').value, 10) || 0); $('frame').blur(); } };
$('frame').onfocus = () => { pause(); $('frame').select(); };
$('frame').onblur = () => { $('frame').value = frame; };

const SPEEDS = [0.1, 0.25, 0.5, 1, 2];
function setSpeed(s) {
  speed = s;
  video.playbackRate = s;
  for (const button of $('speeds').children) button.setAttribute('aria-checked', Number(button.value) === s);
}
$('speeds').append(...SPEEDS.map((s) => { const button = el('button', { type: 'button', value: s, textContent: `${s}×`, onclick: () => setSpeed(s) }); button.setAttribute('role', 'radio'); return button; }));
setSpeed(1);
$('sound').onclick = () => { muted = !muted; a.muted = b.muted = muted; $('sound').classList.toggle('off', muted); $('sound').setAttribute('aria-label', muted ? 'Unmute' : 'Mute'); };

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setOpen(!open); return; }
  if (e.target.matches('input, textarea, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
  const step = e.shiftKey ? 10 : 1;
  if (e.key === 'ArrowLeft') stepTo(frame - step);
  else if (e.key === 'ArrowRight') stepTo(frame + step);
  else if (e.key === ' ' && !e.target.matches('button, summary')) $('play').onclick();
  else if (e.key === '+' || e.key === '=') zoomBy(1.6);
  else if (e.key === '-') zoomBy(1 / 1.6);
  else if (e.key === 'Escape') { aim = { level: 'frame' }; clearBox(); drawRange(); drawTarget(); }
  else return;
  e.preventDefault();
});
new ResizeObserver(() => { if (V) drawTimeline(); }).observe($('strip'));

// ------------------------------------------------------------------ live

const AGENT = { ready: 'Agent is ready', working: 'Agent is working', away: 'No agent connected' };
function draw() {
  document.title = V.title;
  document.documentElement.style.setProperty('--shape', `${V.size[0]} / ${V.size[1]}`);
  document.documentElement.style.setProperty('--ratio', V.size[0] / V.size[1]);
  $('title').textContent = V.title;
  const doing = V.parts.filter((p) => p.note);
  $('agent').textContent = doing.length === 1 ? `Agent: ${doing[0].note}` : doing.length ? `Agent is working on ${doing.length} parts` : AGENT[V.agent];
  $('agent').dataset.state = V.agent;
  $('agent').title = V.agent === 'away' ? 'Run /videospec in your agent. Anything you send waits until then.' : doing.map((p) => `${p.text}: ${p.note}`).join('\n');
  $('sound').hidden = !V.timeline.audio;
  $('open-settings').hidden = false;
  $('render-frame').hidden = !V.timeline.total;
  drawFinal();
  if (V.timeline.version !== T.version && V.timeline.version !== draw.asked) { draw.asked = V.timeline.version; load(V.timeline); }
  settle();
  drawPlayer();
  drawTimeline();
  pad.draw();
  drawOutbox();
}
setOpen(open);
const live = new EventSource('/events');
live.addEventListener('state', (e) => { V = JSON.parse(e.data); draw(); });
live.addEventListener('spec', (e) => { const next = JSON.parse(e.data); if (sending) { later = next; if (next.text === spec.text) spec.read = next.read; } else arrive(next); });
live.addEventListener('progress', (e) => {
  const { id, progress } = JSON.parse(e.data);
  const p = V && partOf(id), cell = rows.get(id);
  if (!p?.job) return;
  p.progress = progress;
  if (cell) fact(cell.ui.fact, p);
});
live.addEventListener('final', (e) => { if (V) { V.final = JSON.parse(e.data); drawFinal(); } });
live.onerror = () => { $('agent').textContent = 'Lost the videospec server. Reconnecting.'; $('agent').dataset.state = 'away'; };
