import { hunks, merge, wordDiff } from '/lines.js';
import { makePad } from '/pad.js';
import { fly, closeup, stills, page } from '/fly.js';
import { toCome } from '/end.js';
import { gridMenu } from '/grid.js';
import { menu, words, inShort, lasts, progressOf, without } from '/queue.js';
import { FACES, TICK, WORDS, inBrief, nextNote, ordered, says, stacks, tally } from '/notes.js';
import { BUTTONS, step, stepKey } from '/steps.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };
const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };
const SPEAKER = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6v4h2.5l3.5 3V3L5 6zM11 5.5q2 2.5 0 5"/></svg>';
const PENCIL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 13.5l.8-3L10.5 3.3a1.5 1.5 0 012.2 2.2L5.5 12.7z"/></svg>';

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
  flight?.end();
  if (!keepPlaying) pause();
  setFrame(clamp(f));
  seekTo = frame;
  if (!video.seeking) { video.currentTime = mid(seekTo); seekTo = null; }
}
function play() {
  if (!T.total) return;
  flight?.end();
  grid.close();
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
/** Stop at the end, unless the film goes on after it with a part that is not made yet. */
const settle = () => { if (wantPlay && T.total && frame >= T.total - 1 && T.version === V.timeline.version && !toCome(V.parts, T.segs)) wantPlay = false; };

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
    still?.hide(); // it shows the frame before
    grid.close();
    if (aim.level !== 'range' && !writing()) aim = { level: 'frame' };
  }
  frame = f;
  if (wantPlay && aim.level === 'range' && f >= aim.to) pause(); // playing a timespan stops at its end
  drawPosition();
}

// ------------------------------------------------------------------ drawing the player

function drawPlayer() {
  drawTarget();
  drawEye();
  document.body.classList.toggle('playing-now', wantPlay);
  document.body.classList.toggle('paused', !wantPlay);
  $('play').setAttribute('aria-label', wantPlay ? 'Pause' : 'Play');
  const empty = $('empty');
  const next = wantPlay && T.total && frame >= T.total - 1 ? toCome(V.parts, T.segs) : null, atEnd = !!next;
  empty.hidden = !!T.total && !atEnd;
  empty.classList.toggle('over', !!T.total);
  set(empty, 'textContent', atEnd ? `The next part is ${next.job || next.note ? 'still being made' : 'not made yet'}. This carries on when it is ready.`
    : V?.agent === 'away' ? 'Nothing rendered yet. Run /videospec in your agent to start building.' : 'Nothing rendered yet. Parts show up here as the agent finishes them.');
}

/** Over the picture, when asked for with the I key: how good the frame on screen is, and what it was rendered with. */
let showMade = remembered('made', false), madeKey;
const NAMES = { 1: 'Rough', 2: 'Draft', 3: 'Smooth', 4: 'Full look' };
function drawMade() {
  const seg = showMade && T.total ? segAt(frame) : null, p = seg && partOf(seg.id), m = p?.made;
  set($('made'), 'hidden', !m);
  if (!m) return;
  const row = V.queue.find((r) => r.key === `part:${p.id}`), local = frame - seg.start, slow = m.fps && m.fps < V.fps, own = slow ? Math.floor((local * m.fps) / V.fps + 1e-6) : local, next = m.sharpening, after = m.next ?? m.pass + 1, name = (n) => (n === m.of && n < 4 ? 'Full preview' : NAMES[n]);
  const rows = [
    ['Quality', m.file ? `A finished file, ${m.file}` : m.pass ? `${name(m.pass)}, step ${m.pass} of ${m.of}` : 'Full preview'],
    m.width && ['Rendered at', `${m.width} × ${m.height}${m.fps ? `, ${Math.round(m.fps * 100) / 100} frames a second` : ''}`],
    eye?.shot?.state === 'done' && ['This frame', eyeSays(eye.shot)],
    sharp && ['This frame', `Drawn anew at ${sharp.width} × ${sharp.height}, ${sharp.samples} of ${sharp.of} samples a pixel`],
    slow && !sharp && ['This frame', `Drawing ${own + 1}, shown for ${Math.ceil(((own + 1) * V.fps) / m.fps - 1e-6) - Math.ceil((own * V.fps) / m.fps - 1e-6)} frames`],
    ...(m.settings ?? []).map((s) => { const at = s.indexOf(':'); return at > 0 ? [s.slice(0, at), s.slice(at + 1).trim()] : ['', s]; }),
    m.at && ['Rendered', `${new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${m.took ? `, took ${lasts(m.took)}` : ''}`],
    ['Next', p.stale ? 'Out of date, it waits for the agent' : next ? `${name(after)}: ${row ? words(row, V.paused).replace(/^./, (c) => c.toLowerCase()) : going(next)}` : m.enough ? 'Nothing, you stopped it' : m.pass < m.of ? `${name(after)}: waiting` : 'Nothing, this is as good as the preview gets'],
  ].filter(Boolean), title = `${p.text}, frame ${local} of ${seg.frames}`, key = JSON.stringify([title, rows]);
  if (key === madeKey) return;
  madeKey = key;
  $('made').replaceChildren(el('p', { textContent: title }), el('dl', {}, ...rows.flatMap(([a, b]) => [el('dt', { textContent: a }), el('dd', { textContent: b })])));
}

/** The part on screen can be flown through when its command knows how. */
let flight = null;
const canFly = () => { const s = T.total && segAt(frame); return !!(s && partOf(s.id)?.made?.flies); };
function drawFly() { set($('fly'), 'hidden', !canFly() && !flight); set($('fly').lastElementChild, 'textContent', flight ? 'Stop flying' : 'Fly through'); $('fly').classList.toggle('on', !!flight); }
$('fly').onclick = () => {
  $('fly').blur(); // or space would press it again
  if (flight) return flight.end();
  if (!canFly()) return;
  pause();
  clearBox();
  closeEye();
  grid.close();
  flight = fly({ screen: $('screen'), at: inClip(frame), ended: (why) => { flight = null; drawFly(); if (why) toast(why); } });
  drawFly();
};

/** While the video is paused, the frame on screen gets as good as a finished one by itself. */
let sharp = null, still = null, rested = '';
const sharpened = () => (still ??= stills({ screen: $('screen'), changed: (now) => { sharp = now; drawMade(); drawRough(); } }));
setInterval(() => {
  const seg = V && T.total && !wantPlay && !flight && !large && !eye && !grid.isOpen() && !V.paused && document.visibilityState === 'visible' ? segAt(frame) : null, p = seg && partOf(seg.id), ok = p?.made?.flies && !p.made.file && !p.note && !p.stale && (!p.job || p.made.sharpening);
  const now = ok ? `${seg.id} ${frame - seg.start}` : '';
  if (now && now === rested) sharpened().show({ clip: seg.id, local: frame - seg.start, from: p.made.pass > 1 ? 12 : 4 });
  else if (still && !eye) { if (large || flight) still.end(); else still.hide(); }
  rested = now;
}, 500);

