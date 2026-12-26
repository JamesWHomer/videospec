// What renders: in words, and in the queue menu, which has one row for each render in the order they run.

const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };
const UP = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.5h10M8 13.5V6M4.8 8.8L8 5.6l3.2 3.2"/></svg>';
const CROSS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

export const lasts = (s) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : [`${Math.floor(Math.round(s / 60) / 60)} h`, Math.round(s / 60) % 60 && `${Math.round(s / 60) % 60} min`].filter(Boolean).join(' '));
/** What was switched off in a picture, to say after what it is: ", without motion blur and steam". */
export const without = (labels = []) => { const all = labels.map((l) => (/^.[a-z]/.test(l) ? l[0].toLowerCase() + l.slice(1) : l)); return all.length ? `, without ${[all.slice(0, -1).join(', '), all.at(-1)].filter(Boolean).join(' and ')}` : ''; };
const pct = (n) => `${Math.round(n * 100)}%`;
const short = (s) => (s.length > 34 ? `${s.slice(0, 33).trimEnd()}…` : s);

// Every report says a slightly other time. Shown as they come, the numbers would jump. So each counts down by itself
// and gives way to the news little by little, and a bar never goes back.
const clocks = new Map(), bars = new Map();
const nowIs = () => performance.now() / 1000, runOf = (r) => `${r.key} ${r.quality} ${r.run}`;
function hear(key, seconds) {
  if (seconds === undefined) { clocks.delete(key); return; }
  const now = nowIs(), end = now + seconds, c = clocks.get(key);
  if (!c || now - c.heard > 10) clocks.set(key, { end, heard: now });
  else { c.end += (end - c.end) * (1 - Math.exp((c.heard - now) / 3)); c.heard = now; }
}
function told(key) {
  const c = clocks.get(key), s = c ? c.end - nowIs() : 0;
  if (s < 1) return null;
  const by = s < 10 ? 1 : s < 90 ? 5 : s < 5400 ? 60 : 300, round = Math.max(1, Math.round(s / by) * by);
  if (!(c.shown < round && s < c.shown * 1.25)) c.shown = round; // not up again for a trifle
  return `about ${lasts(c.shown)}`;
}
/** How long a row of the queue still takes, when that is known. */
export const leftOf = (r) => told(`${runOf(r)} left`);
/** The same in a word or two, for where there is little room. */
export function inShort(r) {
  const p = progressOf(r);
  return r.work === 'rendering' ? [p ? pct(p) : 'under way', told(`${runOf(r)} left`)?.replace('about ', '')].filter(Boolean).join(', ') : r.work === 'paused' ? 'paused' : 'waiting';
}
export const progressOf = (r) => Math.max(bars.get(runOf(r)) ?? 0, r.progress ?? 0);

/** How a row of the queue goes, in plain words. `paused` is whether the human paused rendering. */
export function words(r, paused = false) {
  const p = progressOf(r), left = told(`${runOf(r)} left`), starts = told(`${runOf(r)} starts`);
  if (r.work === 'rendering') return r.quiet > 180 ? `No sign of it for ${lasts(r.quiet)}` : [p ? `Drawing ${pct(p)}` : 'Under way', r.of && `${r.done} of ${r.of}`, left && `${left} left`].filter(Boolean).join(', ');
  if (r.work === 'paused' && (r.after?.yours || r.outside)) return `Paused${p ? ` at ${pct(p)}` : ''}${r.after ? ' while your picture is drawn' : r.why ? `: ${r.why}` : ''}${r.after && starts ? `, goes on in ${starts}` : ''}`;
  const before = r.after && `${short(r.after.what)}${r.after.progress ? ` (${pct(r.after.progress)})` : ''}${r.more ? ` and ${r.more} more` : ''}`;
  if (r.work === 'paused' || (before && p)) return `Held${p ? ` at ${pct(p)}` : ''}${before ? ` for ${before}${starts ? `, goes on in ${starts}` : ''}` : paused ? ' while rendering is paused' : ''}`;
  if (!before && !r.why) return r.outside ? `Waiting${starts ? `, starts in ${starts}` : ''}` : paused ? 'Waiting while rendering is paused' : 'Starts next';
  return `${r.why ? `Waiting: ${r.why}` : `Waiting for ${before}`}${starts ? `, starts in ${starts}` : ''}`;
}

