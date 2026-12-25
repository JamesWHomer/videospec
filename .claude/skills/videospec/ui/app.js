import { hunks, merge, wordDiff } from '/lines.js';
import { makePad } from '/pad.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };
const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };
const SPEAKER = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6v4h2.5l3.5 3V3L5 6zM11 5.5q2 2.5 0 5"/></svg>';
const PENCIL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 13.5l.8-3L10.5 3.3a1.5 1.5 0 012.2 2.2L5.5 12.7z"/></svg>';

const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';
const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4.5L10 8l-4 3.5"/></svg>';
const icon = (path) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;
const CLOCK = icon('M8 2.2a5.8 5.8 0 100 11.6A5.8 5.8 0 008 2.2zM8 5v3.2l2.2 1.4'), AGAIN = icon('M13.2 8a5.2 5.2 0 11-1.6-3.7M13.4 2v3h-3'), WRONG = icon('M8 2.2a5.8 5.8 0 100 11.6A5.8 5.8 0 008 2.2zM8 5v3.4M8 10.9v.1');
const CROSS = icon('M4 4l8 8M12 4l-8 8'), BIN = icon('M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5');
const LINES = icon('M2.5 4h11M2.5 8h11M2.5 12h6'), HELD = icon('M5.5 3.5v9M10.5 3.5v9'), GO = icon('M5 3.2l7.5 4.8L5 12.8z');
const newGauge = () => el('i', { className: 'gauge', hidden: true }, el('i'));
/** How far something is: 0 to 1, null when it is going on but does not say how far, undefined when there is nothing. It is `still` while paused. */
function gauge(node, at, still = false) {
  node.classList.toggle('still', still);
  set(node, 'hidden', at === undefined);
  node.classList.toggle('going', at === null);
  node.firstChild.style.width = at ? `${at * 100}%` : '';
}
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
    if (v === video) drawLook();
    v.requestVideoFrameCallback(tick);
  };
  v.requestVideoFrameCallback(tick);
}
/** Stop waiting at the end once nothing more is on its way. */
const settle = () => { if (wantPlay && T.total && frame >= T.total - 1 && T.version === V.timeline.version && !moreComing()) wantPlay = false; };
const moreComing = () => V.parts.some((p) => !p.direction && ((p.job && !V.paused) || p.note)); // the server only passes on a note while the agent is there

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
  gauge($('coming'), wantPlay && T.total && frame >= T.total - 1 && moreComing() ? null : undefined);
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
/** The timeline has only what the agent said is filmed. Until it has sorted the spec, that is nothing. */
const filmed = (p) => !p.direction && !p.unsorted;
const kids = (p) => V.parts.filter((c) => c.parent === p.id && filmed(c));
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
  $('total').textContent = T.total ? `of ${T.total - 1}` : '';
  $('strip').setAttribute('aria-valuemax', Math.max(0, T.total - 1));
  drawCells();
  drawReel();
  drawMarks();
  drawRange();
  shownFrame = null;
  drawPosition();
  const foldable = V.parts.filter((p) => p.parent && filmed(p) && kids(p).length);
  $('fold-all').hidden = !foldable.length;
  set($('fold-all'), 'textContent', foldable.some((p) => folded.has(p.id)) ? 'Unfold all' : 'Fold all');
  $('zoom-out').disabled = $('fit').disabled = L.z <= 1;
  $('zoom-in').disabled = L.z >= L.max;
}

