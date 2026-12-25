const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };
const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };
const SPEAKER = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.500 6v4h2.500l3.500 3V3L5 6zM11 5.500q2 2.500 0 5"/></svg>';
const PENCIL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.500 13.500l.8-3L10.500 3.300a1.500 1.500 0 012.200 2.200L5.500 12.700z"/></svg>';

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
  if (frame >= T.total - 1) { setFrame(0); video.currentTime = 0; }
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
  if (!next.total) { T = next; setFrame(0); drawFilm(); return; }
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
      drawFilm();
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
    if (!writing()) aim = { level: 'frame' };
  }
  frame = f;
  drawPosition();
}

// ------------------------------------------------------------------ drawing the player

function drawPlayer() {
  drawTarget();
  document.body.classList.toggle('playing-now', wantPlay);
  document.body.classList.toggle('paused', !wantPlay);
  $('play').setAttribute('aria-label', wantPlay ? 'Pause' : 'Play');
  if (V) drawSharp();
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
    $('clock').textContent = T.total ? clock(frame) : '';
    $('head').style.left = `${T.total ? ((frame + 0.5) / T.total) * 100 : 0}%`;
    $('strip').setAttribute('aria-valuenow', frame);
    drawTarget();
    drawSharp();
  }
  const here = T.total ? partAt(frame) : null;
  if (shownPart !== here?.id) {
    shownPart = here?.id;
    for (const [id, row] of rows) row.classList.toggle('playing', id === shownPart);
    if (wantPlay && matchMedia('(min-width: 1081px)').matches) rows.get(shownPart)?.scrollIntoView({ block: 'nearest' });
  }
}

let filmKey = '';
function drawFilm() {
  const width = $('film').clientWidth;
  const busy = V.parts.filter((p) => p.job).map((p) => p.id);
  const key = [T.version, width, busy].join('|');
  $('strip').hidden = !T.total;
  $('total').textContent = T.total ? `of ${T.total - 1}` : '';
  $('strip').setAttribute('aria-valuemax', Math.max(0, T.total - 1));
  if (key === filmKey) return drawMarks();
  filmKey = key;
  const one = 44 * (V.size[0] / V.size[1]);
  $('film').replaceChildren(...T.segs.map((s) => {
    const count = Math.max(1, Math.round((width * s.frames) / T.total / one));
    const seg = el('div', { className: `seg${busy.includes(s.id) ? ' busy' : ''}` });
    seg.style.flex = `${s.frames} 1 0`;
    for (let i = 0; i < count; i++) seg.append(el('img', { src: `/thumb/${s.id}/${s.ver}/${Math.floor(((i + 0.5) / count) * s.frames)}.jpg`, alt: '', draggable: false }));
    return seg;
  }));
  shownFrame = null;
  drawPosition();
  drawMarks();
}

/** Where a prompt sits in the video on screen now. */
function spot(p) {
  if (p.frame) { const s = T.segs.find((x) => x.id === p.frame.clip); return s ? { start: s.start + Math.min(p.frame.local, s.frames - 1) } : null; }
  const part = partOf(p.node);
  return part?.start === undefined ? null : { start: part.start, end: part.end };
}
function drawMarks() {
  $('marks').replaceChildren(...V.prompts.flatMap((p) => {
    const s = T.total && spot(p);
    if (!s) return [];
    const m = el('button', { className: `${s.end ? 'over' : 'at'} ${p.state}`, title: p.text, ariaLabel: `Prompt: ${p.text}`, onclick: () => visit(p) });
    m.addEventListener('pointerdown', (e) => e.stopPropagation());
    m.style.left = `${((s.end ? s.start : s.start + 0.5) / T.total) * 100}%`;
    if (s.end) m.style.width = `${((s.end - s.start) / T.total) * 100}%`;
    return [m];
  }));
}

// ------------------------------------------------------------------ the spec tree

