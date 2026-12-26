// A grid of neighbouring frames: the menu that says which, and the grid itself in the place of the picture.
import { lasts, leftOf, without, words } from '/queue.js';

const MOST = { across: 10, down: 8, gap: 999 }, FIRST = { across: 6, down: 3, gap: 1, at: null, full: false, area: true };
const BETWEEN = 3, WHOLE = { x: 0, y: 0, w: 1, h: 1 };

/** Where the current frame sits, [column, row]: where the human put it, or else in the middle. */
export const seat = ({ across, down, at }) => (at ? [Math.min(at[0], across - 1), Math.min(at[1], down - 1)] : [(across - 1) >> 1, (down - 1) >> 1]);
/** The frames of a grid, row after row, around the one at `now`. Null where the video has not begun yet or is over. */
export function framesOf(choice, now, total) {
  const [x, y] = seat(choice), here = y * choice.across + x;
  return Array.from({ length: choice.across * choice.down }, (_, i) => { const f = now + (i - here) * choice.gap; return f >= 0 && f < total ? f : null; });
}
/** How large the cells can be in some room, all of one shape (width / height). */
export function fit({ across, down }, shape, width, height) {
  const w = Math.max(8, Math.floor(Math.min((width - (across - 1) * BETWEEN) / across, ((height - (down - 1) * BETWEEN) / down) * shape)));
  return { w, h: Math.max(4, Math.floor(w / shape)) };
}
const nth = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
const some = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** What full quality takes, from what the server says of it: { ms, there, stay, off }. */
export function takes(said, count) {
  if (!said) return '';
  const stay = said.stay ? `, ${said.stay} stay${said.stay === 1 ? 's' : ''} as the preview` : '', less = without(said.off);
  if (said.there + said.stay >= count && said.there) return `Full quality: ${said.stay ? `${said.there} are` : 'all are'} there already${less}${stay}`;
  if (said.stay >= count) return 'Full quality: not possible here, these parts can only be drawn as a whole';
  const s = said.ms / 1000, round = s < 10 ? 1 : s < 90 ? 5 : 1;
  return `Full quality: ${said.ms === undefined ? 'time not known yet' : said.ms < 1000 ? 'there in a moment' : `about ${lasts(Math.max(1, Math.round(s / round) * round))}`}${said.there ? `, ${said.there} there already` : ''}${less}${stay}`;
}

const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };
const CROSS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

/**
 * `button` opens `panel`, the grid goes into `room`. `now()` gives what is on screen: { V, T, frame, box, src, wide, clock }.
 * `ready()` waits until the choices are saved, `pause()` stops the video, `clear()` also takes away what else is in the place of the picture, `goTo(clip, local)` shows a frame.
 */