/** The menu. `act(key, what)` does something with a row: 'front' or 'stop'. */
export function menu({ button, panel, act }) {
  const list = panel.querySelector('ol'), none = panel.querySelector('p'), items = new Map();
  let rows = [], paused = false, moved = false;
  const isOpen = () => panel.matches(':popover-open');
  /** While the pointer or the keyboard is on the list, every row stays where it is. */
  const inUse = () => list.matches(':hover') || list.contains(document.activeElement);

  function item(key) {
    const u = { what: make('strong'), quality: make('small'), state: make('p'), bar: make('i'), front: make('button', { type: 'button', className: 'icon', innerHTML: UP }), stop: make('button', { type: 'button', className: 'icon', innerHTML: CROSS }) };
    const node = make('li', {}, make('div', {}, u.what, u.quality), u.front, u.stop, u.state, make('span', { className: 'bar' }, u.bar));
    const press = (what) => async (e) => {
      if (e.detail) e.currentTarget.blur(); // a click with the mouse does not keep the list in use
      if (what === 'stop') u.stopped = true;
      if (!(await act(key, what))) u.stopped = false; else if (what === 'front') moved = true;
    };
    u.front.onclick = press('front');
    u.stop.onclick = press('stop');
    return { node, u };
  }
  function draw() {
    if (!isOpen()) return;
    const now = new Map(rows.map((r) => [r.key, r])), here = [...list.children].map((n) => n.key), used = inUse();
    const keys = used && !moved ? [...here, ...rows.map((r) => r.key).filter((k) => !here.includes(k))] : [...now.keys()];
    for (const key of keys) {
      if (!items.has(key)) items.set(key, item(key));
      const { node, u } = items.get(key), r = now.get(key);
      node.key = key;
      node.classList.toggle('over', !r);
      u.front.disabled = u.stop.disabled = !r;
      if (!r) { set(u.state, 'textContent', u.stopped ? 'Stopped' : 'Done'); continue; } // it leaves when the pointer does
      u.stopped = false;
      const drawing = r.work === 'rendering', p = progressOf(r);
      node.dataset.state = r.work;
      set(u.what, 'textContent', r.what);
      set(u.what, 'title', r.what);
      set(u.quality, 'textContent', (r.quality ?? '').replace(/(\d+)x(\d+)/, '$1 × $2'));
      const say = words(r, paused);
      set(u.state, 'textContent', say);
      set(u.state, 'title', say);
      u.bar.parentNode.style.visibility = drawing || p ? '' : 'hidden';
      u.bar.style.transform = `scaleX(${p})`;
      set(u.front, 'hidden', drawing || !!r.outside);
      set(u.stop, 'hidden', !!r.outside);
      set(u.front, 'title', 'Draw this first');
      set(u.stop, 'title', r.quality === 'better' || r.quality === 'preview' ? 'Stop this. What is in the video stays' : 'Stop this');
      u.front.setAttribute('aria-label', `Draw ${r.what} first`);
      u.stop.setAttribute('aria-label', `Stop ${r.what}`);
    }
    const nodes = keys.map((k) => items.get(k).node), focus = document.activeElement;
    if (nodes.length !== list.children.length || nodes.some((n, i) => list.children[i] !== n)) {
      list.replaceChildren(...nodes);
      if (list.contains(focus) && document.activeElement !== focus) focus.focus(); // it was moved with its row
    }
    for (const key of items.keys()) if (!keys.includes(key)) items.delete(key);
    set(none, 'hidden', keys.length > 0);
  }
  function drawButton() {
    const first = rows.find((r) => r.work === 'rendering'), p = first && progressOf(first);
    set(button, 'hidden', !rows.length && !isOpen());
    set(button.querySelector('span'), 'textContent', first ? `${short(first.what)}${p ? ` ${pct(p)}` : ''}` : rows.length ? (paused ? 'Paused' : 'Waiting') : '');
    set(button.querySelector('b'), 'textContent', String(rows.length || ''));
    button.setAttribute('aria-label', rows.length === 1 ? 'Queue: 1 render' : `Queue: ${rows.length} renders`);
  }
  list.addEventListener('pointerleave', () => setTimeout(draw));
  list.addEventListener('focusout', () => setTimeout(draw));
  panel.addEventListener('toggle', () => { draw(); drawButton(); });
  return {
    take(next, isPaused) {
      rows = next;
      paused = isPaused;
      const live = new Set();
      for (const r of rows) {
        const run = runOf(r);
        live.add(run);
        bars.set(run, progressOf(r));
        hear(`${run} left`, r.left);
        hear(`${run} starts`, r.starts);
      }
      for (const run of bars.keys()) if (!live.has(run)) bars.delete(run);
      for (const [key, c] of clocks) if (nowIs() - c.heard > 60) clocks.delete(key);
      draw();
      moved = false;
      drawButton();
    },
    draw,
  };
}