const rows = new Map();
/** What is said about the video comes before what is filmed, under a line saying what it applies to. */
function inOrder(parent = null) {
  const inside = V.parts.filter((p) => p.parent === parent?.id || (!parent && !p.parent));
  const said = parent?.direction ? [] : inside.filter((p) => p.direction);
  const all = (list) => list.flatMap((p) => [p, ...inOrder(p)]);
  return [...(said.length ? [{ id: `about ${parent.id}`, depth: parent.depth + 1, label: parent.parent ? 'Applies to this whole part' : 'Applies to the whole video' }] : []), ...all(said), ...all(inside.filter((p) => !said.includes(p)))];
}
function drawTree() {
  const seen = new Set();
  let before = null;
  inOrder().forEach((p, i) => {
    seen.add(p.id);
    let row = rows.get(p.id);
    if (!row) rows.set(p.id, (row = p.label ? el('li', { className: 'about', textContent: p.label }) : newRow(p.id)));
    if ($('parts').children[i] !== row) $('parts').insertBefore(row, $('parts').children[i] ?? null);
    row.style.setProperty('--depth', p.depth);
    if (p.label) { before = p; return; }
    const busy = p.job || p.note;
    const count = V.prompts.filter((x) => x.node === p.id && x.state !== 'done').length;
    const hasThumb = !p.direction && (p.thumb || p.job || p.error || p.note); // no picture box until there is a picture on its way
    set(row, 'className', ['part', p.kind, p.direction && 'direction', before?.direction && !p.direction && 'first', busy && 'busy', !hasThumb && 'no-thumb', p.kind === 'item' && p.start === undefined && 'quiet', p.id === shownPart && 'playing'].filter(Boolean).join(' '));
    before = p;
    const u = row.ui;
    if (row.depth !== p.depth) { row.depth = p.depth; u.guides.replaceChildren(...Array.from({ length: p.depth }, (_, d) => { const g = el('span', { className: 'guide' }); g.style.left = `${12 + d * 14}px`; return g; })); }
    set(u.thumb, 'className', `thumb${p.thumb ? '' : ' none'}`);
    if (p.thumb && u.img.getAttribute('src') !== p.thumb) u.img.src = p.thumb;
    set(u.img, 'hidden', !p.thumb);
    set(u.bar, 'hidden', p.job !== 'rendering');
    if (p.job) u.fill.style.transform = `scaleX(${p.progress})`;
    set(u.name, 'textContent', p.text);
    set(u.name, 'title', p.body);
    set(u.body, 'textContent', p.direction ? p.body : '');
    set(u.body, 'title', p.direction ? p.body : '');
    set(u.body, 'hidden', !p.direction || !p.body);
    fact(u.fact, p);
    soundLine(u.sound, p);
    set(u.count, 'textContent', count || '');
    u.ask.setAttribute('aria-label', `Write a prompt about: ${p.text}`);
  });
  for (const [id, row] of rows) if (!seen.has(id)) { row.remove(); rows.delete(id); }
}
function fact(node, p) {
  const time = p.start === undefined ? '' : `${((p.end - p.start) / V.fps).toFixed(1)}s`;
  const text = p.job === 'rendering' ? `Rendering ${Math.round(p.progress * 100)}%` : p.job ? 'Waiting to render' : p.error ? `Failed: ${p.error}`
    : p.note ? p.note : p.stale === 'direction' ? 'Direction changed since this was made' : p.stale ? 'Spec changed since this was made' : time;
  set(node, 'textContent', text);
  set(node, 'hidden', !text);
  set(node, 'className', `fact${p.error && !p.job ? ' bad' : ''}`);
}
/** The sound on a part, and which take of it to use. */
function soundLine(node, p) {
  const key = JSON.stringify(p.sound ?? null);
  if (node.key === key) return;
  node.key = key;
  node.hidden = !p.sound;
  if (!p.sound) return;
  const { take, takes, stale } = p.sound;
  const icon = el('span', { title: takes[take] });
  icon.innerHTML = SPEAKER;
  const pick = (i) => { const button = el('button', { type: 'button', textContent: i + 1, title: takes[i], ariaLabel: `Take ${i + 1}`, onclick: (e) => { e.stopPropagation(); if (i !== take) post('/take', { id: p.id, take: i }); } }); button.setAttribute('role', 'radio'); button.setAttribute('aria-checked', i === take); return button; };
  const picks = el('span', { className: 'takes' }, ...takes.map((_, i) => pick(i)));
  picks.setAttribute('role', 'radiogroup');
  picks.setAttribute('aria-label', `Takes for ${p.text}`);
  node.replaceChildren(icon, takes.length > 1 ? el('span', { textContent: 'Take' }) : el('span', { textContent: takes[0], className: 'file' }), ...(takes.length > 1 ? [picks] : []), ...(stale ? [el('span', { className: 'why', textContent: `Out of date: ${stale}` })] : []));
}
function newRow(id) {
  const row = el('li');
  const u = (row.ui = { guides: el('span', { className: 'guides' }), thumb: el('div'), img: el('img', { alt: '' }), bar: el('span', { className: 'bar' }), fill: el('i'), name: el('button', { className: 'name' }), body: el('p', { className: 'body' }), fact: el('div'), sound: el('div', { className: 'sound', hidden: true }), ask: el('button', { className: 'ask', title: 'Write a prompt about this' }), count: el('b') });
  u.bar.append(u.fill);
  u.thumb.append(u.img, u.bar);
  u.ask.innerHTML = PENCIL;
  u.ask.prepend(u.count);
  row.append(u.guides, u.thumb, el('div', {}, u.name, u.body, u.fact, u.sound), u.ask);
  row.onclick = () => choose(id);
  u.ask.onclick = (e) => { e.stopPropagation(); choose(id); $('words').focus(); };
  return row;
}
/** Go to a part and aim the next prompt at all of it. */
function choose(id) {
  const chain = !partOf(id).direction && trail(id).reverse().find((p) => p.start !== undefined);
  if (chain && T.total) goto(chain.start);
  aim = { level: id };
  drawTarget();
}