// The eye: the frame on screen, all of it, at full quality in place of the preview. It gives way as soon as you play or move on,
// but goes on in the queue, so that it is there when you come back. Clicked again, or with Escape, it stops.
let eye = null, eyeTimer; // { clip, local, shot }, where `shot` is what the server says of it
const nowOn = () => { const s = T.total && segAt(frame); return s ? { clip: s.id, local: frame - s.start } : null; };
const eyeSays = ({ plain, size, off }) => `${plain ? 'From the clip' : 'Full quality'}, ${size.width} × ${size.height}${without(off)}`;
async function openEye() {
  const at = nowOn();
  if (!at) return;
  pause();
  flight?.end();
  grid.close();
  large?.end();
  still?.end(true); // its scene makes room, its picture stays until there is a better one
  const mine = (eye = { ...at, shot: null });
  drawEye();
  if (saved) { await saved; if (eye !== mine) return; }
  const shot = await post('/frame', at);
  if (!shot) { if (eye === mine) closeEye(); return; }
  mine.shot = shot;
  if (eye === mine) drawEye(); else if (mine.unwanted) stopShot(shot);
}
const stopShot = (shot) => { if (shot.state === 'rendering') fetch('/queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: `shot:${shot.key}`, do: 'stop' }) }).catch(() => {}); };
/** `unwanted` when the human does not want it any more, and did not only move on. */
function closeEye(unwanted = false) {
  if (!eye) return;
  const was = eye;
  eye = null;
  was.unwanted = unwanted;
  if (unwanted && was.shot) stopShot(was.shot);
  drawEye();
}
/** Ask how it stands when its end was missed. */
async function catchUp() {
  grid.catchUp();
  const mine = large;
  if (mine?.shot?.state === 'rendering' && !V.shots.some((s) => s.key === mine.shot.key)) askArea(mine);
  const at = eye;
  if (at?.shot?.state !== 'rendering' || V.shots.some((s) => s.key === at.shot.key)) return;
  const shot = await post('/frame', { clip: at.clip, local: at.local });
  if (shot && eye === at) { at.shot = shot; drawEye(); }
}
function hearShot(shot) {
  grid.hear(shot);
  if (large?.shot?.key === shot.key && large.shot.state !== 'done') { large.shot = { ...large.shot, ...shot }; drawLarge(); }
  if (eye?.shot?.key !== shot.key) return;
  if (shot.state === 'gone') return closeEye();
  if (shot.state === 'failed') { closeEye(); toast(`This frame could not be drawn. ${shot.error}`); return; }
  eye.shot = shot;
  drawEye();
}
function drawEye() {
  const at = V && nowOn();
  if (eye && (wantPlay || at?.clip !== eye.clip || at.local !== eye.local)) { eye = null; clearTimeout(eyeTimer); }
  const shot = eye?.shot, done = shot?.state === 'done', image = $('shot'), say = $('shot-words'), button = $('eye'), row = shot && V.queue.find((r) => r.key === `shot:${shot.key}`);
  // Until there is something of it to see, the preview stays.
  const src = done ? `/shot/${shot.key}/${encodeURIComponent(`${V.title} ${shot.title.toLowerCase()}${without(shot.off)}`)}.png` : shot?.look ? `/look/${shot.look}` : null;
  if (!src) { image.hidden = true; image.removeAttribute('src'); } else if (image.getAttribute('src') !== src) {
    image.src = src;
    image.onload = () => { image.hidden = false; };
  }
  const p = row ? Math.max(progressOf(row), shot.progress) : shot?.progress, how = !eye ? '' : done ? eyeSays(shot) : `${row ? words({ ...row, progress: p }, V.paused) : p ? 'Saving it' : 'Asking for it'}${without(shot?.off)}`;
  set(say, 'textContent', how && shot?.whole && !done ? `${how}. Its command can only draw the whole part, ${shot.whole} frames` : how);
  if (done && eye.told !== shot.key) { eye.told = shot.key; say.hidden = false; clearTimeout(eyeTimer); if (!shot.off) eyeTimer = setTimeout(() => { say.hidden = true; }, 4000); } // one that is not like the film keeps saying so
  else if (!done) { clearTimeout(eyeTimer); set(say, 'hidden', !how); }
  button.disabled = !at;
  button.classList.toggle('on', !!eye);
  button.classList.toggle('busy', !!eye && !done);
  button.setAttribute('aria-pressed', !!eye);
  const act = !eye ? 'This frame at full quality' : done ? `${eyeSays(shot)}. Click for the preview` : 'Stop drawing this frame';
  set(button, 'title', `${act} (V)`);
  button.setAttribute('aria-label', act);
  set(button.lastElementChild, 'textContent', eye && !done && row?.work === 'rendering' && p && !hidesOf(eye.clip).length ? `${Math.round(p * 100)}%` : ''); // beside buttons it would push them; the picture says it too
  drawHides();
}

// Beside the eye, while it is open: a button for each thing the part's command can leave out of the picture, like motion blur.
// What you choose stays, for every picture you look at from then on. The video always has all of it.
const SIGNS = {
  motion: '<path d="M2.5 5H7M1.5 8h4M2.5 11H7"/><circle cx="11" cy="8" r="3"/>',
  focus: '<circle cx="8" cy="8" r="5.6" stroke-dasharray="2.2 2.2"/><circle cx="8" cy="8" r="1.8"/>',
  steam: '<path d="M5.5 13.5q-2.5-2.7 0-5.5t0-5.5M10.5 13.5q-2.5-2.7 0-5.5t0-5.5"/>',
  grade: '<circle cx="8" cy="8" r="5.6"/><path d="M8 2.4a5.6 5.6 0 010 11.2z" style="fill:currentColor"/>',
};
let switched = null, saved = null; // what you just switched off, and its way to the server
const offNow = () => switched ?? V.off ?? [];
const hidesOf = (clip) => partOf(clip)?.made?.hides ?? [];
function switchOff(name) {
  const off = offNow(), next = (switched = off.includes(name) ? off.filter((n) => n !== name) : [...off, name]), was = eye, zoomed = !!large;
  const done = (saved = (saved ?? Promise.resolve()).then(() => post('/settings', { off: next })).then(() => { if (switched === next) { V.off = next; switched = saved = null; } }));
  was.unwanted = true; // the picture with the old choice
  if (was.shot) stopShot(was.shot);
  openEye();
  const now = eye;
  if (zoomed) done.then(() => { if (eye === now && box) enlarge(); });
}
let hidesKey = '';
function drawHides() {
  const bar = $('hides'), list = eye ? hidesOf(eye.clip) : [], open = list.length > 0, row = bar.firstElementChild;
  if (bar.inert === open) { if (!open && bar.contains(document.activeElement)) $('eye').focus(); bar.inert = !open; bar.classList.toggle('open', open); }
  if (!open) return; // what is in it stays while it closes
  const key = JSON.stringify(list), off = offNow();
  if (row.key !== key) {
    row.key = key;
    row.replaceChildren(...list.map(({ name, label }) => {
      const sign = el('i', { innerHTML: SIGNS[name] ? `<svg viewBox="0 0 16 16" aria-hidden="true">${SIGNS[name]}</svg>` : '' }), b = el('button', { type: 'button', name, onclick: (e) => { if (e.detail) b.blur(); switchOff(name); } }, sign, el('span', { textContent: label }));
      if (!SIGNS[name]) sign.textContent = label[0];
      b.setAttribute('aria-label', label);
      return b;
    }));
  }
  list.forEach(({ name, label }, i) => {
    const on = !off.includes(name), b = row.children[i];
    if (b.getAttribute('aria-pressed') !== String(on)) b.setAttribute('aria-pressed', on);
    set(b, 'title', on ? `${label} is on. Click to see the picture without it` : `${label} is off. Click to put it back`);
  });
  // Words where they fit in the line, or else signs.
  const desk = $('desk'), others = [...desk.children].filter((c) => c.offsetWidth && !c.contains(bar)), room = desk.clientWidth - others.reduce((n, c) => n + c.offsetWidth, 0) - others.length * parseFloat(getComputedStyle(desk).columnGap) - $('eye').offsetWidth - $('grid').offsetWidth - 6, fits = `${key} ${room}`;
  if (fits === hidesKey) return;
  hidesKey = fits;
  bar.classList.remove('tight');
  bar.classList.toggle('tight', row.scrollWidth > room);
}
// The grid button beside it: the frames around this one, all at once.
const grid = gridMenu({
  button: $('grid'), panel: $('grid-menu'), room: $('viewer'), post, changed: () => drawEye(),
  now: () => ({ V, T, frame, box, src: video.currentSrc, wide: video.videoWidth, clock }),
  ready: async () => { await saved; }, pause,
  clear() { pause(); flight?.end(); large?.end(); closeEye(); still?.end(true); }, // the box stays: it says which area
  goTo(clip, local) { const s = T.segs.find((x) => x.id === clip); if (s && local < s.frames) goto(s.start + local); else toast('That frame is not in the video any more.'); },
});
$('eye').onclick = () => { $('eye').blur(); if (eye) closeEye(true); else openEye(); };

let shownPart, shownFrame;
function drawPosition() {
  drawFly();
  drawEye();
  drawRough();
  if (!V) return;
  if (shownFrame !== frame) {
    shownFrame = frame;
    if (document.activeElement !== $('frame')) $('frame').value = frame;
    $('strip').setAttribute('aria-valuenow', frame);
    $('strip').setAttribute('aria-valuetext', T.total ? `Frame ${frame}, ${clock(frame)}` : '');
    drawTarget();
  }
  drawHead();
  drawMade();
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
/** Left out of the timeline while only finished parts are wanted. A part above made ones has a place in the film, so it stays. */
const unmade = (p) => p.parent && filmed(p) && p.start === undefined && !p.inside;
/** The timeline has only what the agent said is filmed. Until it has sorted the spec, that is nothing. */
const filmed = (p) => !p.direction && !p.unsorted;
const kids = (p) => V.parts.filter((c) => c.parent === p.id && filmed(c) && !(V.only && unmade(c)));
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
  const gaps = V.parts.filter((p) => unmade(p) && !V.parts.some((c) => c.parent === p.id && !c.direction)).length;
  $('only').hidden = !gaps || !V.timeline.total;
  set($('only'), 'textContent', V.only ? `Show ${gaps} unfinished` : 'Hide unfinished');
  $('zoom-out').disabled = $('fit').disabled = L.z <= 1;
  $('zoom-in').disabled = L.z >= L.max;
}

function drawCells() {
  const parts = V.parts.filter((p) => filmed(p) && !(V.only && unmade(p)) && !underFold(p)), span = new Map(L.slots.map((s) => [s.id, [s.x, s.x + s.w]]));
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
    cell.kinds = [p.kind, shut && 'shut', (p.job === 'rendering' || p.note) && 'busy', p.start === undefined && (p.inside ? 'untimed' : 'unmade')];
    set(u.fold, 'hidden', !p.parent || !inside.length);
    u.fold.setAttribute('aria-expanded', !shut);
    u.fold.setAttribute('aria-label', `${shut ? 'Unfold' : 'Fold'} ${p.text}`);
    set(u.name, 'textContent', p.text);
    fact(u.fact, p, shut ? V.parts.filter((c) => c.parent && !c.direction && !kids(c).length && trail(c.id).some((q) => q.id === p.id)).length : 0);
    count(u.count, p, shut);
    // What is said about it sits in its own row, at the right.
    const said = V.parts.filter((c) => c.parent === p.id && c.direction), key = JSON.stringify(said.map((c) => [c.id, c.text, c.body, notesOn(c)]));
    if (u.said.key !== key) {
      u.said.key = key;
      u.said.replaceChildren(...said.map((c) => {
        const badge = el('button', { type: 'button' }), chip = el('span', { className: 'chip', title: [c.text, c.body, `Applies to ${c.reach}`].filter(Boolean).join('\n\n'), onclick: (e) => { e.stopPropagation(); choose(c.id); $('words').focus(); } }, el('button', { type: 'button', textContent: c.text }), badge);
        count(badge, c);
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
const about = (p, within) => V.prompts.filter((x) => x.node === p.id || (within && trail(x.node).some((q) => q.id === p.id)));
const notesOn = (p, within = false) => tally(about(p, within));
/** How many notes are still open, or a quiet tick once all are finished. If one of them asks you something, that comes first. A click goes to them, one after the other. */
function count(node, p, within) {
  const { open, asks, done, says } = notesOn(p, within), first = ordered(about(p, within))[0], shows = asks ? '?' : open || TICK;
  set(node, 'hidden', !open && !done);
  set(node, 'title', first ? `${says}\n\n${inBrief(first.text)}` : '');
  set(node, 'ariaLabel', `${p.text}: ${says}. Show in the spec`);
  set(node, 'className', `count${asks ? ' asks' : open ? '' : ' ticked'}`);
  if (node.shows !== shows) node.innerHTML = node.shows = shows;
  node.onclick = (e) => { e.stopPropagation(); showNote(nextNote(about(p, within), shownLast)); };
}
function newCell(id) {
  const cell = el('div', { onclick: (e) => { if (e.shiftKey) return; choose(id); $('words').focus(); } });
  const u = (cell.ui = { fold: el('button', { type: 'button', className: 'fold' }), name: el('button', { type: 'button', className: 'name' }), fact: el('span', { className: 'fact' }), count: el('button', { type: 'button' }), said: el('span', { className: 'said' }) });
  u.fold.innerHTML = CHEVRON;
  u.fold.onclick = (e) => { e.stopPropagation(); if (!folded.delete(id)) folded.add(id); keepPlace(() => remember('folded', [...folded])); };
  cell.append(el('span', { className: 'label' }, u.fold, u.name, u.fact, u.count), u.said);
  return cell;
}
/** How a render goes, in a few words: { work, progress, left, quiet }. One that has said nothing for minutes may never finish. */
const going = ({ work, progress, left, quiet }) => (work === 'waiting' ? work : work === 'paused' ? 'held' : quiet > 180 ? `stuck? Nothing for ${lasts(quiet)}` : [progress ? `${Math.round(progress * 100)}%` : left === undefined && 'starting', left !== undefined && `${lasts(left)} left`].filter(Boolean).join(', '));
function fact(node, p, inside = 0) {
  const row = p.job && V.queue.find((r) => r.key === `part:${p.id}`), now = row ? words(row, V.paused) : p.job && going({ ...p, work: p.job }), text = row ? inShort(row) : p.job ? now : p.error ? 'failed' : p.stale ? 'out of date' : p.pass ? p.pass : p.made?.rough ? 'rough' : inside ? `${inside} parts` : '';
  set(node, 'title', p.pass ? `This is the ${p.pass} version. The next one: ${p.made?.enough ? 'you stopped it' : now || 'waiting for its turn'}.` : now || roughly(p));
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
  for (const n of $('parts').querySelectorAll('.sound, .chip')) n.classList.toggle('aimed', aim.level === n.of);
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
  const all = V.parts.filter((p) => p.parent && filmed(p) && kids(p).length);
  folded = all.some((p) => folded.has(p.id)) ? new Set() : new Set(all.filter((p) => p.depth === 1).map((p) => p.id));
  remember('folded', [...folded]);
});
$('only').onclick = () => post('/settings', { only: !V.only });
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
  const all = V.prompts.filter((p) => T.total && (p.frame || p.range) && spot(p)).map((p) => { const s = spot(p); return { p, s, x: p.range ? xOf(s.start) : (xOf(s.start) + xOf(s.start + 1)) / 2 }; });
  const at = document.activeElement?.closest?.('#marks button')?.of; // you may be going through them with the keyboard
  $('marks').replaceChildren(...[all.filter((m) => m.p.range), all.filter((m) => m.p.frame)].flatMap((kind) => stacks(kind)).sort((a, b) => a[0].x - b[0].x).flatMap((stack) => stack.map(({ p, s, x }) => {
    const here = ordered(stack.map((m) => m.p)), many = here.length > 1 ? `\n\n${here.length} prompts here. Click again for the next.` : '';
    const say = p.stage === 'ask' ? `${p.asks.at(-1).q}\n\nAbout: ${inBrief(p.text)}` : inBrief(p.text);
    const m = el('button', { className: `${p.range ? 'over' : 'at'} ${p.state}${p.stage === 'ask' ? ' asks' : ''}`, title: `${say}\n\n${says(p)}${many}`, ariaLabel: `Prompt: ${say}. ${says(p)}. Show in the spec`, innerHTML: FACES[p.stage] ?? '', onclick: (e) => e.shiftKey || showNote(nextNote(here, shownLast)) });
    m.style.zIndex = p.stage === 'ask' ? 3 : p.state === 'done' ? 0 : p === here[0] ? 2 : 1; // the one a click goes to first lies on top
    if (p.range) place(m, x, Math.max(4, xOf(s.end) - x)); else place(m, x);
    return Object.assign(m, { of: p.id });
  })));
  if (at) [...$('marks').children].find((m) => m.of === at)?.focus({ preventScroll: true });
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
function clearBox() { large?.end(); if (!box) return; box = null; drawTarget(); }
/**
 * What is in the box, as large as it fits and at once, and then drawn anew: live by a part that can fly, or by the part's
 * command, only this area or else the whole frame. It says how that goes. The prompt stays about the box.
 */
let large = null; // { at, box, live, full, shot, end, say, show, begun }, where `shot` is what the server says of its picture
function enlarge() {
  large?.end();
  flight?.end();
  const full = !$('shot').hidden && eye?.shot?.state === 'done', live = !full && canFly(), mine = { at: inClip(frame), box, live, full, shot: null, shown: '' };
  large = Object.assign(mine, closeup({
    screen: $('screen'), source: full ? $('shot') : video, box, at: live ? mine.at : null, less: without(hidesOf(mine.at.clip).filter((h) => offNow().includes(h.name)).map((h) => h.label)), again: enlarge,
    ended() { if (large === mine) large = null; leaveArea(mine.shot); drawEye(); },
  }));
  if (live) drawLarge(); else askArea(mine);
}
/** Nobody looks at this picture any more, so it need not be drawn, unless the eye wants the same one. */
const leaveArea = (shot) => { if (shot && shot.key !== eye?.shot?.key && shot.key !== large?.shot?.key) stopShot(shot); };
async function askArea(mine) {
  Object.assign(mine, { shot: null, failed: false });
  drawLarge();
  if (saved) { await saved; if (large !== mine) return; }
  const { x, y, w, h } = mine.box, shot = await post('/frame', { ...mine.at, box: [x, y, w, h] });
  if (large !== mine) return leaveArea(shot);
  if (shot) mine.shot = shot; else mine.failed = true;
  drawLarge();
}
const by = ({ width, height }) => `${width} × ${height}`;
function drawLarge() {
  const mine = large, shot = mine?.shot;
  if (!mine || !V) return;
  const row = V.queue.find((r) => r.key === (mine.live ? `live:${page}` : `shot:${shot?.key}`)), again = () => askArea(mine), first = mine.full ? 'Cut from the frame at full quality' : 'Still the preview';
  drawRough();
  if (mine.live) { if (!mine.begun()) mine.say(`Still the preview. ${row && row.work !== 'rendering' ? words(row, V.paused) : 'Opening the scene'}. Esc goes back`); return; }
  // Its pictures as they come. They are the area itself, or a whole frame to cut it out of.
  const src = shot?.state === 'done' ? `/shot/${shot.key}/area.png` : shot?.look ? `/look/${shot.look}` : '';
  if (src && src !== mine.shown) {
    mine.shown = src;
    const image = new Image();
    image.onload = () => { if (large === mine && mine.shown === src) { mine.show(image, shot.box ? undefined : mine.box); mine.sharp = shot.state === 'done' && !shot.plain; drawRough(); } };
    image.src = src;
  }
  if (mine.failed) return mine.say(`${first}. A better picture could not be asked for`, again);
  if (!shot) return mine.say(`${first}. Asking for a sharp one`);
  if (shot.state === 'gone') return mine.say('Stopped, so this is not at full quality', again);
  if (shot.state === 'failed') return mine.say(`It could not be drawn: ${shot.error.replace(/^\w*Error: /, '')}`, again);
  if (shot.plain) return mine.say(`This part is only here as a file, so this is its best picture${shot.size.height < V.size[1] * 0.9 ? `: ${by(shot.size)}, in a video of ${V.size.join(' × ')}` : ''}. Esc goes back`);
  if (shot.state === 'done') return mine.say(`Full quality, ${shot.box ? by(shot.size) : `cut from the whole frame of ${by(shot.size)}`}${without(shot.off)}. Esc goes back`);
  const p = row ? Math.max(progressOf(row), shot.progress) : shot.progress;
  mine.say([shot.look ? '' : `${first}. `, row ? words({ ...row, progress: p }, V.paused) : p ? 'Saving it' : 'Asking for a sharp one', without(shot.off), shot.whole ? `. Its command can only draw the whole part, ${shot.whole} frames` : '', '. Esc goes back'].join(''));
}
/** A sign on what is not the final look: a file that is small or that the agent called rough, or the first quick pass. */
const roughly = (p) => (p?.made?.rough ? (p.made.height < V.size[1] * 0.9 ? `This part is a small file for now, ${by(p.made)} in a video of ${V.size.join(' × ')}` : 'The agent says that this is not the final look yet') : p?.pass === 'rough' ? 'The first, quick version. Better ones follow by themselves' : '');
function drawRough() {
  const seg = V && T.total ? segAt(frame) : null, why = seg && !flight && !sharp && !large?.sharp && !(large?.live && large.begun()) && !(eye?.shot?.state === 'done' && !eye.shot.plain) ? roughly(partOf(seg.id)) : '';
  set($('rough'), 'hidden', !why);
  set($('rough'), 'title', why);
}
const pointIn = (e) => { const r = $('screen').getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }; };
$('screen').addEventListener('pointerdown', (e) => {
  if (!T.total || e.button) return;
  if ($('grid-menu').matches(':popover-open')) return; // this click only closes the menu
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
  if (drawing.moved) { $('words').focus(); if (box) enlarge(); } else if (box) clearBox(); else if (drawing.playing) pause(); else play();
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
  if (send) told();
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
const told = () => toast(V.agent === 'away' ? 'Sent. No agent is connected, so it waits until you run /videospec.' : 'Sent to the agent.');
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
  for (const id of notes.keys()) if (!V.prompts.some((p) => p.id === id && p.state !== 'done')) { notes.delete(id); replies.delete(id); }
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
  const s = spot(p), part = partOf(p.node), image = p.still ?? part?.thumb;
  const [what, more] = p.range ? [`${clock(s ? s.start : p.range.from.global)} to ${clock(s ? s.end : p.range.to.global + 1)}`]
    : p.frame ? [`Frame ${s ? s.start : p.frame.global}`, p.region && 'boxed area']
    : p.edit ? ['Your change to the spec'] : !part ? ['A part no longer in the spec'] : part.direction ? [`Applies to ${part.reach}`] : [part.parent ? 'This whole part' : 'The whole video', s && `${brief(s.start)} to ${brief(s.end)}`];
  return el('button', { className: 'where', type: 'button', title: 'Show it', onclick: () => visit(p) }, image ? el('img', { src: image, alt: '' }) : null, el('span', {}, el('strong', { textContent: what }), more ? el('small', { textContent: more }) : null));
}
/** Where a note stands, as a reaction under it. */
const standing = (p) => el('span', { className: `stands ${p.stage}`, title: says(p), innerHTML: `${FACES[p.stage]}${WORDS[p.stage]}` });
/** What you wrote: the words of a prompt, or the lines you changed in the spec. */
const wrote = (p, name = '') => (p.edit ? changesList(p.edit) : el('p', { className: name, textContent: p.text }));
/** What the agent asked about it before, with what you answered. */
const talk = (asks = []) => asks.map((q) => el('div', { className: 'talk' }, el('p', { textContent: q.q }), el('p', { className: q.answer === undefined ? 'state' : 'answer', textContent: q.answer ?? 'Not answered' })));
const replies = new Map(); // the field you answer in, by note: what you typed stays when the note around it is drawn again
/** The question that waits for you, and where you answer it. */
function question(p) {
  const { q, choices = [], at } = p.asks.at(-1), field = replies.get(p.id) ?? el('textarea', { rows: 1, ariaLabel: 'Your answer' }), send = el('button', { className: 'mine', type: 'button', textContent: 'Answer', title: 'Send your answer to the agent (Enter)' });
  replies.set(p.id, field);
  field.placeholder = choices.length ? 'Or in your own words' : 'Your answer';
  let sending = false;
  const give = async (choice) => {
    const text = [choice, field.value.trim()].filter(Boolean).join('\n'); // what you wrote goes along with a choice
    if (!text) return field.focus();
    if (sending) return;
    sending = true;
    if (await post('/answer', { id: p.id, at, text })) { replies.delete(p.id); told(); }
    sending = false;
  };
  send.onclick = () => give();
  field.oninput = () => { send.disabled = !field.value.trim(); };
  field.oninput();
  field.onkeydown = (e) => { if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return; e.preventDefault(); give(); };
  if (document.activeElement === field) { // it moves to another note, and you go on typing there
    const { selectionStart: from, selectionEnd: to } = field;
    queueMicrotask(() => { field.focus({ preventScroll: true }); field.setSelectionRange(from, to); });
  }
  return [el('p', { className: 'question', textContent: q }), choices.length ? el('div', { className: 'choices' }, ...choices.map((c) => el('button', { type: 'button', textContent: c, onclick: () => give(c) }))) : null, el('div', { className: 'row' }, field, send)];
}
let shownLast = null; // the note you went to last
/** Go to a note in the spec from somewhere else: what a click on it there does, and it lights up where it is. A question is ready to be answered. */
function showNote(p) {
  shownLast = p.id;
  if (!specShows()) setOpen(true);
  visit(p);
  const pile = p.state === 'done' && piles.get(p.node), note = pile ? [...pile.children].find((n) => n.of === p.id) : notes.get(p.id);
  if (pile) pile.open = true;
  if (!note) return;
  note.scrollIntoView({ block: 'center' });
  for (const n of document.querySelectorAll('.lit')) n.classList.remove('lit'); // only one at a time
  void note.offsetWidth; // so that it lights up again when it still did
  note.classList.add('lit');
  clearTimeout(note.dims);
  note.dims = setTimeout(() => note.classList.remove('lit'), 2000);
  replies.get(p.id)?.focus({ preventScroll: true });
}
const asking = () => V.prompts.filter((p) => p.stage === 'ask').sort((x, y) => x.asks.at(-1).at - y.asks.at(-1).at);
$('questions').onclick = () => { const p = nextNote(asking(), shownLast); if (p) showNote(p); };
function drawQuestions() {
  const n = asking().length;
  $('questions').hidden = !n;
  set($('questions').children[1], 'textContent', String(n));
  set($('questions').lastElementChild, 'textContent', n > 1 ? 'questions for you' : 'question for you');
}
function noteFor(p) {
  const key = JSON.stringify([p.stage, p.asks, p.readAt, p.onAt, p.renderAt, p.state === 'draft' ? '' : p.text, spot(p), p.still ? '' : partOf(p.node)?.thumb]), had = notes.get(p.id);
  if (had?.key === key) return had;
  const note = island('div', `note ${p.state}${p.stage === 'ask' ? ' asks' : ''}`, whereOf(p));
  note.key = key;
  if (p.state === 'draft') {
    let kept = p.text;
    const field = el('textarea', { value: p.text, rows: 1, ariaLabel: 'Prompt text' }), save = el('button', { className: 'mine', type: 'button', textContent: 'Save', title: 'Keep it like this (Enter)', hidden: true });
    const keep = async () => { // also when you click elsewhere
      const text = field.value.trim();
      if (!text) field.value = kept; else if (text !== kept && (await post(`/prompts/${p.id}`, { text }, 'PATCH'))) kept = text;
      save.hidden = field.value.trim() === kept;
    };
    const send = async () => { await keep(); if (await post('/send', { ids: [p.id] })) told(); };
    field.onchange = save.onclick = keep;
    field.oninput = () => { save.hidden = !field.value.trim() || field.value.trim() === kept; };
    field.onkeydown = (e) => { if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return; e.preventDefault(); if (e.ctrlKey || e.metaKey) send(); else field.blur(); };
    note.append(field, el('div', { className: 'row' },
      el('button', { className: 'bare', type: 'button', textContent: 'Delete', onclick: () => post(`/prompts/${p.id}`, {}, 'DELETE') }),
      el('button', { className: 'bare', type: 'button', textContent: 'Send now', title: 'Send it to the agent now (Ctrl + Enter)', onclick: send }), save));
  } else if (p.stage === 'ask') note.append(...[wrote(p), ...talk(p.asks.slice(0, -1)), standing(p), ...question(p)].filter(Boolean));
  else note.append(wrote(p), ...talk(p.asks), standing(p));
  notes.set(p.id, note);
  return note;
}
const brief = (f) => clock(f).replace(/\.00$/, '');
/** Finished prompts of a line fold into one row, so they never bury the spec. */
function pileFor(node, list) {
  const key = JSON.stringify(list.map((p) => [p.id, p.reply, p.spec, spot(p)])), had = piles.get(node);
  if (had?.key === key) return had;
  const latest = [...list].sort((x, y) => y.doneAt - x.doneAt), many = list.length > 1;
  const title = el('summary', { title: many ? 'What the agent did' : says(latest[0]) }, many ? el('small', { textContent: `${list.length} finished` }) : null, el('span', { textContent: latest[0].reply || latest[0].text }));
  title.insertAdjacentHTML('afterbegin', FACES.done);
  const pile = island('details', `note done${many ? ' many' : ''}`, title, ...latest.map((p) => el('div', { of: p.id }, whereOf(p), wrote(p, 'asked'), ...talk(p.asks), el('p', { textContent: p.reply || 'Done.' }),
    ...(p.spec?.length ? [el('p', { className: 'state', textContent: 'The agent updated the spec:' }), changesList(p.spec)] : []),
    el('div', { className: 'row' }, el('button', { className: 'bare', type: 'button', textContent: 'Clear', onclick: () => post(`/prompts/${p.id}`, {}, 'DELETE') }),
      el('button', { className: 'bare', type: 'button', textContent: 'Not right yet', title: 'Write about it again', onclick: () => again(p) })))));
  pile.open = had?.open ?? false;
  pile.key = key;
  piles.set(node, pile);
  return pile;
}
/** A finished note that is not right yet goes back into the box, about the same place. */
function again(p) {
  visit(p);
  const box = $('words'), about = p.text.length > 80 ? `${p.text.slice(0, 80).trimEnd()}…` : p.text;
  box.value = `“${about}” is not right yet: ${box.value}`;
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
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
  const some = (n, one) => (n ? [`${n} ${one}${n > 1 ? 's' : ''}`] : []);
  $('outbox').hidden = !count && !V.specSent;
  $('outbox-what').textContent = count ? `${[...some(edits, 'edit'), ...some(outside, 'outside change'), ...some(drafts, 'prompt')].join(', ')} not sent` : 'Your edits are sent. Waiting for the agent to pick them up.';
  $('undo-edits').hidden = !edits;
  $('send-all').hidden = !count;
  $('send-all').textContent = count > 1 ? `Send ${count}` : 'Send';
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
  homeOutbox();
  if (V) { pad.draw(); reveal(shownPart); }
}
/** What waits to be sent sits under the spec, or with the prompt box when the spec is closed or far below. */
const narrow = matchMedia('(max-width: 1080px)');
function homeOutbox() { if (open && !narrow.matches) $('spec').append($('outbox')); else $('composer').prepend($('outbox')); }
narrow.onchange = homeOutbox;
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
/** How long a full quality render takes on this computer, from how long frames of its parts did. */
function estimate(o) {
  const within = o.id && partOf(o.id), [from, to] = within ? [within.start, within.end] : [o.from, o.to], k = o.height / Math.min(...V.size), area = V.size[0] * V.size[1] * k * k;
  const segs = T.segs.filter((s) => s.start < to && s.start + s.frames > from), known = segs.map((s) => [s, partOf(s.id)?.pace]).filter(([, p]) => p), frames = (list) => list.reduce((n, s) => n + s.frames, 0);
  if (!known.length) return '';
  // Reading the scene takes as long at any size. Parts that are only touched are rendered whole.
  const s = (known.reduce((n, [seg, p]) => n + (seg.frames * o.fps / V.fps) * p.ms * (0.1 + 0.9 * (area / p.area)), 0) / 1000) * (frames(segs) / frames(known.map(([seg]) => seg))) / (V.limit / 100);
  const guess = known.some(([, p]) => p.guess) || known.length < segs.length;
  return `Takes about ${lasts(Math.max(1, Math.round(s)))}${V.limit < 100 ? ` at ${V.limit}% of the graphics card` : ''}${guess ? `. A rough guess, until a frame of every part was rendered in full` : `, going by how long frames of ${known.length > 1 ? 'these parts' : 'this part'} took here`}.`;
}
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
  $('render-time').textContent = estimate(o);
  const changing = V.parts.some((p) => p.job || p.stale || p.sound?.stale);
  $('render-note').textContent = `${w} × ${h}, ${s < 60 ? `${Number(s.toFixed(2))} seconds` : clock((o.frames * V.fps) / o.fps).split('.')[0]}, ${o.frames.toLocaleString()} frames.${want.scope === 'span' ? ' The parts it touches are rendered whole, then cut.' : ''}${changing ? ' Some parts are still changing. This uses each one as it is now.' : ''}`;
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
  const f = V.final;
  $('last-render').hidden = f?.state !== 'done';
  $('last-render').title = f?.state === 'done' ? `${f.title}, ${f.height}p` : '';
  $('render-dialog').showModal();
};
$('last-render').onclick = () => { $('render-dialog').close(); showRender(); };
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

let watched = remembered('watched', null); // the last render that was looked at, or whose failure was read
const mark = (f) => f.stamp ?? `${f.title}: ${f.error}`;
const watch = (f) => { if (watched !== mark(f)) remember('watched', watched = mark(f)); };
let asked = false, askedAfter; // this page is waiting to show a render, and which one was there before
const percent = (f) => (f.state !== 'rendering' ? '' : `, ${f.work ? going(f) : 'starting'}`);
const busyTyping = () => (document.activeElement === $('words') && writing()) || $('spec').contains(document.activeElement) || !!document.querySelector('dialog[open]');
function drawFinal() {
  const f = V.final, view = $('render-view');
  $('open-render').disabled = f?.state === 'rendering' || !V.timeline.total;
  if (asked && f && f.state !== 'rendering' && f.stamp !== askedAfter) {
    asked = false;
    if (f.state === 'done' && !busyTyping()) showRender();
  }
  // Only what is going on, or what you have not seen yet.
  const held = V.paused ? [el('span', { textContent: 'Rendering is paused' }), el('button', { className: 'solid', textContent: 'Resume', title: 'Go on where it was', onclick: hold })] : [];
  $('final').replaceChildren(...held, ...(!f || f.state === 'rendering' || mark(f) === watched ? []
    : f.state === 'failed' ? [el('span', { className: 'bad', textContent: `Render failed: ${f.error}`, title: f.error }), el('button', { className: 'bare', textContent: 'Dismiss', onclick: () => { watch(f); drawFinal(); } })]
    : [el('span', { textContent: `${f.title}, ${f.height}p, is ready` }), el('button', { textContent: 'View', onclick: showRender })]));
  if (view.open) drawRender();
}
/** Files a browser has no way to show. */
const UNSEEN = { mov: 'ProRes does not play in a browser', png: 'Saved as a folder of images' };
const weight = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(2)} GB`);
/** Renders open over the page, so it is plain that this is the finished picture and not the preview. */
function showRender() {
  pause();
  const before = $('render-before');
  [before.width, before.height] = [video.videoWidth || 16, video.videoHeight || 9];
  if (V.final.state === 'rendering' || UNSEEN[V.final.format]) before.getContext('2d').drawImage(video, 0, 0);
  if (!$('render-view').open) $('render-view').showModal();
  drawRender();
}
function drawRender() {
  const f = V.final, view = $('render-view');
  if (!f) return view.close(); // cancelled
  const done = f.state === 'done', unseen = done && UNSEEN[f.format], image = $('render-image'), film = $('render-video');
  if (f.state !== 'rendering') watch(f);
  view.style.setProperty('--of', f.size ? f.size.width / f.size.height : V.size[0] / V.size[1]);
  set($('render-name'), 'textContent', done ? `Full quality render: ${f.title}` : f.state === 'failed' ? 'The render failed' : `Rendering ${f.title}`);
  set($('render-file'), 'textContent', done ? [f.size && `${f.size.width} × ${f.size.height}`, f.frames && `${f.size.fps} frames a second`, f.bytes && weight(f.bytes), `saved as renders/${f.file}`, f.small?.length && `scaled up from a smaller file: ${f.small.map((id) => partOf(id)?.text ?? id).join(', ')}`].filter(Boolean).join(', ') : `${f.height}p${percent(f)}`);
  $('render-reveal').hidden = !done;
  $('render-file').title = f.path ?? '';
  $('render-cancel').hidden = f.state !== 'rendering';
  $('render-before').hidden = done && !unseen;
  set($('render-wait'), 'textContent', unseen || (f.state === 'failed' ? f.error : ''));
  $('render-wait').hidden = !$('render-wait').textContent;
  $('render-bar').hidden = f.state !== 'rendering';
  $('render-bar').style.transform = `scaleX(${f.progress || 0.02})`;
  const src = done && !unseen ? `/renders/${encodeURIComponent(f.file)}?${f.stamp}` : null, [on, off] = f.format === 'gif' ? [image, film] : [film, image];
  off.hidden = true;
  off.removeAttribute('src');
  if (!src) { on.hidden = true; on.removeAttribute('src'); return; }
  if (on.getAttribute('src') === src) return;
  $('render-stage').classList.remove('close');
  on.hidden = false;
  on.src = src;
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
$('render-cancel').onclick = () => post('/queue', { key: 'final', do: 'stop' });
$('render-reveal').onclick = () => post('/reveal');
$('render-view').addEventListener('click', (e) => { if (e.target === $('render-view')) $('render-view').close(); }); // outside it
$('render-view').onclose = () => {
  const film = $('render-video'), f = V.final, at = film.currentTime;
  film.pause();
  if (film.getAttribute('src') && at > 0 && f?.version === T.version) goto(f.from + Math.min(Math.floor(at * V.fps), Math.round(film.duration * V.fps) - 1)); // carry on from what you just saw
  for (const n of [film, $('render-image')]) { n.removeAttribute('src'); n.hidden = true; }
  film.load();
  drawFinal();
};
/** Click a picture to see its own pixels, there. */
$('render-image').onclick = (e) => {
  const stage = $('render-stage'), image = $('render-image'), r = image.getBoundingClientRect(), [x, y] = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  image.style.setProperty('--pixels', `${(V.final?.size?.width ?? image.naturalWidth) / devicePixelRatio}px`);
  if (stage.classList.toggle('close')) stage.scrollTo(x * image.offsetWidth - stage.clientWidth / 2, y * image.offsetHeight - stage.clientHeight / 2);
};

// ------------------------------------------------------------------ settings

$('open-settings').onclick = () => {
  sizes('preview-quality', 'preview', [360, 480, 720, 1080], V.preview);
  sizes('full-quality', 'full', [720, 1080, 1440, 2160], V.full);
  choices('many', 'jobs', [1, 2, 3, 4, 6, 8], V.jobs);
  choices('share', 'limit', [25, 50, 75, 100], V.limit, (n) => (n === 100 ? 'All of it' : `${n}%`));
  noteShare();
  $('preview-note').hidden = true;
  $('hold').textContent = V.paused ? 'Resume rendering' : 'Pause rendering';
  $('hold').title = V.paused ? 'Go on where it was' : 'Hold everything that renders where it is. Nothing is lost.';
  $('settings').showModal();
};
$('preview-quality').onchange = () => { $('preview-note').hidden = !T.total || picked('preview') === V.preview; };
function noteShare() {
  const some = picked('limit') < 100;
  $('share-note').hidden = !some && !V.trouble;
  set($('share-note'), 'textContent', V.trouble ? `This could not be done here: ${V.trouble}` : 'One thing renders at a time and lets other programs go first, so a game stays smooth. Rendering takes longer.');
  $('many').disabled = some;
}
$('share').onchange = noteShare;
const hold = () => post('/settings', { paused: !V.paused });
$('hold').onclick = () => { $('settings').close(); hold(); };
$('settings').onclose = () => {
  if ($('settings').returnValue === 'save') post('/settings', { preview: picked('preview'), full: picked('full'), jobs: picked('jobs'), limit: picked('limit') });
  $('settings').returnValue = '';
};

// ------------------------------------------------------------------ controls

$('play').onclick = () => (wantPlay ? pause() : play());
const stepTo = (f, how) => { following = true; goto(f, how); };
const stepBy = (name, shift) => { if (!V) return; const { by, ...how } = step(name, shift, V.fps); stepTo(frame + by, how); };
for (const name of BUTTONS) $(name).onclick = (e) => stepBy(name, e.shiftKey);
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
  if (document.querySelector('dialog[open]') || (document.querySelector(':popover-open') && (e.key === 'Escape' || e.target.closest?.('#queue, #grid-menu')))) return; // a menu closes by itself
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setOpen(!open); return; }
  if (e.target.matches('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (stepKey(e.key)) stepBy(stepKey(e.key), e.shiftKey);
  else if (e.key === ' ' && !e.target.matches('button, summary')) $('play').onclick();
  else if (e.key === '+' || e.key === '=') zoomBy(1.6);
  else if (e.key === '-') zoomBy(1 / 1.6);
  else if (e.key.toLowerCase() === 'v') $('eye').onclick();
  else if (e.key.toLowerCase() === 'g' && !$('grid').hidden) grid.toggle();
  else if (e.key.toLowerCase() === 'f') $('fly').onclick();
  else if (e.key.toLowerCase() === 'i') { showMade = !showMade; remember('made', showMade); drawMade(); }
  else if (e.key === 'Escape' && grid.isOpen()) grid.close();
  else if (e.key === 'Escape' && eye) closeEye(true);
  else if (e.key === 'Escape') { aim = { level: 'frame' }; clearBox(); drawTarget(); }
  else return;
  e.preventDefault();
});
new ResizeObserver(() => { if (V) drawTimeline(); }).observe($('strip'));
new ResizeObserver(() => { if (V && eye) drawHides(); }).observe($('desk'));

// ------------------------------------------------------------------ live

const AGENT = { ready: 'Agent is ready', working: 'Agent is working', away: 'No agent connected' };
function draw() {
  document.title = V.title;
  document.documentElement.style.setProperty('--shape', `${V.size[0]} / ${V.size[1]}`);
  document.documentElement.style.setProperty('--ratio', V.size[0] / V.size[1]);
  $('title').textContent = V.title;
  document.body.classList.toggle('no-video', !V.timeline.total);
  document.body.classList.toggle('no-timeline', !V.timeline.total && !V.parts.some((p) => filmed(p) && (p.parent || p.job || p.error)));
  const doing = V.parts.filter((p) => p.note);
  $('agent').textContent = doing.length === 1 ? `Agent: ${doing[0].note}` : doing.length ? `Agent is working on ${doing.length} parts` : AGENT[V.agent];
  $('agent').dataset.state = V.agent;
  $('agent').title = V.agent === 'away' ? 'Run /videospec in your agent. Anything you send waits until then.' : doing.map((p) => `${p.text}: ${p.note}`).join('\n');
  $('sound').hidden = !V.timeline.audio;
  $('open-settings').hidden = false;
  $('grid').hidden = !V.timeline.total || V.grid === undefined; // a server from before does not know it
  queue.take(V.queue, V.paused);
  grid.tell();
  drawQuestions();
  drawFly();
  drawEye();
  drawMade();
  drawFinal();
  if (V.timeline.version !== T.version && V.timeline.version !== draw.asked) { draw.asked = V.timeline.version; load(V.timeline); }
  settle();
  drawPlayer();
  drawTimeline();
  pad.draw();
  land();
  drawOutbox();
}
const queue = menu({ button: $('open-queue'), panel: $('queue'), act: (key, what) => post('/queue', { key, do: what }) });
setInterval(() => { if (!V) return; queue.draw(); if (eye) drawEye(); drawLarge(); grid.tell(); }, 1000); // so that the times count down
setOpen(open);
const live = new EventSource('/events');
live.addEventListener('state', (e) => {
  V = JSON.parse(e.data);
  catchUp();
  draw();
});
live.addEventListener('shot', (e) => { if (V) hearShot(JSON.parse(e.data)); });
live.addEventListener('spec', (e) => { const next = JSON.parse(e.data); if (sending) { later = next; if (next.text === spec.text) spec.read = next.read; } else arrive(next); });
live.addEventListener('work', (e) => {
  const { parts = {}, final, queue: line } = JSON.parse(e.data);
  if (!V) return;
  V.queue = line;
  queue.take(line, V.paused);
  drawEye();
  drawLarge();
  grid.tell();
  for (const [id, now] of Object.entries(parts)) {
    const p = partOf(id), cell = rows.get(id);
    if (p?.made && now.sharpening) p.made.sharpening = now;
    if (!p?.job) continue;
    Object.assign(p, { progress: now.progress, left: now.left, quiet: now.quiet });
    if (cell) fact(cell.ui.fact, p);
  }
  drawMade();
  if (final && V.final?.state === 'rendering') { V.final = final; drawFinal(); }
});
// Say which part is on screen, once it stays there: that one gets better first.
let saidAt = null, lastAt = null;
setInterval(() => {
  const on = V && T.total && document.visibilityState === 'visible' ? segAt(frame) : null, now = on && JSON.stringify({ id: on.id, playing: wantPlay, frame: wantPlay ? undefined : frame - on.start });
  if (now && now === lastAt && now !== saidAt) { saidAt = now; post('/at', JSON.parse(now)); }
  lastAt = now;
}, 700);
window.addEventListener('focus', () => { saidAt = null; }); // another page may have said something else meanwhile
live.addEventListener('final', (e) => { if (V) { V.final = JSON.parse(e.data); drawFinal(); } });
live.onerror = () => { saidAt = null; $('agent').textContent = 'Lost the videospec server. Reconnecting.'; $('agent').dataset.state = 'lost'; };
