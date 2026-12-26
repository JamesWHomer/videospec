// The moment on screen, drawn live by the part's own renderer: to fly through, or to see one boxed area large.
import { warp } from '/warp.js';

const KEYS = { w: [0, 0, 1], s: [0, 0, -1], a: [-1, 0, 0], d: [1, 0, 0], e: [0, 1, 0], q: [0, -1, 0], arrowup: [0, 0, 1], arrowdown: [0, 0, -1], arrowleft: [-1, 0, 0], arrowright: [1, 0, 0] };
const PACE = 1.2, HURRY = 4; // metres a second, and how many times that with Shift
export const page = Math.random().toString(36).slice(2); // so that two open pages do not steer each other
const make = (tag, props) => Object.assign(document.createElement(tag), props);

/** Pictures of `at` as they come: `each(head, bytes)`, until `signal` stops it. Throws what went wrong. */
async function watch(at, signal, each) {
  const res = await fetch('/fly', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page, ...at }), signal });
  if (!res.ok) throw new Error((await res.json()).error);
  const from = res.body.getReader(), text = new TextDecoder();
  let data = new Uint8Array(1 << 22), have = 0, need = null, any = false;
  for (;;) {
    const { done, value } = await from.read();
    if (done) throw new Error(any ? 'The scene closed.' : 'The scene could not be opened.');
    if (have + value.length > data.length) { const more = new Uint8Array((have + value.length) * 2); more.set(data.subarray(0, have)); data = more; }
    data.set(value, have);
    have += value.length;
    let used = 0;
    for (;;) {
      if (!need) {
        const end = data.subarray(used, have).indexOf(10);
        if (end < 0) break;
        need = JSON.parse(text.decode(data.subarray(used, used + end)));
        used += end + 1;
        if (need.error) throw new Error(need.error);
      }
      if (have - used < need.bytes) break;
      any = true;
      each(need, data.subarray(used, used + need.bytes));
      used += need.bytes;
      need = null;
    }
    if (used) { data.copyWithin(0, used, have); have -= used; }
  }
}
const reason = (e) => (e instanceof TypeError ? 'The videospec server is not running.' : e.message);

const turned = (v, axis, a) => { // v around axis
  const c = Math.cos(a), s = Math.sin(a), d = (v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2]) * (1 - c);
  return [v[0] * c + (axis[1] * v[2] - axis[2] * v[1]) * s + axis[0] * d, v[1] * c + (axis[2] * v[0] - axis[0] * v[2]) * s + axis[1] * d, v[2] * c + (axis[0] * v[1] - axis[1] * v[0]) * s + axis[2] * d];
};
/** `camera` turned left and up by some angles, then moved right, up and forward. It never tips over. */
export function moved(camera, upward, [left, up], [x, y, z]) {
  let right = camera.slice(0, 3), top = camera.slice(4, 7), back = camera.slice(8, 11);
  if (left) [right, top, back] = [right, top, back].map((v) => turned(v, upward, left));
  if (up) {
    const [t, b] = [top, back].map((v) => turned(v, right, up)), steep = -(b[0] * upward[0] + b[1] * upward[1] + b[2] * upward[2]);
    if (Math.abs(steep) < 0.995) [top, back] = [t, b];
  }
  const eye = [0, 1, 2].map((i) => camera[12 + i] + right[i] * x + upward[i] * y - back[i] * z);
  return [...right, 0, ...top, 0, ...back, 0, ...eye, 1];
}