// ------------------------------------------------------------------ writing a prompt

let aim = { level: 'frame' }; // 'frame', or a part's id
let box = null, drawing = null;
const writing = () => $('words').value.trim() !== '';

let targetKey = '';
function drawTarget() {
  if (!V) return;
  const here = T.total ? partAt(frame) : null;
  if (aim.level !== 'frame' && !partOf(aim.level)) aim = { level: 'frame' };
  const level = aim.level === 'frame' && !here ? 'video' : aim.level;
  const chosen = level === 'frame' ? null : level;
  // Keep the whole path of the frame on offer when the chosen part is on it.
  const path = here && (!chosen || trail(here.id).some((p) => p.id === chosen)) ? trail(here.id) : trail(chosen);
  const options = path.map((p) => [p.id, p.text]);
  if (here && (!chosen || path.at(-1).id === here.id)) options.push(['frame', wantPlay ? 'This frame' : box ? `Frame ${frame}, boxed area` : `Frame ${frame}`]);
  const key = JSON.stringify([options, level, !!box]);
  if (key === targetKey) return; // rebuilding under the pointer would swallow clicks
  targetKey = key;
  $('target').replaceChildren(...options.flatMap(([to, name], i) => {
    const on = level === to;
    const button = el('button', { type: 'button', textContent: name, title: name, onclick: () => { pause(); aim = { level: to }; drawTarget(); $('words').focus(); } });
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', on);
    return i ? [el('i', { textContent: '›', ariaHidden: 'true' }), button] : [button];
  }));
  set($('hint'), 'textContent', level === 'frame' ? (box ? 'Click the picture to clear the box.' : 'Drag on the picture to box one area.') : level === 'video' ? 'About the whole video.' : partOf(level).direction ? `About this direction, for ${partOf(level).reach}.` : 'About this whole part.');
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
  if (!drawing.moved) { drawing.moved = true; pause(); aim = { level: 'frame' }; }
  box = next;
  Object.assign($('box').style, { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` });
  $('box').hidden = false;
  drawTarget();
});
$('screen').addEventListener('pointerup', () => {
  if (!drawing) return;
  if (drawing.moved) $('words').focus(); else if (box) clearBox(); else if (drawing.playing) pause(); else play();
  drawing = null;
});

$('words').addEventListener('focus', () => { if (wantPlay) pause(); });
async function submit(send) {
  const text = $('words').value.trim();
  if (!text) return $('words').focus();
  const body = { text, send };
  if (aim.level === 'frame' && T.total) {
    const seg = segAt(frame);
    Object.assign(body, { node: partAt(frame).id, frame: { clip: seg.id, local: frame - seg.start }, region: box });
  } else body.node = aim.level === 'frame' ? 'video' : aim.level;
  if (!(await post('/prompts', body))) return; // keep the words if it did not go through
  $('words').value = '';
  clearBox();
  drawTarget();
  if (send && V.agent === 'away') toast('Sent. No agent is connected, so it waits until you run /videospec.');
}
$('composer').onsubmit = (e) => { e.preventDefault(); submit(false); };
$('send').onclick = () => submit(true);
$('words').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(e.ctrlKey || e.metaKey); }
  if (e.key === 'Escape') $('words').blur();
};

// ------------------------------------------------------------------ prompts already made

const cards = new Map();
const ORDER = { draft: 0, sent: 1, seen: 1, done: 2 };
const STATES = { sent: 'Sent. Waiting for the agent to pick it up.', seen: 'The agent is working on this.' };
const changesList = (changes) => el('div', { className: 'changes' }, ...changes.map((c) => el(c.sign === '-' ? 'del' : 'ins', { textContent: c.text.trim().replace(/^(?:[-*+]|\d+[.)]|#+)\s+/, '') })));

function drawPrompts() {
  const drafts = V.prompts.filter((p) => p.state === 'draft');
  const edited = V.specEdits.length > 0 && !V.specSent;
  const waiting = drafts.length + (edited ? 1 : 0);
  $('send-all').hidden = !waiting;
  $('send-all').textContent = waiting > 1 ? `Send all ${waiting}` : 'Send';
  $('no-prompts').hidden = V.prompts.length > 0 || edited || V.specSent;

  const edits = $('spec-edits');
  edits.hidden = !V.specEdits.length;
  if (V.specEdits.length) {
    edits.replaceChildren(el('strong', { textContent: 'You edited the spec' }), changesList(V.specEdits.slice(0, 12)),
      ...(V.specEdits.length > 12 ? [el('div', { className: 'state', textContent: `and ${V.specEdits.length - 12} more lines` })] : []),
      V.specSent ? el('div', { className: 'state', textContent: STATES.sent }) : el('div', { className: 'row' }, el('button', { textContent: 'Send', onclick: () => post('/send', { ids: [], spec: true }) })));
  }

  const list = [...V.prompts].sort((x, y) => ORDER[x.state] - ORDER[y.state] || (x.state === 'done' ? y.doneAt - x.doneAt : x.at - y.at));
  list.forEach((p, i) => {
    let card = cards.get(p.id);
    const key = JSON.stringify([p.state, p.reply, p.spec, spot(p)?.start]);
    if (!card || card.key !== key) {
      const fresh = newCard(p);
      fresh.key = key;
      card?.replaceWith(fresh);
      cards.set(p.id, (card = fresh));
    }
    if ($('cards').children[i] !== card) $('cards').insertBefore(card, $('cards').children[i] ?? null);
  });
  for (const [id, card] of cards) if (!list.some((p) => p.id === id)) { card.remove(); cards.delete(id); }
}
function newCard(p) {
  const s = spot(p);
  const name = p.where.at(-1);
  const where = el('button', { className: 'where', type: 'button', onclick: () => visit(p) },
    p.still ? el('img', { src: p.still, alt: '' }) : null,
    el('span', {}, el('strong', { textContent: p.frame ? `Frame ${s ? s.start : p.frame.global}` : name }), p.frame ? el('small', { textContent: name }) : p.where.length > 1 ? el('small', { textContent: p.where.at(-2) }) : null));
  const card = el('li', { className: `card ${p.state}` }, where);
  if (p.state === 'draft') {
    const words = el('textarea', { className: 'said', value: p.text, rows: 1, ariaLabel: 'Prompt text' });
    words.onchange = () => (words.value.trim() ? post(`/prompts/${p.id}`, { text: words.value }, 'PATCH') : (words.value = p.text));
    card.append(words, el('div', { className: 'row' },
      el('button', { className: 'bare', textContent: 'Delete', onclick: () => post(`/prompts/${p.id}`, {}, 'DELETE') }),
      el('button', { textContent: 'Send', onclick: () => post('/send', { ids: [p.id] }) })));
  } else {
    card.append(el('p', { className: 'said', textContent: p.text }));
    if (p.state === 'done') card.append(el('p', { className: 'reply', textContent: p.reply || 'Done.' }));
    else card.append(el('p', { className: 'state', textContent: STATES[p.state] }));
    if (p.spec?.length) card.append(el('p', { className: 'state', textContent: 'The agent updated the spec:' }), changesList(p.spec));
  }
  return card;
}
function visit(p) {
  const s = spot(p);
  if (s) goto(s.start); else if (partOf(p.node)?.direction) choose(p.node); else toast('That part is not in the video right now.');
}
$('send-all').onclick = () => post('/send', { spec: true });

// ------------------------------------------------------------------ full quality render

let scope = 'video';
const radio = (name, value, text, checked, onchange) => el('label', { title: text }, el('input', { type: 'radio', name, value, checked, onchange }), text);
const picked = (name) => Number(document.querySelector(`[name=${name}]:checked`).value);
const choices = (id, name, values, now, text = String) => $(id).replaceChildren($(id).firstElementChild, ...[...new Set([...values, now])].sort((x, y) => x - y).map((v) => radio(name, v, text(v), v === now)));
const sizes = (id, name, values, now) => choices(id, name, values, now, (h) => (h === 2160 ? '4K' : `${h}p`));
$('open-render').onclick = () => {
  sizes('heights', 'height', [720, 1080, 1440, 2160, Math.min(...V.size)], V.full ?? Math.min(...V.size));
  const here = T.total ? trail(partAt(frame)?.id).filter((p) => p.clip || p.id !== 'video') : [];
  scope = 'video';
  $('scope').replaceChildren($('scope').firstElementChild, radio('scope', 'video', 'Whole video', true, () => (scope = 'video')), ...here.filter((p) => p.start !== undefined && !p.inside).map((p) => radio('scope', p.id, p.text, false, () => (scope = p.id))));
  $('render-note').textContent = !T.total ? 'Nothing has been rendered yet.' : V.parts.some((p) => p.job || p.stale || p.sound?.stale) ? 'Some parts are still changing. This uses each part as it is now.' : 'Saved to the renders folder next to your spec.';
  $('start-render').disabled = !T.total;
  $('render-dialog').showModal();
};
$('render-dialog').onclose = () => {
  if ($('render-dialog').returnValue === 'go') post('/final', { height: picked('height'), id: scope });
  $('render-dialog').returnValue = '';
};
function drawFinal() {
  const f = V.final, percent = f && `${Math.round(f.progress * 100)}%`;
  $('open-render').disabled = $('render-frame').disabled = f?.state === 'rendering';
  seen ??= new Set([f?.stamp]); // one from before this page opened is no news
  const cancel = () => el('button', { className: 'bare', textContent: 'Cancel', onclick: () => post('/cancel') });
  const at = f?.frame && T.segs.find((s) => s.id === f.frame.clip && s.ver === f.frame.ver);
  $('final').replaceChildren(...(!f ? [] : f.state === 'failed' ? [el('span', { className: 'bad', textContent: `Render failed: ${f.error}`, title: f.error })]
    : f.frame ? (f.state === 'rendering' ? [...(onScreen(f.frame) ? [] : [el('span', { textContent: `Rendering ${f.title.toLowerCase()}, ${percent}` })]), cancel()]
      : at && !seen.has(f.stamp) ? [el('button', { textContent: `Show ${f.title.toLowerCase()}`, title: `Saved as ${f.path}`, onclick: () => goto(at.start + f.frame.local) })] : [])
    : f.state === 'rendering' ? [el('span', { textContent: `Rendering ${f.height}p, ${percent}` }), cancel()]
    : [el('a', { href: `/renders/${encodeURIComponent(f.file)}?${f.stamp}`, target: '_blank', textContent: `Open ${f.file}`, title: f.path })]));
}

/** A frame rendered at full quality takes the place of the preview whenever you stop on it. */
let seen = null, wasOn = false; // the ones already shown, which need no link
const onScreen = (f) => { const seg = !wantPlay && T.total ? segAt(frame) : null; return !!seg && seg.id === f.clip && seg.ver === f.ver && frame - seg.start === f.local; };
function drawSharp() {
  const image = $('sharp'), f = V.final, done = V.frames?.find(onScreen), mine = !!f?.frame && onScreen(f.frame);
  const src = done ? `/renders/${encodeURIComponent(done.file)}?${done.stamp}` : null;
  if (src && image.getAttribute('src') !== src) { image.hidden = true; image.src = src; }
  const shown = !!src && image.complete && image.naturalWidth > 0;
  set(image, 'hidden', !shown);
  const busy = mine && f.state === 'rendering', percent = busy && f.progress ? `, ${Math.round(f.progress * 100)}%` : '';
  set($('badge'), 'textContent', busy ? (f.whole ? `Rendering all ${f.whole} frames of this part to get this one${percent}` : `Rendering this frame at ${f.height}p${percent}`) : shown ? `${done.height}p` : '');
  set($('badge'), 'hidden', !busy && !shown);
  if (shown && seen && !seen.has(done.stamp)) { seen.add(done.stamp); drawFinal(); }
  if (wasOn !== mine) { wasOn = mine; drawFinal(); }
}
$('sharp').onload = () => drawSharp();
$('render-frame').onclick = () => { pause(); const seg = segAt(frame); if (seg) post('/frame', { height: V.full, clip: seg.id, local: frame - seg.start }); };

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
$('back').onclick = () => goto(frame - 1);
$('forward').onclick = () => goto(frame + 1);
$('prev-part').onclick = () => { const s = segAt(frame); if (s) goto(frame > s.start ? s.start : (segAt(s.start - 1)?.start ?? 0), { keepPlaying: true }); };
$('next-part').onclick = () => { const s = segAt(frame); if (s && s.start + s.frames < T.total) goto(s.start + s.frames, { keepPlaying: true }); };
$('frame').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); goto(parseInt($('frame').value, 10) || 0); $('frame').blur(); } };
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

let scrubbing = false;
const scrub = (e) => { const r = $('strip').getBoundingClientRect(); goto(Math.floor(((e.clientX - r.left) / r.width) * T.total)); };
$('strip').addEventListener('pointerdown', (e) => { if (e.button) return; scrubbing = true; $('strip').setPointerCapture(e.pointerId); scrub(e); });
$('strip').addEventListener('pointermove', (e) => { if (scrubbing) scrub(e); });
for (const type of ['pointerup', 'pointercancel']) $('strip').addEventListener(type, () => { scrubbing = false; });

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
  const step = e.shiftKey ? 10 : 1;
  if (e.key === 'ArrowLeft') goto(frame - step);
  else if (e.key === 'ArrowRight') goto(frame + step);
  else if (e.key === ' ' && !e.target.matches('button')) $('play').onclick();
  else return;
  e.preventDefault();
});
new ResizeObserver(() => { if (V) drawFilm(); }).observe($('film'));

// ------------------------------------------------------------------ live

const AGENT = { ready: 'Agent is ready', working: 'Agent is working', away: 'No agent connected' };
function draw() {
  document.title = V.title;
  document.documentElement.style.setProperty('--shape', `${V.size[0]} / ${V.size[1]}`);
  document.documentElement.style.setProperty('--ratio', V.size[0] / V.size[1]);
  $('title').textContent = V.title;
  $('agent').textContent = AGENT[V.agent];
  $('agent').dataset.state = V.agent;
  $('agent').title = V.agent === 'away' ? 'Run /videospec in your agent. Anything you send waits until then.' : '';
  $('sound').hidden = !V.timeline.audio;
  $('open-settings').hidden = V.full === undefined; // a server from before settings
  $('render-frame').hidden = V.full === undefined || !V.timeline.total;
  drawTree();
  drawFinal();
  if (V.timeline.version !== T.version && V.timeline.version !== draw.asked) { draw.asked = V.timeline.version; load(V.timeline); }
  drawFilm();
  drawPrompts();
  settle();
  drawPlayer();
  shownFrame = null;
  drawPosition();
}
const live = new EventSource('/events');
live.addEventListener('state', (e) => { V = JSON.parse(e.data); draw(); });
live.addEventListener('progress', (e) => {
  const { id, progress } = JSON.parse(e.data);
  const p = V && partOf(id), row = rows.get(id);
  if (!p?.job || !row) return;
  p.progress = progress;
  row.ui.fill.style.transform = `scaleX(${progress})`;
  fact(row.ui.fact, p);
});
live.addEventListener('final', (e) => { V.final = JSON.parse(e.data); drawFinal(); drawSharp(); });
live.onerror = () => { $('agent').textContent = 'Lost the videospec server. Reconnecting.'; $('agent').dataset.state = 'away'; };