function drawCells() {
  const parts = V.parts.filter((p) => filmed(p) && !underFold(p)), span = new Map(L.slots.map((s) => [s.id, [s.x, s.x + s.w]]));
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
    cell.title = [p.text, p.note, p.error ?? (p.stale && 'Out of date'), p.body].filter(Boolean).join('\n\n');
    cell.kinds = [p.kind, shut && 'shut', p.note && !p.job && 'busy', p.start === undefined && (p.inside ? 'untimed' : 'unmade')];
    set(u.fold, 'hidden', !p.parent || !inside.length);
    u.fold.setAttribute('aria-expanded', !shut);
    u.fold.setAttribute('aria-label', `${shut ? 'Unfold' : 'Fold'} ${p.text}`);
    set(u.name, 'textContent', p.text);
    fact(u.fact, p.job ? null : p.error ? 'bad' : p.stale ? 'stale' : null);
    gauge(u.gauge, jobOf(p), V.paused);
    tally(u.count, p, shut);
    // What is said about it sits in its own row, at the right.
    const said = V.parts.filter((c) => c.parent === p.id && c.direction), key = JSON.stringify(said.map((c) => [c.id, c.text, c.body, waitingOn(c)]));
    if (u.said.key !== key) {
      u.said.key = key;
      u.said.replaceChildren(...said.map((c) => {
        const count = el('b'), chip = el('button', { type: 'button', title: [c.text, c.body].filter(Boolean).join('\n\n'), onclick: (e) => { e.stopPropagation(); choose(c.id); $('words').focus(); } }, el('span', { textContent: c.text }), count);
        tally(count, c);
        return Object.assign(chip, { of: c.id });
      }));
    }
  }
  for (const [id, cell] of rows) if (!seen.has(id)) { cell.remove(); rows.delete(id); }

  // Sounds lie under everything, one lane below another where they overlap.
  const lanes = [], old = new Map([...$('parts').querySelectorAll('.sound')].map((n) => [n.of, n]));
  for (const p of V.parts.filter((p) => p.sound)) {
    const at = trail(p.id).reverse().filter((q) => !q.direction).map((q) => span.get(q.id)).find(Boolean);
    if (!at) continue;
    let lane = lanes.findIndex((end) => end <= at[0] + 0.5);
    if (lane < 0) lane = lanes.push(0) - 1;
    lanes[lane] = at[1];
    const bed = old.get(p.id) ?? Object.assign(el('div', { className: 'cell sound' }), { of: p.id });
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
  const u = (cell.ui = { fold: el('button', { type: 'button', className: 'fold' }), name: el('button', { type: 'button', className: 'name' }), fact: el('span', { className: 'fact' }), count: el('b'), said: el('span', { className: 'said' }), gauge: newGauge() });
  u.fold.innerHTML = CHEVRON;
  u.fold.onclick = (e) => { e.stopPropagation(); if (!folded.delete(id)) folded.add(id); keepPlace(() => remember('folded', [...folded])); };
  cell.append(el('span', { className: 'label' }, u.fold, u.name, u.fact, u.count), u.said, u.gauge);
  return cell;
}
const FACTS = { bad: [WRONG, 'Failed'], stale: [AGAIN, 'Out of date'] };
function fact(node, name) {
  set(node, 'hidden', !name);
  if (!name || node.name === name) return;
  node.name = name;
  node.className = `fact ${name}`;
  node.innerHTML = FACTS[name][0];
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', FACTS[name][1]);
}
/** A render that has not begun is an empty bar. */
const jobOf = (p) => (p?.job === 'rendering' ? p.progress : p?.job ? 0 : undefined);
/** The sound on a part, and which take of it to use. */
function soundLine(node, p) {
  const key = JSON.stringify([p.sound, p.text]);
  if (node.key === key) return;
  node.key = key;
  const { take, takes, stale } = p.sound;
  const sound = el('span'), old = el('span', { className: 'fact' });
  sound.innerHTML = SPEAKER;
  fact(old, stale ? 'stale' : null);
  const picks = el('span', { className: 'takes' }, ...takes.map((name, i) => { const button = el('button', { type: 'button', textContent: i + 1, title: name, ariaLabel: `Take ${i + 1}`, onclick: (e) => { e.stopPropagation(); if (i !== take) post('/take', { id: p.id, take: i }); } }); button.setAttribute('role', 'radio'); button.setAttribute('aria-checked', i === take); return button; }));
  picks.setAttribute('role', 'radiogroup');
  picks.setAttribute('aria-label', `Takes for ${p.text}`);
  node.title = [takes[take], stale && `Out of date: ${stale}`].filter(Boolean).join('\n\n');
  node.onclick = () => { choose(p.id); $('words').focus(); };
  node.replaceChildren(el('span', { className: 'label' }, sound, el('button', { type: 'button', className: 'name', textContent: p.direction ? p.text : takes[take] }), old), ...(takes.length > 1 ? [picks] : []));
}
function paintCells() {
  const here = T.total ? partAt(frame) : null, on = new Set(here ? trail(here.id).map((p) => p.id) : []);
  for (const [id, cell] of rows) set(cell, 'className', ['cell', ...cell.kinds, on.has(id) && 'on', aim.level === id && 'aimed'].filter(Boolean).join(' '));
  for (const n of $('parts').querySelectorAll('.sound, .said button')) n.classList.toggle('aimed', aim.level === n.of);
}

/** Pictures and times, only where the timeline is scrolled to: a long film has thousands. */
const tiles = new Map();
/** One that could not be made just now is tried again, not left broken. */
function picture(src) {
  let tries = 0;
  return el('img', { src, alt: '', draggable: false, onload() { this.style.visibility = ''; }, onerror() {
    this.style.visibility = 'hidden';
    if (tries++ < 4) setTimeout(() => { this.src = `${src}?${tries}`; }, 1000 * tries);
  } });
}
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
        tile(`${s.id} ${i} ${src}`, () => picture(src), s.x + i * w, w);
      }
    }
    const p = partOf(s.id);
    const slot = tile(`box ${s.id}`, () => Object.assign(el('div', {}, newGauge()), { of: s.id }), s.x, s.w);
    set(slot, 'className', ['slot', !s.frames && 'gap', s.fold && 'shut', p?.job && 'busy'].filter(Boolean).join(' '));
    gauge(slot.firstChild, jobOf(p), V.paused);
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
  const all = V.parts.filter((p) => p.parent && filmed(p) && kids(p).length);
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
  if (e.button || !T.total || (!e.shiftKey && e.target.closest('#marks button')) || e.clientY > box.top + strip.clientHeight + strip.clientTop) return; // a mark, or the scroll bar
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
/** The stretch of film the prompt is about, when it is about more than one frame. */
function drawRange() {
  if (aim.level === 'range' && aim.to > T.total - 1) aim.to = T.total - 1;
  const [from, to] = aimedAt() ?? [];
  $('range').hidden = from === undefined;
  if (from !== undefined) place($('range'), xOf(from), Math.max(2, xOf(to + 1) - xOf(from)));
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
    const m = el('button', { className: `${p.range ? 'over' : 'at'} ${p.state}`, title: p.text, ariaLabel: `Prompt: ${p.text}`, onclick: (e) => e.shiftKey || visit(p) });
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
  drawTarget();
  if (!fromPad) reveal(id);
}

// ------------------------------------------------------------------ writing a prompt

let aim = { level: 'frame' }; // 'frame', 'range' with from and to, or a part's id with `was`: the range it was widened from
let box = null, drawing = null;
const writing = () => $('words').value.trim() !== '';
/** The first and last frame of what the prompt is about, when it is more than one frame. */
function aimedAt() {
  if (!T.total) return null;
  if (aim.level === 'range') return [aim.from, aim.to];
  const part = partOf(aim.level), here = part?.direction ? trail(part.id).findLast((p) => p.start !== undefined) : part?.start !== undefined && part; // direction has no film of its own
  return here ? [here.start, here.end - 1] : null;
}
/** The parts all of a stretch is in, widest first. */
const shared = ({ from, to }) => { const end = trail(partAt(to).id); return trail(partAt(from).id).filter((p) => end.includes(p)); };