/** Fly from the moment `at`. `ended(why)` is called once, with what went wrong if something did. */
export function fly({ screen, at, ended }) {
  const canvas = make('canvas', { id: 'flight' }), words = make('p', { id: 'live-words', textContent: 'Opening the scene' }), stop = new AbortController(), held = new Set();
  let view = null, first = null, camera = null, told = null, asking = false, before = 0, hurry = false, grabbed = null, over = false, drawn = '', count = 0, since = 0, pace = [0, 0, 0], glide = 0, sharp = '';
  screen.append(canvas, words);
  screen.classList.add('live');
  const end = (why) => {
    if (over) return;
    over = true;
    stop.abort();
    view?.end();
    canvas.remove();
    words.remove();
    screen.classList.remove('live');
    ended(why);
  };
  try { view = warp(canvas); } catch (e) { console.error(e); }
  if (!view) { setTimeout(() => end('This browser cannot show it: it needs WebGL 2.')); return { end }; }

  watch(at, stop.signal, (head, bytes) => {
    if (!first) { first = head; camera = told = head.camera; since = performance.now(); }
    view.add(head, bytes);
    count++;
    sharp = head.samples / head.of > 0.02 && head.samples < head.of ? `Sharpening ${Math.round((100 * head.samples) / head.of)}%` : '';
  }).catch((e) => end(over ? undefined : reason(e)));

  async function tell() {
    if (asking || over || camera === told) return;
    told = camera;
    asking = true;
    try { await fetch('/fly-to', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page, camera }), signal: stop.signal }); } catch { /* it ended */ }
    asking = false;
    tell();
  }

  requestAnimationFrame(function step(time) {
    if (over) return;
    requestAnimationFrame(step);
    const seconds = Math.min(0.1, Math.max(0, time - before) / 1000);
    before = time;
    if (!first) return;
    // Starts and stops softly, like a hand would.
    const want = [0, 0, 0], ease = 1 - Math.exp(-seconds / 0.07);
    for (const key of held) KEYS[key].forEach((d, i) => { want[i] += d * PACE * (hurry ? HURRY : 1); });
    pace = pace.map((v, i) => (Math.abs(want[i] - v) < 0.004 ? want[i] : v + (want[i] - v) * ease));
    const roll = Math.abs(glide) < 0.002 ? glide : glide * ease;
    glide -= roll;
    if (roll || pace.some(Boolean)) camera = moved(camera, first.up, [0, 0], [pace[0] * seconds, pace[1] * seconds, pace[2] * seconds + roll]);
    tell();
    const w = Math.round(canvas.clientWidth * devicePixelRatio), h = Math.round(canvas.clientHeight * devicePixelRatio), now = [w, h, count, ...camera].join();
    if (now !== drawn) {
      drawn = now;
      if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
      view.draw(camera, first.lens);
    }
    const say = [time - since < 8000 && 'W A S D to move, drag to look around, E and Q for up and down, Shift is faster, R goes back, Esc leaves', sharp].filter(Boolean).join('. ');
    if (words.textContent !== say) { words.textContent = say; words.hidden = !say; }
  });

  const mine = { signal: stop.signal };
  let last = null;
  canvas.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); document.activeElement?.blur(); grabbed = e.pointerId; last = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); }, mine);
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== grabbed || !first) return;
    const scale = 1 / (first.lens * canvas.clientWidth); // what is under the pointer stays under it
    camera = moved(camera, first.up, [Math.atan((e.clientX - last[0]) * scale), Math.atan((e.clientY - last[1]) * scale)], [0, 0, 0]);
    last = [e.clientX, e.clientY];
  }, mine);
  for (const kind of ['pointerup', 'pointercancel']) canvas.addEventListener(kind, () => { grabbed = null; }, mine);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (first) glide -= Math.sign(e.deltaY) * 0.2 * (e.shiftKey ? HURRY : 1); }, { ...mine, passive: false });
  document.addEventListener('keydown', (e) => {
    hurry = e.shiftKey;
    if (e.target.matches('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open], :popover-open')) return;
    const key = e.key.toLowerCase();
    if (KEYS[key]) held.add(key);
    else if (key === 'r') { if (first) { camera = first.camera; glide = 0; } } else if (key === 'escape' || key === 'f') end();
    else return; // the page's own keys still work
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { ...mine, capture: true });
  document.addEventListener('keyup', (e) => { hurry = e.shiftKey; held.delete(e.key.toLowerCase()); }, { ...mine, capture: true });
  window.addEventListener('blur', () => { held.clear(); grabbed = null; }, mine);
  return { end };
}

/**
 * The frame on screen, better and better while the video is paused. `show(at)` says which one that is, `hide()` that it
 * is not one any more. The scene stays open meanwhile, so that the next frame of it takes a moment and not seconds.
 */