export function gridMenu({ button, panel, room, now, post, ready, pause, clear, goTo, changed }) {
  const field = (name) => panel.querySelector(`[name="${name}"]`), seats = panel.querySelector('.seats'), says = panel.querySelector('.says'), time = panel.querySelector('.time');
  let choice = FIRST, touched = false, saving, asking, sheet = null;

  // ---------------- the menu
  /** What this choice comes to, for what is on screen. */
  function plan() {
    const { V, T, frame, box } = now(), area = choice.area && box ? { x: box.x, y: box.y, w: box.w, h: box.h } : WHOLE, shape = (area.w * V.size[0]) / (area.h * V.size[1]), list = framesOf(choice, frame, T.total);
    const cells = list.flatMap((f, at) => { const s = f !== null && T.segs.find((x) => f >= x.start && f < x.start + x.frames); return s ? [{ at, f, clip: s.id, local: f - s.start }] : []; });
    const size = fit(choice, shape, room.clientWidth, room.clientHeight - 44), scale = (V.full ?? Math.min(...V.size)) / Math.min(...V.size);
    // Out of a whole frame a small area would be too coarse for its cell. Then a command that can draws only the area, larger.
    const close = area !== WHOLE && area.w * V.size[0] * scale < size.w * devicePixelRatio ? [area.x, area.y, area.w, area.h] : undefined;
    return { list, cells, area, shape, close, scale, order: [...cells].sort((a, b) => Math.abs(a.f - frame) - Math.abs(b.f - frame) || a.f - b.f) };
  }
  const asked = ({ order, close }) => ({ frames: order.map(({ clip, local }) => ({ clip, local })), box: close });
  function draw() {
    const { T, box, clock } = now(), p = plan(), [x, y] = seat(choice);
    for (const name of ['across', 'down', 'gap']) {
      const input = field(name), [less, more] = input.parentNode.querySelectorAll('button');
      if (document.activeElement !== input || Number(input.value) !== choice[name]) input.value = choice[name];
      less.disabled = choice[name] <= 1;
      more.disabled = choice[name] >= MOST[name];
    }
    const cell = Math.min(116 / choice.across, (84 / choice.down) * p.shape), had = seats.contains(document.activeElement);
    seats.style.gridTemplateColumns = `repeat(${choice.across}, ${Math.max(5, Math.floor(cell - 2))}px)`;
    seats.style.gridAutoRows = `${Math.max(4, Math.floor((cell - 2) / p.shape))}px`;
    seats.replaceChildren(...p.list.map((f, i) => {
      const at = [i % choice.across, Math.floor(i / choice.across)], on = at[0] === x && at[1] === y, b = make('button', { type: 'button', tabIndex: on ? 0 : -1, className: f === null ? 'none' : '', title: on ? 'The current frame' : 'Put the current frame here', onclick: () => sit(at) });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', on);
      b.setAttribute('aria-label', `Row ${at[1] + 1}, column ${at[0] + 1}`);
      return b;
    }));
    if (had) seats.querySelector('[aria-checked="true"]').focus();
    for (const r of panel.querySelectorAll('[name="quality"]')) r.checked = (r.value === 'full') === choice.full;
    set(panel.querySelector('.area'), 'hidden', !box);
    field('area').checked = choice.area;
    const film = p.cells;
    set(says, 'textContent', film.length ? `${some(film.length, 'frame')}${choice.gap > 1 ? `, every ${nth(choice.gap)}` : ''}, ${clock(film[0].f)}${film.length > 1 ? ` to ${clock(film.at(-1).f)}` : ''}` : '');
    panel.querySelector('[type="submit"]').disabled = !T.total;
    clearTimeout(asking);
    asking = setTimeout(async () => { // a question, so when it fails there is just no answer
      await ready();
      const said = await fetch('/grid', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...asked(p), ask: true }) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (panel.matches(':popover-open')) set(time, 'textContent', takes(said, film.length));
    }, 100);
  }
  function choose(what) {
    choice = { ...choice, ...what };
    touched = true;
    clearTimeout(saving);
    saving = setTimeout(() => post('/settings', { grid: choice }), 250);
    draw();
  }
  function sit([x, y]) {
    const [mx, my] = seat({ ...choice, at: null });
    choose({ at: x === mx && y === my ? null : [x, y] }); // the middle stays the middle when the grid gets another size
  }
  for (const name of ['across', 'down', 'gap']) {
    const input = field(name), [less, more] = input.parentNode.querySelectorAll('button'), to = (n) => choose({ [name]: Math.max(1, Math.min(MOST[name], n)) });
    less.onclick = () => to(choice[name] - 1);
    more.onclick = () => to(choice[name] + 1);
    input.oninput = () => { const n = parseInt(input.value, 10); if (n >= 1) to(n); };
    input.onblur = () => { input.value = choice[name]; };
    input.onfocus = () => input.select();
    input.onkeydown = (e) => { const by = { ArrowUp: 1, ArrowDown: -1 }[e.key]; if (by) { e.preventDefault(); to(choice[name] + by); } };
  }
  seats.onkeydown = (e) => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], [x, y] = seat(choice);
    if (!by) return;
    e.preventDefault();
    sit([Math.max(0, Math.min(choice.across - 1, x + by[0])), Math.max(0, Math.min(choice.down - 1, y + by[1]))]);
  };
  for (const r of panel.querySelectorAll('[name="quality"]')) r.onchange = () => choose({ full: r.value === 'full' });
  field('area').onchange = () => choose({ area: field('area').checked });
  /** Above its button, without having to know how high it is, so that it can be done before it shows. */
  function place() {
    const r = button.getBoundingClientRect(), up = Math.max(10, Math.min(innerHeight - 360, innerHeight - r.top + 8));
    Object.assign(panel.style, { left: `${Math.max(10, Math.min(innerWidth - 326, r.left - 14))}px`, bottom: `${up}px`, maxHeight: `${innerHeight - up - 10}px` });
  }
  panel.addEventListener('beforetoggle', (e) => {
    if (e.newState !== 'open') return;
    pause(); // or the current frame would run away
    if (!touched) choice = { ...FIRST, ...now().V.grid };
    set(time, 'textContent', '');
    draw();
    place();
  });
  panel.addEventListener('toggle', (e) => {
    if (e.newState !== 'open' && document.activeElement === button && !button.matches(':focus-visible')) button.blur(); // or space would open it again
    mark();
  });
  for (const what of ['resize', 'scroll']) addEventListener(what, () => { if (panel.matches(':popover-open')) place(); });
  panel.onsubmit = (e) => { e.preventDefault(); const byKey = panel.querySelector('[type="submit"]').matches(':focus-visible') || document.activeElement?.matches('input'); panel.hidePopover(); open(byKey); };

  // ---------------- the grid
  const mark = () => { const on = !!sheet || panel.matches(':popover-open'); button.classList.toggle('on', on); button.setAttribute('aria-expanded', panel.matches(':popover-open')); };
  function open(byKey) {
    clear();
    close();
    const { V, T, frame, src, wide, clock } = now(), p = plan(), n = p.list.length;
    if (!T.total) return;
    // As many pixels as there are to be had, but not more than a picture of the whole grid can hold.
    const best = !choice.full ? p.area.w * wide : p.close ? Math.min(1600, 1000 * p.shape) : p.area.w * V.size[0] * p.scale, w = Math.max(16, Math.round(Math.min(best, Math.sqrt((24e6 * p.shape) / n)))), h = Math.max(16, Math.round(w / p.shape));
    const mine = (sheet = { ...p, choice, frame, full: choice.full, key: null, early: [], w, h, span: `${clock(p.cells[0].f)} to ${clock(p.cells.at(-1).f)}` });
    const nodes = p.list.map(() => make('i'));
    for (const c of p.cells) {
      c.canvas = make('canvas', { width: w, height: h });
      c.bar = make('b');
      nodes[c.at] = c.node = make('button', { type: 'button', title: `Go to frame ${c.f}, ${clock(c.f)}`, onclick: () => { close(); goTo(c.clip, c.local); } }, c.canvas, make('span', { textContent: c.f }), c.bar);
      c.node.setAttribute('aria-label', `Frame ${c.f}${c.f === frame ? ', the current one' : ''}`);
      c.node.classList.toggle('here', c.f === frame);
    }
    mine.cellsBox = make('div', {}, ...nodes);
    mine.words = make('p');
    mine.words.setAttribute('role', 'status');
    mine.root = make('section', { id: 'sheet' }, mine.cellsBox, make('footer', {}, mine.words, make('button', { type: 'button', textContent: 'Save picture', title: 'The whole grid as one PNG', onclick: save }), make('button', { type: 'button', className: 'icon', innerHTML: CROSS, title: 'Back to the video (Esc)', onclick: close })));
    mine.root.lastChild.lastChild.setAttribute('aria-label', 'Close the grid');
    mine.root.setAttribute('aria-label', 'Grid of frames');
    room.append(mine.root);
    lay();
    tell();
    mark();
    changed();
    if (byKey) mine.cells.find((c) => c.f === frame)?.node.focus();
    previews(mine, src);
    if (mine.full) ask(mine);
  }
  function lay() {
    if (!sheet) return;
    const { w, h } = fit(sheet.choice, sheet.shape, room.clientWidth, room.clientHeight - 44);
    Object.assign(sheet.cellsBox.style, { gridTemplateColumns: `repeat(${sheet.choice.across}, ${w}px)`, gridAutoRows: `${h}px`, gap: `${BETWEEN}px` });
  }
  new ResizeObserver(lay).observe(room);
  function paint(c, picture, wide, high, area) {
    c.canvas.getContext('2d').drawImage(picture, area.x * wide, area.y * high, area.w * wide, area.h * high, 0, 0, sheet.w, sheet.h);
    c.painted = true;
  }
  /** Out of the video as it is, through a player of its own that nobody sees. */
  async function previews(mine, src) {
    const { V } = now(), film = make('video', { muted: true, preload: 'auto' }), heard = (name) => new Promise((resolve, reject) => { film.addEventListener(name, resolve, { once: true }); film.addEventListener('error', reject, { once: true }); });
    try {
      const loaded = heard('loadeddata');
      film.src = src;
      await loaded;
      for (const c of mine.order) {
        if (sheet !== mine) return;
        if (c.done) continue;
        const there = heard('seeked');
        film.currentTime = (c.f + 0.5) / V.fps;
        await there;
        if (sheet === mine && !c.done) paint(c, film, film.videoWidth, film.videoHeight, mine.area);
      }
      mine.shown = true;
    } catch { mine.blind = true; } finally { film.removeAttribute('src'); film.load(); }
    if (sheet === mine) tell();
  }
  async function ask(mine) {
    await ready();
    if (sheet !== mine) return;
    const got = await post('/grid', { ...asked(mine), key: mine.key ?? undefined });
    if (sheet !== mine) { if (got) drop(got.key); return; }
    if (!got) { mine.trouble = 'The full quality frames could not be asked for'; return tell(); }
    mine.key = got.key;
    mine.order.forEach((c, i) => { c.stay = !got.shots[i]; if (got.shots[i]) take(mine, c, got.shots[i]); });
    for (const shot of mine.early.splice(0)) hear(shot); // some were done before the answer was here
    tell();
  }
  const drop = (key) => fetch('/grid', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stop: key }) }).catch(() => {});
  async function take(mine, c, shot) {
    c.shot = shot;
    c.bar.style.scale = `${shot.state === 'rendering' ? shot.progress : 0} 1`;
    if (shot.state !== 'done' || c.done) return;
    const image = new Image();
    image.src = `/shot/${shot.key}/frame.png`;
    try { await image.decode(); } catch { c.shot = { ...shot, state: 'failed', error: 'its picture is gone' }; if (sheet === mine) tell(); return; }
    if (sheet !== mine) return;
    c.done = true;
    paint(c, image, image.naturalWidth, image.naturalHeight, shot.box ? WHOLE : mine.area);
    c.node.classList.add('best');
    tell();
  }
  function hear(shot) {
    if (!sheet?.full) return;
    if (!sheet.key) { sheet.early.push(shot); return; }
    const c = sheet.cells.find((x) => x.shot?.key === shot.key);
    if (c && c.shot.state !== 'done') { take(sheet, c, { ...c.shot, ...shot }); tell(); }
  }
  /** The line under the grid: what it is, and how far. */
  function tell() {
    if (!sheet) return;
    const { V } = now(), s = sheet, n = s.cells.length, is = (state) => s.cells.filter((c) => c.shot?.state === state), done = s.cells.filter((c) => c.done).length, waits = is('rendering').length || (s.full && !s.key && !s.trouble), row = V.queue.find((r) => r.key === s.key);
    const less = without([...new Set(s.cells.flatMap((c) => (c.done && c.shot.off) || []))]), stay = s.cells.filter((c) => c.stay).length, bad = is('failed'), of = `${done} of ${n}`;
    const more = [stay && `${stay} stay${stay === 1 ? 's' : ''} as the preview, because ${stay === 1 ? 'its part' : 'their part'} can only be drawn as a whole`, bad.length && `${bad.length} could not be drawn`].filter(Boolean).map((x) => `. ${x}`).join('');
    const left = row && leftOf(row), held = row && row.work !== 'rendering' && row.after ? `. ${words(row, V.paused)}` : left ? `, ${left} left` : '';
    set(s.words, 'textContent', s.blind && !done ? 'The preview could not be read. Close the grid and make it again'
      : !s.full ? `${some(n, 'frame')}, ${s.span}, preview`
      : s.trouble ? `${s.trouble}. This is the preview`
      : waits ? `Full quality: ${of}${held}${less}`
      : is('gone').length ? `Stopped. Full quality: ${of}${less}${more}`
      : done === n ? `${some(n, 'frame')}, ${s.span}, full quality${less}` : `Full quality: ${of}${less}${more}`);
    set(s.words, 'title', bad[0]?.shot.error ?? '');
  }
  /** After a break in the line to the server: whatever is not known to be drawn may be done, or forgotten. */
  function catchUp() { if (sheet?.key && sheet.cells.some((c) => c.shot?.state === 'rendering' && !now().V.shots.some((s) => s.key === c.shot.key))) ask(sheet); }
  function close() {
    if (!sheet) return;
    const was = sheet;
    sheet = null;
    was.root.remove();
    if (was.key && was.cells.some((c) => c.shot?.state === 'rendering')) drop(was.key);
    mark();
    changed();
  }
  // A page that goes away leaves nothing to be drawn for nobody.
  addEventListener('pagehide', () => { if (sheet?.key) navigator.sendBeacon('/grid', new Blob([JSON.stringify({ stop: sheet.key })], { type: 'application/json' })); });

  function save() {
    const s = sheet, { across, down } = s.choice, { V } = now(), gap = Math.max(2, Math.round(s.w / 90)), all = make('canvas', { width: across * s.w + (across - 1) * gap, height: down * s.h + (down - 1) * gap }), g = all.getContext('2d'), type = Math.max(10, Math.round(Math.min(s.w / 14, s.h / 9)));
    g.fillStyle = '#161616';
    g.fillRect(0, 0, all.width, all.height);
    g.font = `${type}px "Segoe UI", system-ui, sans-serif`;
    g.textBaseline = 'middle';
    for (const c of s.cells) {
      const x = (c.at % across) * (s.w + gap), y = Math.floor(c.at / across) * (s.h + gap), wide = g.measureText(c.f).width + type * 0.8;
      g.drawImage(c.canvas, x, y);
      g.fillStyle = '#000b';
      g.fillRect(x, y + s.h - type * 1.5, wide, type * 1.5);
      g.fillStyle = '#fff';
      g.fillText(c.f, x + type * 0.4, y + s.h - type * 0.72);
      if (c.f === s.frame) { g.strokeStyle = '#ffd23f'; g.lineWidth = gap; g.strokeRect(x + gap / 2, y + gap / 2, s.w - gap, s.h - gap); }
    }
    all.toBlob((blob) => {
      const a = make('a', { href: URL.createObjectURL(blob), download: `${V.title} frames ${s.cells[0].f} to ${s.cells.at(-1).f}.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
    });
  }
  return { close, hear, tell, catchUp, toggle: () => panel.togglePopover(), isOpen: () => !!sheet };
}