let targetKey = '';
/** What the prompt is about, out of everything it could be: this frame, or any part it is in, up to the whole video. */
function drawTarget() {
  if (!V) return;
  if (!['frame', 'range'].includes(aim.level) && !partOf(aim.level)) aim = { level: 'frame' };
  const part = partOf(aim.level === 'frame' && !T.total ? 'video' : aim.level), near = aim.level === 'range' ? aim : aim.was;
  const here = near ? shared(near) : T.total ? trail(partAt(frame)?.id) : [], wider = part && !here.includes(part) ? trail(part.id) : here;
  const closest = near ? `${clock(near.from)} to ${clock(near.to + 1)}` : `${box ? 'Area in frame' : 'Frame'} ${frame}`;
  $('box').hidden = !box || !!part;
  drawLook();
  const key = JSON.stringify([part?.id ?? aim.level, near, wider.map((p) => [p.id, p.text]), T.version]);
  if (key === targetKey) { // rebuilding under the pointer would swallow clicks
    const first = $('target').querySelector('.near');
    if (first) set(first, 'textContent', closest);
    return;
  }
  targetKey = key;
  const option = (name, on, to, className = '') => {
    const b = el('button', { type: 'button', className, textContent: name, title: name, onclick: () => { aim = to; drawTarget(); $('words').focus(); } });
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', on);
    return b;
  };
  $('target').replaceChildren(el('span', { textContent: 'About' }),
    ...(T.total ? [option(closest, !part, near ?? { level: 'frame' }, 'near')] : []),
    ...[...wider].reverse().map((p) => option(p.parent ? p.text : 'Whole video', p === part, { level: p.id, ...(near && { was: near }) })));
  drawRange();
  drawEnds();
  paintCells();
  pad.draw();
}