export function stills({ screen, changed }) {
  const canvas = make('canvas', { id: 'still', hidden: true }), g = canvas.getContext('2d');
  let open = null, want = null, leave = null;
  screen.querySelector('#box').before(canvas); // under what is drawn on the picture
  /** With `keep` the last picture stays until the next one or `hide`, but its scene closes. */
  const end = (keep) => { clearTimeout(leave); open?.stop.abort(); open = want = null; if (keep !== true) canvas.hidden = true; changed(null); };
  return {
    end,
    show(at) {
      if (want && want.clip === at.clip && want.local === at.local) return;
      clearTimeout(leave);
      if (open && open.clip !== at.clip) end();
      want = at;
      canvas.hidden = true;
      if (open) { fetch('/fly-to', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page, frame: at.local }) }).catch(() => {}); return; }
      const mine = (open = { clip: at.clip, stop: new AbortController() });
      watch({ clip: at.clip, local: at.local, still: true }, mine.stop.signal, (head, bytes) => {
        if (open !== mine || !want || head.frame !== want.local || head.samples < at.from) return; // the first ones are worse than the preview
        if (canvas.width !== head.width || canvas.height !== head.height) Object.assign(canvas, { width: head.width, height: head.height });
        g.putImageData(new ImageData(new Uint8ClampedArray(bytes.subarray(0, head.width * head.height * 4)), head.width, head.height), 0, 0);
        canvas.hidden = false;
        changed({ samples: head.samples, of: head.of, width: head.width, height: head.height });
      }).catch(() => { if (open === mine) end(); });
    },
    hide() { canvas.hidden = true; if (!want) return; want = null; changed(null); clearTimeout(leave); leave = setTimeout(end, 45e3); },
  };
}

/**
 * One boxed area as large as it fits: enlarged from `source`, a video or a picture, at once. With `at`, a moment of a part
 * that can be drawn live, it is then drawn anew here, sharper and sharper. Without, whoever opened it has better pictures
 * to `show`, and to `say` how that goes; with `again` there is a button to try once more. `less` says what is switched off in it.
 */
export function closeup({ screen, source, box, at, less = '', again, ended }) {
  const canvas = make('canvas', { id: 'closeup', title: 'Click to go back' }), text = make('span'), retry = make('button', { type: 'button', textContent: 'Try again', hidden: true }), words = make('p', { id: 'live-words' }), stop = new AbortController(), g = canvas.getContext('2d');
  let over = false, begun = false;
  words.append(text, retry);
  const say = (what, again) => { if (text.textContent !== what) text.textContent = what; retry.hidden = !again; retry.onclick = again ?? null; };
  const end = () => {
    if (over) return;
    over = true;
    stop.abort();
    canvas.remove();
    words.remove();
    screen.classList.remove('live');
    ended();
  };
  /** Draw `part` of a picture or video, all of its pixels there. */
  const show = (image, part = { x: 0, y: 0, w: 1, h: 1 }) => {
    const wide = image.videoWidth ?? image.naturalWidth, high = image.videoHeight ?? image.naturalHeight, from = [part.x * wide, part.y * high, Math.max(1, part.w * wide), Math.max(1, part.h * high)], k = Math.min(1600 / from[2], 1000 / from[3]);
    Object.assign(canvas, { width: Math.round(from[2] * k), height: Math.round(from[3] * k) });
    g.imageSmoothingQuality = 'high';
    g.drawImage(image, ...from, 0, 0, canvas.width, canvas.height);
  };
  show(source, box);
  screen.append(canvas, words);
  screen.classList.add('live');
  const mine = { signal: stop.signal };
  canvas.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); }, mine);
  canvas.addEventListener('click', end, mine);
  retry.addEventListener('pointerdown', (e) => e.stopPropagation(), mine); // or it would begin a new box
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('dialog[open], :popover-open')) { e.preventDefault(); e.stopImmediatePropagation(); document.activeElement?.blur(); end(); } }, { ...mine, capture: true });
  if (at) {
    watch({ ...at, box: [box.x, box.y, box.w, box.h] }, stop.signal, (head, bytes) => {
      begun = true;
      if (canvas.width !== head.width || canvas.height !== head.height) Object.assign(canvas, { width: head.width, height: head.height });
      g.putImageData(new ImageData(new Uint8ClampedArray(bytes.subarray(0, head.width * head.height * 4)), head.width, head.height), 0, 0);
      say(head.samples < head.of ? `Sharpening ${Math.round((100 * head.samples) / head.of)}%${less}. Esc goes back` : `Full quality${less}. Esc goes back`);
    }).catch((e) => { if (over) return; begun = true; say(`${reason(e)} This is the preview.`, () => { end(); again(); }); });
  }
  return { end, say, show, begun: () => begun };
}
