// Decides which render runs, which waits and which is held. What a person asked for goes first: a frame or an area
// they want to see gets the computer to itself, then what they moved to the front, then the frames of a grid, then a video they started.
// After that comes what runs by itself: a part's first look, a video the agent renders, and last the parts that are
// only getting sharper. Among those, the one the human is looking at is always next.
// Little is lost by it: a render that has to make way is held where it is and goes on later.
import { sharing } from './share.mjs';

export const RANK = { frame: 0, rough: 1, final: 2, sharpen: 3 };
/** How many held renders may stay in memory beside the running ones, before the least urgent has to start over later. */
const SPARE = 2, LESS = 1; // fewer while a person waits: a held program still fills the memory of the graphics card
const FULL = /out[ _]of[ _](\w+[ _])?memory/i;

/**
 * `settings()` gives { jobs, limit, paused, away, playing }: renders at once, percent of the graphics card, since when
 * everything is paused, how many parts after the one on screen a part comes (0 is that one), and whether it plays.
 */
export function queue({ settings, changed }) {
  const share = sharing(), tasks = new Set();
  let count = 0, next = null;
  const begun = (t) => t.state !== 'waiting';
  /** 0 is what a person looks at or moved up, the latest click first. 1 is a frame of a grid. 2 is a video they started. 3 runs by itself. */
  const asked = (t) => (!t.human ? 3 : t.moved ? 0 : t.cell ? 1 : t.rank === RANK.final ? 2 : 0);
  /** While the video plays, the part on screen changes all the time: what runs then finishes, and only what starts next follows it. */
  const order = ({ away, playing }) => {
    const seen = (t) => (t.id !== undefined && away(t.id) === 0 ? 0 : 1), far = (t) => (t.id === undefined ? 0 : away(t.id));
    return (a, b) => asked(a) - asked(b) || (asked(a) ? 0 : b.at - a.at) || a.rank - b.rank || (playing && a.rank === RANK.sharpen ? begun(b) - begun(a) : 0) || seen(a) - seen(b) || a.order - b.order || begun(b) - begun(a) || far(a) - far(b) || a.n - b.n;
  };
  /** Which of a line may run. A frame has the computer to itself, and so has whatever is `alone` to be timed. */
  const pick = (line, room) => (line[0]?.rank !== RANK.frame ? line.filter((t) => !t.alone).slice(0, room) : line[0].human ? [line[0]] : line.filter((t) => t.rank === RANK.frame).slice(0, room));
  /** All that may run now, in order. What the human asks for after pausing, they want now. */
  const lineup = (now) => [...tasks].filter((t) => !now.paused || (t.human && t.at > now.paused)).sort(order(now));
  const active = (t) => t.active + (t.state === 'rendering' ? Date.now() - t.since : 0);

  function hold(t, held) {
    if (held === (t.state === 'paused')) return;
    if (held) { t.active = active(t); t.state = 'paused'; } else { t.since = Date.now(); t.state = 'rendering'; }
  }

  function plan() {
    const now = settings(), { jobs, limit } = now, room = limit < 100 ? 1 : jobs, first = order(now);
    const line = lineup(now), go = new Set(pick(line, room));
    for (const t of tasks) if (t.state !== 'waiting') hold(t, !go.has(t));
    // A part that just got sharper asks for its next pass in a moment. Give it time, or another one starts in its place.
    for (const t of go) if (t.state === 'waiting' && !(next && t.rank === RANK.sharpen && !t.human)) t.start();
    const open = [...tasks].filter((t) => t.state !== 'waiting'), held = open.filter((t) => !go.has(t));
    if (open.length > room + SPARE || (line[0]?.human && held.length > LESS)) spares(held).sort(first).at(-1)?.again.abort();
    share.set(limit, open.filter((t) => go.has(t)).flatMap((t) => [...t.pids].map((pid) => ({ pid, waited: t.human && t.rank === RANK.frame }))), held.flatMap((t) => [...t.pids]));
    changed();
  }
  /** Those that can make way altogether: nobody asked for them, and they can start over. */
  const spares = (held) => held.filter((t) => t.rank === RANK.sharpen && !t.human && !t.again.signal.aborted);

  /**
   * Put work in the queue. `fn` gets { signal, started, heard, active }: it calls started(child) for each program it
   * runs, so that it can be held, and heard(progress) when one says something. `expect()` says how long it takes, in
   * milliseconds, when that has been measured, and `then()` what it will add when it is done: [{ order, expect }]. `row` is what `list` tells of it: { key, what, quality, stop }, and
   * tasks with the same key are one row. A `cell` is one of many frames in a grid. Gives { done, info, ask }.
   */
  function add({ rank, id, order = 0, human = false, cell = false, alone = false, signal, expect, then, row = {} }, fn) {
    if (next && rank === RANK.sharpen && id === next.id) { clearTimeout(next.timer); next = null; }
    const t = { rank, id, order, human, cell, alone, expect, then, row, at: Date.now(), n: ++count, runs: 0, state: 'waiting', active: 0, since: 0, heard: 0, progress: 0, pids: new Set() };
    const done = new Promise((resolve, reject) => {
      const leave = () => {
        tasks.delete(t);
        signal?.removeEventListener('abort', drop);
        if (begun(t) && t.rank === RANK.sharpen && !signal?.aborted) { clearTimeout(next?.timer); next = { id, timer: setTimeout(() => { next = null; plan(); }, 3000) }; next.timer.unref(); }
        plan();
      };
      const drop = () => { if (t.state === 'waiting') { leave(); reject(new Error('Cancelled')); } };
      t.start = async () => {
        Object.assign(t, { state: 'rendering', since: Date.now(), active: 0, heard: 0, progress: 0, first: null, left: null, again: new AbortController() });
        const own = signal ? AbortSignal.any([signal, t.again.signal]) : t.again.signal;
        try {
          const result = await fn({
            signal: own,
            active: () => active(t),
            started: (child) => { if (!child.pid) return; t.pids.add(child.pid); child.once('close', () => t.pids.delete(child.pid)); plan(); },
            // What is left goes by the pace since the first sign of progress: before that a program loads, or skips what it kept from last time.
            heard: (p) => {
              const now = (t.heard = active(t));
              if (p === undefined || p === t.progress) return;
              t.progress = p;
              if (!t.first || p < t.first.p) t.first = { p, now };
              else if (now - t.first.now > 2000 && p < 1) t.left = { ms: ((now - t.first.now) * (1 - p)) / (p - t.first.p), now };
            },
          });
          leave();
          resolve(result);
        } catch (e) {
          const over = () => { Object.assign(t, { state: 'waiting', progress: 0, left: null, active: 0, runs: t.runs + 1 }); t.pids.clear(); plan(); }, held = [...tasks].filter((x) => x.state === 'paused'), sharpening = spares(held);
          const lets = sharpening.length || t.cell ? sharpening : held.filter((x) => x.cell && !x.again.signal.aborted); // a frame of a grid only when nothing else can
          if (t.again.signal.aborted && !signal?.aborted) over(); // made way: from the start, later
          // The held ones left no room on the graphics card for what a person waits for. They let go of it, and it tries again.
          else if (t.human && !signal?.aborted && FULL.test(e.message) && lets.length) { for (const x of lets) x.again.abort(); over(); } else { leave(); reject(e); }
        }
      };
      if (signal?.aborted) return reject(new Error('Cancelled'));
      signal?.addEventListener('abort', drop, { once: true });
      tasks.add(t);
    });
    done.catch(() => {}); // whoever asked hears of it through their own copy
    plan();
    /** The human asked for it once more, so it is what they want now. `row` is for one that was in a grid until then. */
    const ask = (row) => { Object.assign(t, { at: Date.now(), cell: false, row: row ?? t.row }); if (t.state !== 'rendering') plan(); };
    return { done, info: () => info(t), ask };
  }

  /** Milliseconds it still needs, by its own progress or else by how long the like of it took. Undefined when nothing says so. */
  function needs(t) {
    const ms = active(t), whole = t.left ? 0 : t.expect?.() ?? NaN, left = t.left ? t.left.ms - (ms - t.left.now) : t.progress ? whole * (1 - t.progress) : whole - ms;
    return left > 500 ? left : t.state === 'waiting' && left >= 0 ? 0 : undefined; // one that takes longer than it should says nothing
  }
  /** What to tell the human: { work: waiting | paused | rendering, progress, left (seconds), quiet (seconds without a word) }. */
  function info(t) {
    const ms = active(t), left = needs(t);
    return {
      work: t.state, progress: t.progress,
      ...(left ? { left: Math.round(left / 1000) } : {}),
      ...(t.state === 'rendering' && ms - t.heard > 20e3 ? { quiet: Math.round((ms - t.heard) / 1000) } : {}),
    };
  }

  /**
   * Everything in the queue in the order it runs, one row for each render: { key, id, what, quality, human, run, ...info },
   * and for what does not run now `after`, the row that has to finish first, `more`, how many others go before it too,
   * and `starts`, in how many seconds. That is left out unless it follows from how long things really take.
   */
  function list() {
    const now = settings(), room = now.limit < 100 ? 1 : now.jobs, line = lineup(now), key = (t) => t.row.key ?? `j${t.n}`;
    // Play it forward: whichever is done first makes room for the next.
    const left = new Map(line.map((t) => [t, needs(t)])), when = new Map();
    let at = 0, step = 0, rest = line, run = pick(line, room);
    const mark = () => { for (const t of run) if (!when.has(t)) when.set(t, { step, at }); };
    mark();
    const known = () => run.filter((t) => left.get(t) !== undefined).sort((a, b) => left.get(a) - left.get(b))[0], before = known() ?? run[0];
    while (rest.length) {
      const first = known(), ms = first && left.get(first);
      at = first && at !== undefined ? at + ms : undefined;
      if (first) for (const t of run) if (left.get(t) !== undefined) left.set(t, left.get(t) - ms);
      const over = first ?? run[0], [more, ...later] = over.then?.() ?? [];
      rest = rest.filter((t) => t !== over);
      if (more) { // its next pass, which may well go before the others
        const next = { ...over, rank: RANK.sharpen, order: more.order, human: false, moved: false, state: 'waiting', then: () => later };
        left.set(next, more.expect);
        rest = [...rest, next].sort(order(now));
      }
      run = pick(rest, room);
      step++;
      mark();
    }
    const rows = new Map(), all = [...line, ...[...tasks].filter((t) => !line.includes(t)).sort(order(now))];
    for (const t of all) {
      const had = rows.get(key(t)), { stop, key: _, ...said } = t.row;
      if (had) { if (t.state === 'rendering' && had.work !== 'rendering') Object.assign(had, info(t), { after: undefined, more: undefined, starts: undefined }); continue; }
      const w = when.get(t), row = { key: key(t), id: t.id, ...said, human: t.human, ...(yours(t) ? { yours: true } : {}), run: t.runs, ...info(t) };
      if (w?.step) {
        const others = new Set(all.filter((x) => when.get(x)?.step < w.step && when.get(x).step > 0).map(key));
        for (const mine of [row.key, key(before)]) others.delete(mine);
        Object.assign(row, { after: { key: key(before), what: before.row.what, progress: before.progress, ...(yours(before) ? { yours: true } : {}) }, more: others.size, ...(w.at ? { starts: Math.round(w.at / 1000) } : {}) });
      }
      rows.set(row.key, row);
    }
    return [...rows.values()];
  }
  /** A picture the human waits for: all else stands still until it is there. */
  const yours = (t) => t.human && t.rank === RANK.frame;
  const named = (key) => [...tasks].filter((t) => (t.row.key ?? `j${t.n}`) === key);
  /** The human wants this one next. Says whether it is still there. */
  function front(key) {
    const mine = named(key), at = Date.now();
    for (const t of mine) Object.assign(t, { human: true, moved: true, at });
    if (mine.length) plan();
    return mine.length > 0;
  }
  function stop(key) { const [t] = named(key); t?.row.stop?.(); return !!t; }

  /** A part has no next pass to wait for. */
  const enough = (id) => { if (next?.id === id) { clearTimeout(next.timer); next = null; plan(); } };

  return { add, plan, enough, list, front, stop, busy: () => tasks.size > 0, wanted: () => lineup(settings()).some((t) => t.human), trouble: share.trouble };
}