/** A picture of it beside the words: the frame on screen, or only the boxed area. */
function drawLook() {
  const canvas = $('look').firstElementChild, wide = video.videoWidth, high = video.videoHeight;
  if (canvas.hidden || !wide || !T.total) return;
  const from = box ? [box.x * wide, box.y * high, Math.max(1, box.w * wide), Math.max(1, box.h * high)] : [0, 0, wide, high];
  canvas.width = $('look').clientWidth * devicePixelRatio;
  canvas.height = $('look').clientHeight * devicePixelRatio;
  const fit = Math.min(canvas.width / from[2], canvas.height / from[3]), w = from[2] * fit, h = from[3] * fit;
  canvas.getContext('2d').drawImage(video, ...from, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}
/** For a stretch or a part, where it starts and where it ends. */
let endsTimer;
function drawEnds() {
  const ends = aimedAt(), [canvas, ...images] = $('look').children;
  $('look').hidden = !T.total || (!ends && !!partOf(aim.level));
  canvas.hidden = !!ends;
  for (const image of images) image.hidden = !ends;
  clearTimeout(endsTimer);
  if (!ends) return drawLook();
  endsTimer = setTimeout(() => ends.forEach((f, i) => { // not for every step of a drag
    const seg = segAt(f);
    if (seg) set(images[i], 'src', new URL(`/thumb/${seg.id}/${seg.ver}/${f - seg.start}.jpg`, location).href);
  }), images[0].src ? 120 : 0);
}

function showBox(next) {
  box = next;
  Object.assign($('box').style, { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` });
  drawTarget();
}
function clearBox() { if (!box) return; box = null; drawTarget(); }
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
    Object.assign(body, { node: shared(aim).at(-1).id, range: { from: inClip(aim.from), to: inClip(aim.to) } });
  } else body.node = aim.level === 'frame' ? 'video' : aim.level;
  const made = await post('/prompts', body);
  if (!made) return; // keep the words if it did not go through
  $('words').value = '';
  clearBox();
  aim = { level: 'frame' };
  drawTarget();
  landed = made.id;
  land();
  if (send) told(); else if (!specShows()) $('unsent').animate([{ scale: 1.7 }, { scale: 1 }], 350);
}
/** Show where the prompt you just wrote went. */
let landed = null;
function land() {
  const note = specShows() && notes.get(landed), page = $('page');
  if (!note?.isConnected) return;
  landed = null;
  note.classList.add('fresh');
  setTimeout(() => note.classList.remove('fresh'), 1500);
  const top = note.getBoundingClientRect().top - page.getBoundingClientRect().top;
  if (page.scrollHeight > page.clientHeight && (top < 20 || top + note.offsetHeight > page.clientHeight - 20)) page.scrollTop += top - page.clientHeight * 0.3;
}
/** What you send shows where it went. The one thing you could not see is that nobody is there to get it. */
const told = () => { if (!V.listening && !specShows()) toast('No agent is listening. Run /videospec.'); };
$('composer').onsubmit = (e) => { e.preventDefault(); submit(false); };
$('send').onclick = () => submit(true);
$('words').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(e.ctrlKey || e.metaKey); }
  if (e.key === 'Escape') { if (!writing()) { aim = { level: 'frame' }; drawTarget(); } $('words').blur(); }
};

// ------------------------------------------------------------------ the spec
// The file itself, open for writing. What you type is saved as you go and waits as a change until you
// send it, the same way a prompt does. The agent writes in the same file, and the two are merged.

let spec = null; // { text, at, read, settled }: the file as the server last said it is, see server.mjs
let sending = null, saving, fresh = { lines: new Set(), until: 0 };
let open = remembered('open', true);
const specShows = () => open || !V?.timeline.total; // with no video yet, the spec is the page
const pad = makePad($('pad'), { dress, typed: () => { pointAt(-1); clearTimeout(saving); saving = setTimeout(flush, 500); drawOutbox(); }, picked: pointAt, save: async (send) => { await flush(); if (send && spec.text !== spec.read) { await post('/send', { ids: [], spec: true }); told(); } } });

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
  paintNotes();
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
let pointed = -1; // the line the pencil is on: under the mouse, or clicked
function pointAt(i) { pointed = i; placeAsk(); }
$('page').addEventListener('pointermove', (e) => { const block = e.buttons ? null : e.target.closest?.('.ln'), i = block ? pad.indexOf(block) : -1; if (i >= 0 && i !== pointed) pointAt(i); });
/** Clicking in the spec is for editing it. Only the pencil aims a prompt at a line. */
function placeAsk() {
  const block = V && spec && pad.lines[pointed]?.trim() && partAtLine(pointed) && pad.block(pointed);
  $('ask').hidden = !block;
  if (block) $('ask').style.top = `${block.offsetTop + $('pad').offsetTop}px`;
}
$('ask').innerHTML = PENCIL;
$('ask').onclick = () => { const p = partAtLine(pointed); if (p) choose(p.id, true); $('words').focus(); };
/** Bring a part's line into view. */
function reveal(id) {
  const p = V && spec && partOf(id);
  const block = specShows() && p && pad.block(toScreen()(p.line)), page = $('page');
  if (!block || page.scrollHeight <= page.clientHeight) return;
  const top = block.offsetTop + $('pad').offsetTop;
  if (top < page.scrollTop + 20 || top + block.offsetHeight > page.scrollTop + page.clientHeight - 60) page.scrollTop = top - page.clientHeight * 0.3;
}

// ---- prompts, under the line they are about
const changesList = (changes) => el('div', { className: 'changes' }, ...changes.map((c) => el(c.sign === '-' ? 'del' : 'ins', { textContent: c.text.trim() })));
const island = (tag, name, ...kids) => { const n = el(tag, { className: name }, ...kids); n.contentEditable = 'false'; return n; };
function whereOf(p) {
  const s = spot(p), part = partOf(p.node), image = p.still ?? part?.thumb, open = p.state === 'sent' || p.state === 'seen';
  const what = p.range ? `${clock(s ? s.start : p.range.from.global)} to ${clock(s ? s.end : p.range.to.global + 1)}`
    : p.frame ? `Frame ${s ? s.start : p.frame.global}`
    : !part ? 'No longer in the spec' : part.direction ? part.reach[0].toUpperCase() + part.reach.slice(1) : !part.parent ? 'Whole video' : s ? `${brief(s.start)} to ${brief(s.end)}` : 'Not made yet';
  const where = el('button', { className: 'where', type: 'button', onclick: () => visit(p) }, image || open ? el('span', { className: 'shot' }, image ? el('img', { src: image, alt: '' }) : null, newGauge()) : null, el('strong', { textContent: what }));
  if (open) where.firstChild.insertAdjacentHTML('beforeend', CLOCK);
  return where;
}
/** What is happening to a prompt you sent, shown on its picture and only as far as it is known. */
function progressOf(p) {
  const over = trail(p.node), made = over.find((q) => q.job === 'rendering'); // work on a part covers what is in it, not what it is in
  if (p.state === 'seen' && made) return [made.progress, `${V.paused ? 'Paused' : 'Rendering'}${made.progress === null ? '' : `, ${Math.round(made.progress * 100)}%`}`, V.paused];
  if (p.state === 'sent' || !V.listening) return [undefined, 'Waiting for an agent'];
  const note = p.note ?? over.findLast((q) => q.note)?.note;
  return note ? [null, note] : [0, 'Picked up'];
}
function paintNotes() {
  for (const p of V.prompts) {
    const shot = p.state !== 'draft' && notes.get(p.id)?.querySelector('.shot');
    if (!shot) continue;
    const [far, words, still] = progressOf(p);
    gauge(shot.querySelector('.gauge'), far, still);
    shot.classList.toggle('waiting', far === undefined);
    set(shot.parentNode, 'title', words);
    if (shot.parentNode.ariaDescription !== words) shot.parentNode.ariaDescription = words;
  }
}
function noteFor(p) {
  const key = JSON.stringify([p.state, p.state === 'draft' ? '' : p.text, spot(p), p.still ? '' : partOf(p.node)?.thumb]), had = notes.get(p.id);
  if (had?.key === key) return had;
  const note = island('div', `note ${p.state}`, whereOf(p));
  const button = (props, svg) => { const b = el('button', { type: 'button', ...props }); if (svg) b.innerHTML = svg; return b; };
  note.key = key;
  if (p.state === 'draft') {
    const words = el('textarea', { value: p.text, rows: 1, ariaLabel: 'Prompt text' });
    words.onchange = () => (words.value.trim() ? post(`/prompts/${p.id}`, { text: words.value }, 'PATCH') : (words.value = p.text));
    note.append(button({ className: 'bare icon', title: 'Delete', ariaLabel: 'Delete', onclick: () => post(`/prompts/${p.id}`, {}, 'DELETE') }, BIN),
      el('div', { className: 'row' }, words, button({ textContent: 'Send', onclick: async () => { if (await post('/send', { ids: [p.id] })) told(); } })));
  } else note.append(el('p', { textContent: p.text }));
  notes.set(p.id, note);
  return note;
}
const brief = (f) => clock(f).replace(/\.00$/, '');
/** Finished prompts of a line fold into one row, so they never bury the spec. */
function pileFor(node, list) {
  const key = JSON.stringify(list.map((p) => [p.id, p.reply, p.spec, spot(p)])), had = piles.get(node);
  if (had?.key === key) return had;
  const latest = [...list].sort((x, y) => y.doneAt - x.doneAt), more = list.length - 1;
  const title = el('summary', {}, el('span', { textContent: latest[0].reply || latest[0].text }), ...(more ? [el('small', { textContent: `+${more}` })] : []));
  title.insertAdjacentHTML('afterbegin', CHECK);
  const pile = island('details', 'note done', title, ...latest.map((p) => el('div', {}, whereOf(p), el('p', { className: 'asked', textContent: p.text }), p.reply ? el('p', { textContent: p.reply }) : '',
    ...(p.spec?.length ? [changesList(p.spec)] : []),
    el('div', { className: 'row' }, el('button', { className: 'bare', type: 'button', textContent: 'Clear', onclick: () => post(`/prompts/${p.id}`, {}, 'DELETE') })))));
  pile.open = had?.open ?? false;
  pile.key = key;
  piles.set(node, pile);
  return pile;
}
function visit(p) {
  const s = spot(p);
  following = true;
  if (!p.frame && !p.range && partOf(p.node)) { clearBox(); return choose(p.node); }
  if (!s) return toast('That part is not in the video.');
  aim = { level: 'frame' };
  goto(s.start);
  clearBox();
  if (p.range) choosing(s.start, s.end - 1); else drawTarget();
  if (p.region) showBox(p.region); // what it was about, and what the next prompt is about unless you move on
}

// ---- what is waiting to go to the agent
function drawOutbox() {
  if (!V || !spec) return;
  const changes = (from, to) => { const was = from.split('\n'); return V.specSent ? 0 : hunks(from, to).filter((h) => [...h.lines, ...was.slice(h.at, h.end)].some((l) => l.trim())).length; };
  const edits = changes(spec.settled, pad.text), outside = changes(spec.read, spec.settled);
  const drafts = V.prompts.filter((p) => p.state === 'draft').length, count = edits + outside + drafts;
  const queued = V.listening ? 0 : V.prompts.filter((p) => p.state === 'sent').length + (V.specSent ? 1 : 0); // sent, and nobody there to get it
  const some = (n, one) => (n ? [`${n} ${one}${n > 1 ? 's' : ''}`] : []);
  $('outbox').hidden = !count && !queued;
  $('outbox').classList.toggle('waiting', !count);
  $('outbox-what').textContent = count ? `${[...some(edits, 'edit'), ...some(outside, 'outside change'), ...some(drafts, 'prompt')].join(', ')}` : 'Run /videospec';
  $('undo-edits').hidden = !edits;
  $('send-all').hidden = !count;
  $('send-all').textContent = count > 1 ? 'Send all' : 'Send';
  const yours = edits + drafts;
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

const KINDS = {
  mp4: ['MP4', 'Plays everywhere'],
  h265: ['H.265', 'Smaller, for newer devices'],
  webm: ['WebM', 'For websites'],
  mov: ['ProRes', 'For editing'],
  gif: ['GIF', 'Loops, no sound'],
  png: ['PNG', 'A folder of frames'],
};
const LEVELS = { best: 'Best', balanced: 'Balanced', small: 'Small', under: 'Max size' };
const want = { scope: 'video', format: 'mp4', fps: null, quality: 'best', sound: true }; // as you left it, until the page is reloaded
const radio = (name, value, text, checked, onchange) => el('label', { title: text }, el('input', { type: 'radio', name, value, checked, onchange }), text);
const picked = (name) => Number(document.querySelector(`[name=${name}]:checked`).value);
const choices = (id, name, values, now, text = String) => $(id).replaceChildren($(id).firstElementChild, ...[...new Set([...values, now])].sort((x, y) => x - y).map((v) => radio(name, v, text(v), v === now)));
const sizes = (id, name, values, now) => choices(id, name, values, now, (h) => (h === 2160 ? '4K' : `${h}p`));
/** Seconds or minutes:seconds, as a frame. */
const frameOf = (text) => { const s = text.trim().split(':').reduce((n, part) => n * 60 + Number(part || NaN), 0); return Number.isFinite(s) ? Math.max(0, Math.min(T.total, Math.round(s * V.fps))) : null; };
let stretch = null; // [from, to) for "part of it"
function options() {
  const part = want.scope !== 'span' && partOf(want.scope), [from, to] = part ? [part.start, part.end] : stretch, fps = want.fps ?? V.fps, plain = ['gif', 'png'].includes(want.format);
  return { height: picked('height'), fps, format: want.format, ...(part && !part.inside ? { id: part.id } : { from, to }), frames: Math.round((to * fps) / V.fps) - Math.round((from * fps) / V.fps),
    ...(want.format === 'png' ? {} : want.quality === 'under' ? { under: Number($('megabytes').value) } : { quality: want.quality }), sound: want.sound || plain };
}
/** Show only the choices that mean something for this file, and what will come out. */
function drawOptions() {
  if (!T.total) return;
  if (want.format === 'gif' && (want.fps ?? V.fps) > 50) { want.fps = V.fps > 50 ? 30 : V.fps; document.querySelector(`[name=rate][value="${want.fps}"]`).checked = true; }
  if (want.quality === 'under' && ['gif', 'mov'].includes(want.format)) { want.quality = 'best'; document.querySelector('[name=quality][value=best]').checked = true; }
  for (const input of document.querySelectorAll('[name=rate]')) input.parentNode.hidden = want.format === 'gif' && Number(input.value) > 50;
  document.querySelector('[name=quality][value=under]').parentNode.hidden = ['gif', 'mov'].includes(want.format);
  $('span').hidden = want.scope !== 'span';
  $('qualities').hidden = want.format === 'png';
  $('under').hidden = want.quality !== 'under' || want.format === 'png';
  $('hearing').hidden = !V.timeline.audio || want.format === 'gif';
  $('kind-note').textContent = KINDS[want.format][1];
  $('span-from').value = clock(stretch[0]);
  $('span-to').value = clock(stretch[1]);
  const o = options(), k = o.height / Math.min(...V.size), [w, h] = V.size.map((n) => Math.round((n * k) / 2) * 2), s = o.frames / o.fps;
  const changing = V.parts.some((p) => p.stale || p.sound?.stale);
  $('render-note').textContent = `${w} × ${h}, ${s < 60 ? `${Number(s.toFixed(2))} s` : clock((o.frames * V.fps) / o.fps).split('.')[0]}, ${o.frames.toLocaleString()} frames`;
  $('render-old').hidden = !changing;
  $('start-render').disabled = !(o.frames > 0) || ('under' in o && !(o.under > 0));
}
$('open-render').onclick = () => {
  if (!T.total) return;
  const here = trail(partAt(frame)?.id).filter((p) => p.parent && p.start !== undefined), near = aim.level === 'range' ? aim : aim.was, one = partAt(frame);
  stretch = near ? [near.from, near.to + 1] : [one.start, one.end];
  want.scope = near ? 'span' : 'video'; // you have just chosen it, so that is likely what you want
  want.fps ??= V.fps;
  const list = (id, name, entries, now, then) => $(id).replaceChildren($(id).firstElementChild, ...entries.map(([value, text]) => radio(name, value, text, value === now, () => { then(value); drawOptions(); })));
  list('scope', 'scope', [['video', 'Whole video'], ...here.map((p) => [p.id, p.text]), ['span', 'Time range']], want.scope, (v) => { want.scope = v; });
  list('kinds', 'kind', V.formats.map((f) => [f, KINDS[f][0]]), want.format, (v) => { want.format = v; });
  list('rates', 'rate', [...new Set([12, 24, 30, 60, V.fps])].sort((x, y) => x - y).map((n) => [n, String(n)]), want.fps, (v) => { want.fps = v; });
  list('qualities', 'quality', Object.entries(LEVELS), want.quality, (v) => { want.quality = v; });
  list('hearing', 'hearing', [[true, 'On'], [false, 'Off']], want.sound, (v) => { want.sound = v; });
  sizes('heights', 'height', [480, 720, 1080, 1440, 2160], V.full);
  drawOptions();
  $('render-dialog').showModal();
};
$('heights').onchange = drawOptions;
$('megabytes').oninput = drawOptions;
for (const [i, id] of ['span-from', 'span-to'].entries()) {
  $(id).onfocus = () => $(id).select();
  $(id).onchange = () => { const f = frameOf($(id).value); if (f !== null) stretch[i] = f; if (stretch[0] >= stretch[1]) stretch[1 - i] = i ? Math.max(0, f - 1) : Math.min(T.total, f + 1); if (stretch[0] >= stretch[1]) stretch[0] = stretch[1] - 1; drawOptions(); };
}
$('render-dialog').onkeydown = (e) => { if (e.key === 'Enter' && e.target.matches('#span input, #megabytes')) { e.preventDefault(); e.target.blur(); } }; // not Close, the first button
$('render-dialog').onclose = () => {
  if ($('render-dialog').returnValue === 'go') { const { frames, ...o } = options(); asked = true; askedAfter = V.final?.stamp; post('/final', o).then((ok) => { asked &&= !!ok; }); }
  $('render-dialog').returnValue = '';
};

let asked = false, askedAfter; // this page is waiting to show a render, and which one was there before
let asking = null; // the frame this page just asked for, until the server has it
let shown = 'final'; // which one is open: the video ('final') or the one frame ('frame')
const percent = (f) => (f.progress ? `, ${Math.round(f.progress * 100)}%` : '');
const busyTyping = () => (document.activeElement === $('words') && writing()) || $('spec').contains(document.activeElement) || !!document.querySelector('dialog[open]');
function drawFinal() {
  const { final } = V, view = $('render-view');
  $('open-render').disabled = final?.state === 'rendering' || !V.timeline.total;
  $('render-frame').disabled = !V.timeline.total;
  if (asked && final && final.state !== 'rendering' && final.stamp !== askedAfter) {
    asked = false;
    if (final.state === 'done' && !busyTyping()) showRender('final');
  }
  for (const place of $('final').children) {
    const what = place.dataset.of, f = V[what], going = f?.state === 'rendering', [word, short] = what === 'frame' ? ['Frame', f?.title] : ['Render', 'Render'];
    const shows = !f || (going && view.open && shown === what) ? '' : `${f.state} ${f.stamp ?? ''} ${f.title} ${f.height}`, name = f && `${f.title}, ${f.height}p`;
    if (place.shows !== shows) { // not for every step, or it would swallow the click on Cancel
      place.shows = shows;
      const cancel = el('button', { className: 'bare icon', title: `Cancel ${word.toLowerCase()}`, ariaLabel: `Cancel ${word.toLowerCase()}`, onclick: () => post('/cancel', { what }) });
      cancel.innerHTML = CROSS;
      place.replaceChildren(...(!shows ? [] : going ? [short, newGauge(), cancel]
        : [el('button', { className: f.state === 'failed' ? 'bad' : '', textContent: f.state === 'failed' ? `${word} failed` : `View ${word.toLowerCase()}`, title: f.error ?? name, onclick: () => showRender(what) })]));
    }
    if (shows && going) { gauge(place.children[0], farOf(f), stillOf(what)); place.title = `${stillOf(what) ? 'Paused' : f.waiting ? 'Waiting' : 'Rendering'}: ${name}${percent(f)}`; } else place.title = '';
  }
  if (view.open) drawRender();
  drawQueue();
}

// ---- what is rendering, and what waits for its turn
const farOf = (f) => (f.waiting ? 0 : f.progress);
/** Paused with everything else. A frame you ask for after that is still made. */
const stillOf = (what) => V.paused && (what !== 'frame' || !!V.frame?.held);
const queued = new Map();
function drawQueue() {
  $('open-queue').hidden = !V.queue;
  if (!V.queue) return;
  const items = V.queue.map(({ of, id }) => {
    const p = of === 'clip' ? partOf(id) : V[of], going = of === 'clip' ? p?.job === 'rendering' : !p.waiting;
    return { key: `${of} ${id ?? ''}`, name: of === 'clip' ? p?.text ?? id : `${p.title}, ${p.height}p`, going, far: p?.progress, still: stillOf(of) };
  });
  const making = items.filter((i) => i.going).length, waiting = items.length - making, state = V.paused ? 'paused' : '';
  if ($('open-queue').dataset.state !== `${state}${items.length}`) {
    $('open-queue').dataset.state = `${state}${items.length}`;
    $('open-queue').innerHTML = V.paused ? HELD : LINES;
    if (items.length) $('open-queue').append(el('span', { textContent: items.length }));
  }
  set($('open-queue'), 'title', V.paused ? 'Rendering is paused' : items.length ? [making && `${making} rendering`, waiting && `${waiting} waiting`].filter(Boolean).join(', ') : 'Nothing rendering');
  if (!$('queue').matches(':popover-open')) return;
  set($('queue-title'), 'textContent', V.paused ? 'Paused' : 'Renders');
  if ($('pause').dataset.on !== String(V.paused)) { $('pause').dataset.on = V.paused; $('pause').innerHTML = V.paused ? GO : HELD; $('pause').append(V.paused ? 'Resume' : 'Pause all'); }
  $('idle').hidden = items.length > 0;
  for (const [key, row] of queued) if (!items.some((i) => i.key === key)) { row.remove(); queued.delete(key); }
  items.forEach((i, at) => {
    let row = queued.get(i.key);
    if (!row) { queued.set(i.key, (row = el('li', {}, el('span', { className: 'name' }), el('span', { className: 'far' }), newGauge()))); row.children[1].innerHTML = CLOCK; }
    if ($('queued').children[at] !== row) $('queued').insertBefore(row, $('queued').children[at] ?? null);
    const [name, far, bar] = row.children, words = i.going ? (i.far ? `${Math.round(i.far * 100)}%` : '') : null;
    set(name, 'textContent', i.name);
    if (words === null) { if (!far.firstElementChild) far.innerHTML = CLOCK; far.title = 'Waiting'; } else { if (far.textContent !== words || far.firstElementChild) far.textContent = words; far.title = ''; }
    row.classList.toggle('waiting', !i.going);
    gauge(bar, i.going ? i.far : undefined, i.still);
  });
}
$('queue').onbeforetoggle = (e) => {
  if (e.newState !== 'open') return;
  const at = $('open-queue').getBoundingClientRect();
  $('queue').style.top = `${at.bottom + 6}px`;
  $('queue').style.right = `${Math.max(8, Math.min(document.documentElement.clientWidth - at.right, document.documentElement.clientWidth - 308))}px`;
};
$('queue').ontoggle = drawQueue;
$('pause').onclick = async () => { $('pause').disabled = true; await post('/pause', { on: !V.paused }); $('pause').disabled = false; };

$('render-frame').onclick = async () => {
  if (!T.total) return;
  pause();
  const size = V.size[0] > V.size[1] ? { width: Math.round((V.full * V.size[0]) / V.size[1]), height: V.full } : { width: V.full, height: Math.round((V.full * V.size[1]) / V.size[0]) };
  const was = V.frame;
  if (was?.state === 'rendering' && was.frame === frame && was.height === V.full && was.version === T.version) return showRender('frame'); // on its way already
  V.frame = asking = { state: 'rendering', progress: null, title: `Frame ${frame}`, frame, height: V.full, size, version: T.version };
  showRender('frame');
  const mine = asking, ok = await post('/frame', { height: V.full, ...inClip(frame) });
  if (asking === mine) asking = null;
  if (!ok) { V.frame = was; $('render-view').close(); }
};

/** Files a browser has no way to show. */
const UNSEEN = { mov: 'ProRes does not play in a browser', png: 'Saved as a folder of images' };
const weight = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(2)} GB`);
/** Renders open over the page, so it is plain that this is the finished picture and not the preview. */
function showRender(what) {
  pause();
  shown = what;
  const before = $('render-before');
  [before.width, before.height] = [video.videoWidth || 16, video.videoHeight || 9];
  if (V[shown].state === 'rendering' || UNSEEN[V[shown].format]) before.getContext('2d').drawImage(video, 0, 0);
  if (!$('render-view').open) $('render-view').showModal();
  drawRender();
}
function drawRender() {
  const f = V[shown], view = $('render-view');
  if (!f) return view.close(); // cancelled
  const still = f.frame !== undefined, done = f.state === 'done', unseen = done && UNSEEN[f.format], image = $('render-image'), film = $('render-video');
  view.style.setProperty('--of', f.size ? f.size.width / f.size.height : V.size[0] / V.size[1]);
  set($('render-name'), 'textContent', f.state === 'failed' ? 'Render failed' : `Render: ${f.title}`);
  set($('render-file'), 'textContent', done ? [f.size && `${f.size.width} × ${f.size.height}`, f.frames && `${f.size.fps} fps`, f.bytes && weight(f.bytes), f.file, f.small?.length && `scaled up: ${f.small.map((id) => partOf(id)?.text ?? id).join(', ')}`].filter(Boolean).join(', ') : `${f.height}p${percent(f)}`);
  $('render-reveal').hidden = !done;
  $('render-file').title = f.path ?? '';
  $('render-cancel').hidden = f.state !== 'rendering';
  $('render-before').hidden = done && !still && !unseen; // under a frame until it has loaded
  set($('render-wait'), 'textContent', unseen || (f.state === 'failed' ? f.error : f.whole && !done ? `This part only renders whole: ${f.whole} frames` : ''));
  $('render-wait').hidden = !$('render-wait').textContent;
  gauge($('render-bar'), f.state === 'rendering' ? farOf(f) : undefined, stillOf(shown));
  const src = done && !unseen ? `/renders/${encodeURIComponent(f.file)}?${f.stamp}` : null, [on, off] = still || f.format === 'gif' ? [image, film] : [film, image];
  off.hidden = true;
  off.removeAttribute('src');
  if (!src) { on.hidden = true; on.removeAttribute('src'); return; }
  if (on.getAttribute('src') === src) return;
  on.hidden = false;
  on.src = src;
  $('render-stage').classList.remove('close');
  on.onerror = async () => {
    const there = (await fetch(src, { method: 'HEAD' }).catch(() => null))?.ok;
    if (on.getAttribute('src') !== src) return;
    on.hidden = true;
    $('render-wait').hidden = false;
    $('render-wait').textContent = there ? 'This browser cannot play it' : 'The file is gone';
  };
  if (on === film) { film.muted = muted; film.focus(); film.play().catch(() => {}); }
}
$('render-close').onclick = () => $('render-view').close();
$('render-cancel').onclick = () => post('/cancel', { what: shown });
$('render-reveal').onclick = () => post('/reveal', { what: shown });
$('render-view').addEventListener('click', (e) => { if (e.target === $('render-view')) $('render-view').close(); }); // outside it
$('render-view').onclose = () => {
  const film = $('render-video'), f = V[shown], at = film.currentTime;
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
  $('speed').value = s;
}
$('speed').append(...SPEEDS.map((s) => el('option', { value: s, textContent: `${s}×` })));
$('speed').onchange = () => { setSpeed(Number($('speed').value)); $('speed').blur(); }; // so space plays again
setSpeed(1);
$('sound').onclick = () => { muted = !muted; a.muted = b.muted = muted; $('sound').classList.toggle('off', muted); $('sound').setAttribute('aria-label', muted ? 'Unmute' : 'Mute'); };

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setOpen(!open); return; }
  if (e.target.matches('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
  const step = e.shiftKey ? 10 : 1;
  if (e.key === 'ArrowLeft') stepTo(frame - step);
  else if (e.key === 'ArrowRight') stepTo(frame + step);
  else if (e.key === ' ' && !e.target.matches('button, summary')) $('play').onclick();
  else if (e.key === '+' || e.key === '=') zoomBy(1.6);
  else if (e.key === '-') zoomBy(1 / 1.6);
  else if (e.key === 'Escape') { aim = { level: 'frame' }; clearBox(); drawTarget(); }
  else return;
  e.preventDefault();
});
new ResizeObserver(() => { if (V) drawTimeline(); }).observe($('strip'));

// ------------------------------------------------------------------ live

/** Whether anyone is there to get what you send, right now. */
function drawAgent(state, words, title) { $('agent').dataset.state = state; set($('agent'), 'textContent', words); $('agent').title = title; }
function draw() {
  document.title = V.title;
  document.documentElement.style.setProperty('--shape', `${V.size[0]} / ${V.size[1]}`);
  document.documentElement.style.setProperty('--ratio', V.size[0] / V.size[1]);
  $('title').textContent = V.title;
  document.body.classList.toggle('no-video', !V.timeline.total);
  document.body.classList.toggle('no-timeline', !V.timeline.total && !V.parts.some((p) => filmed(p) && (p.parent || p.job || p.error)));
  const doing = V.parts.filter((p) => p.note);
  if (V.listening) drawAgent('here', 'Agent', ['Listening', ...[...doing, ...V.prompts.filter((p) => p.note)].map((p) => `${p.text}: ${p.note}`)].join('\n')); else drawAgent('away', V.timeline.total ? 'No agent' : 'No agent, run /videospec', 'Run /videospec');
  $('sound').hidden = !V.timeline.audio;
  $('open-settings').hidden = false;
  $('render-frame').hidden = !V.timeline.total;
  drawFinal();
  if (V.timeline.version !== T.version && V.timeline.version !== draw.asked) { draw.asked = V.timeline.version; load(V.timeline); }
  settle();
  drawPlayer();
  drawTimeline();
  pad.draw();
  land();
  drawOutbox();
}
setOpen(open);
const live = new EventSource('/events');
live.addEventListener('state', (e) => { V = JSON.parse(e.data); if (asking) V.frame = asking; draw(); });
live.addEventListener('spec', (e) => { const next = JSON.parse(e.data); if (sending) { later = next; if (next.text === spec.text) spec.read = next.read; } else arrive(next); });
live.addEventListener('progress', (e) => {
  const { id, progress } = JSON.parse(e.data);
  const p = V && partOf(id), cell = rows.get(id);
  if (!p?.job) return;
  Object.assign(p, { job: 'rendering', progress });
  if (cell) gauge(cell.ui.gauge, progress, V.paused);
  for (const t of tiles.values()) if (t.of === id) gauge(t.firstChild, progress, V.paused);
  paintNotes();
  drawQueue();
});
for (const what of ['final', 'frame']) live.addEventListener(what, (e) => { if (V && !(what === 'frame' && asking)) { V[what] = JSON.parse(e.data); drawFinal(); } });
live.onerror = () => drawAgent('lost', 'Offline', 'The videospec server is not running');
