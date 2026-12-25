// One small local server per spec. It owns all state, so any number of agents and browser
// tabs can talk to it at once. Everything it knows is on disk in .videospec/<spec name>/.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setMaxListeners } from 'node:events';
import { parse, adopt, walk, wording } from './spec.mjs';
import { diff, merge, showDiff } from './ui/lines.js';
import { run, pause, ingest, join, listen, still, picture, sheet, encode, formats, checkTools, FORMATS, QUALITIES } from './media.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(HERE, 'ui');
/** Which version of this tool a server is running, so `open` can replace an older one. */
export const CODE = createHash('sha1').update(['server.mjs', 'spec.mjs', 'media.mjs', 'freeze.mjs', 'ui/lines.js'].map((f) => fs.readFileSync(path.join(HERE, f))).join()).digest('hex').slice(0, 12);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webm': 'video/webm', '.mov': 'video/quicktime' };

export const dataDir = (spec) => path.join(path.dirname(spec), '.videospec', path.basename(spec, path.extname(spec)));

/** Something the caller got wrong: shown as is, without a stack. */
class Problem extends Error {}

export async function serve({ spec, port = 4747, browser = true, ...flags }) {
  await checkTools();
  const able = await formats();
  const home = dataDir(spec);
  const at = (...p) => path.join(home, ...p);
  for (const d of ['clips', 'thumbs', 'stills', 'tmp']) fs.mkdirSync(at(d), { recursive: true });
  fs.writeFileSync(path.join(home, '..', '.gitignore'), '*\n');

  // ---------------------------------------------------------------- state

  const S = {
    size: [1920, 1080], fps: 24, preview: 480, full: null, jobs: Math.max(2, Math.min(6, Math.floor(os.cpus().length / 4))), n: 0,
    tree: null, text: null, read: null, settled: null, fresh: [], gone: {}, clips: {}, direction: {}, sorted: null, sounds: {}, laid: '[]', notes: {}, errors: {}, prompts: [],
    timeline: { version: 0, segs: [], total: 0, audio: false }, final: null, specSent: false,
  };
  try { Object.assign(S, JSON.parse(fs.readFileSync(at('state.json'), 'utf8'))); } catch { /* first run */ }
  if (flags.size) S.size = flags.size.split('x').map(Number);
  if (flags.fps) S.fps = Number(flags.fps);
  if (flags.jobs) S.jobs = Number(flags.jobs);
  if (S.size.length !== 2 || !S.size.every((n) => n > 0)) throw new Error('--size looks like 1920x1080');
  if (!Number.isInteger(S.fps) || S.fps < 1) throw new Error('--fps is a whole number, like 24');
  for (const what of ['final', 'frame']) if (S[what]?.state === 'rendering') S[what] = null;
  S.notes = {};
  for (const clip of Object.values(S.clips)) clip.short ??= S.preview;
  if (S.audio) S.sounds.video ??= { files: [{ file: S.audio, seconds: 1e6 }], take: 0 }; // from before sounds could go on any part
  delete S.audio;
  delete S.frames;

  const jobs = new Map(); // id -> { state, progress, abort }, with progress null until the command says
  const streams = new Set();
  let waiter = null, leaving; // the agent, while it is listening

  const dims = (short) => {
    const k = short / Math.min(...S.size);
    return { width: Math.round((S.size[0] * k) / 2) * 2, height: Math.round((S.size[1] * k) / 2) * 2, fps: S.fps };
  };
  const seconds = (frames) => (frames / S.fps).toFixed(2);

  const save = (tries = 0) => {
    try {
      fs.writeFileSync(at('state.json.new'), JSON.stringify(S, null, 1));
      fs.renameSync(at('state.json.new'), at('state.json'));
    } catch (e) { // Windows will not replace a file while something else is reading it
      if (tries > 50) throw e;
      setTimeout(save, 100, tries + 1);
    }
  };
  let queued = null;
  const changed = () => {
    queued ??= setTimeout(() => { queued = null; save(); push('state', view()); }, 40);
  };
  const push = (event, data) => { for (const res of streams) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };

  // ---------------------------------------------------------------- spec

  const trail = (id) => { // [root, ..., node]
    let found = null;
    walk(S.tree, (n, parents) => { if (n.id === id) found = [...parents, n]; });
    return found;
  };
  const need = (id) => {
    if (!id) throw new Problem('Which part? Give an id from `status`.');
    const t = trail(id);
    if (!t) throw new Problem(`No part called "${id}". Run status for the ids.`);
    return t;
  };

  // Some of a spec is filmed and some of it is direction: style, setting, music, anything said about
  // the video. Only a reader can tell which, so the agent marks it. Direction applies to the part it
  // sits in, and whatever is inside it is direction too. A chain is [root, ..., node].
  const isDirection = (chain) => chain.some((n) => S.direction[n.id] ?? n.direction);
  // Until the agent has said what a section is, or has started making it, nobody knows if it is filmed.
  // S.sorted has the sections it has settled that way, and the UI keeps the rest off the timeline.
  const unsorted = (chain) => chain.length > 1 && !S.sorted.includes(chain[1].id) && !isDirection(chain);
  const markSorted = (ids = []) => { S.sorted = [...new Set([...S.sorted, ...ids, ...S.tree.children.map((n) => n.id).filter((id) => !S.fresh.includes(id))])]; }; // but not what the human is still typing
  const claim = (id) => { const top = trail(id)[1]; if (!top) markSorted(); else if (!S.sorted.includes(top.id)) S.sorted.push(top.id); };
  const toSort = () => { const ids = S.tree.children.filter((n) => unsorted([S.tree, n]) && !S.fresh.includes(n.id)).map((n) => n.id); return ids.length ? [`\nNot sorted yet: ${ids.join(', ')}. The human does not see these on the timeline until you say which are direction (direction <id>...), or that all of them are filmed (direction none).`] : []; };
  const scopeOf = (chain) => { while (chain.length > 1 && isDirection(chain)) chain = chain.slice(0, -1); return chain; };
  /** All that applies to a part from above it. Direction with a sound of its own is about that sound, not the picture. */
  const guidance = (chain) => chain.slice(0, -1).flatMap((n, i) => [n.body,
    ...n.children.filter((c) => !S.sounds[c.id] && isDirection([...chain.slice(0, i + 1), c])).map(wording)]).filter(Boolean).join('\n');
  const asks = (chain) => ({ said: wording(chain.at(-1)), under: guidance(chain) });
  /** Why a part's clip no longer matches the spec, if it does not. */
  const stale = (chain) => {
    const clip = S.clips[chain.at(-1).id], now = clip && asks(chain);
    return !clip ? null : clip.said !== now.said ? 'spec' : clip.under !== undefined && clip.under !== now.under ? 'direction' : null;
  };
  const chains = () => { const out = []; walk(S.tree, (n, parents) => out.push([...parents, n])); return out; };
  /** Sorting the spec does not change it: what was up to date stays so. */
  function resort(change) {
    const clips = chains().filter((c) => S.clips[c.at(-1).id] && !stale(c));
    const going = [...jobs].filter(([id, job]) => trail(id) && job.asked.under === guidance(trail(id)));
    change();
    for (const c of clips) Object.assign(S.clips[c.at(-1).id], asks(c));
    for (const [id, job] of going) job.asked.under = guidance(trail(id));
  }

  // S.text is the file as it is now, S.read is what the agent has read of it, and S.settled is the file
  // without what the human typed in the app and has not sent, so that nobody else's change carries that along.
  let ending = '\n', mark = '', parsed = false;
  function readSpec() {
    let text;
    try { text = fs.readFileSync(spec, 'utf8'); } catch { return; } // mid-save or moved: keep the last one
    mark = text.startsWith('\uFEFF') ? '\uFEFF' : '';
    ending = text.includes('\r\n') ? '\r\n' : '\n';
    text = text.slice(mark.length).replaceAll('\r\n', '\n');
    if (parsed && text === S.text) return;
    S.settled = S.settled === null ? text : merge(S.text, text, S.settled);
    S.read = S.read === null ? text : S.read.replaceAll('\r\n', '\n');
    take(text);
  }
  function take(text, typed = false) {
    const had = new Map();
    if (S.tree) walk(S.tree, (n) => had.set(n.id, n.text));
    const used = (id) => [S.clips, S.sounds, S.direction, S.notes, S.errors].some((x) => Object.hasOwn(x, id)) || S.sorted?.includes(id) || jobs.has(id) || S.prompts.some((p) => p.node === id);
    S.text = text;
    S.textAt = ++S.n;
    S.tree = adopt(parse(text, path.basename(spec, path.extname(spec))), S.tree, { loose: (id) => S.fresh.includes(id) && !used(id), gone: S.gone });
    parsed = true;
    const ids = new Set();
    walk(S.tree, (n) => ids.add(n.id));
    S.fresh = [...ids].filter((id) => S.fresh.includes(id) || (typed && !had.has(id)));
    for (const [id, words] of had) if (!ids.has(id) && used(id)) S.gone[words] = id;
    relay()?.catch(report);
    tellSpec();
    changed();
  }
  /** The human typed in the app. `base` is what they had in front of them when they did. */
  function editSpec({ base, text }) {
    if (typeof base !== 'string' || typeof text !== 'string') throw new Problem('Give base and text.');
    readSpec();
    const next = merge(base, text.replace(/\r\n?/g, '\n'), S.text);
    if (next !== S.text) {
      try { fs.writeFileSync(spec, mark + next.replaceAll('\n', ending)); } catch (e) { throw new Problem(`The spec could not be saved. ${e.message}`); }
      S.specSent = false; // there is more now than what they sent
      take(next, true);
    }
    return { text: S.text, at: S.textAt };
  }
  const report = (e) => console.error(e.message);
  const unread = () => diff(S.read, S.text);
  const specPage = () => ({ text: S.text, at: S.textAt, read: S.read, settled: S.settled });
  const tellSpec = () => push('spec', specPage());
  /** The agent knows the spec up to here now. */
  function caughtUp(text) {
    S.read = S.settled = text;
    S.specSent = false;
    S.fresh = [];
    tellSpec();
  }

  // ---------------------------------------------------------------- timeline

  /** Clips in spec order. A clip covers its part and everything inside it. */
  function segments(chain = [S.tree]) {
    if (isDirection(chain)) return [];
    const node = chain.at(-1), clip = S.clips[node.id];
    if (clip) return [{ id: node.id, ver: clip.ver, frames: clip.frames }];
    return node.children.flatMap((c) => segments([...chain, c]));
  }

  /** Where each part is in a timeline, in frames: Map of id to { start, end }. */
  function places({ segs }) {
    const ranges = new Map();
    const place = (node, start, end, marks) => { // parts inside one clip, where the agent said they start
      ranges.set(node.id, { start, end });
      const marked = node.children.filter((c) => marks?.[c.id] !== undefined);
      const base = segs.find((s) => start >= s.start && start < s.start + s.frames)?.start ?? 0;
      marked.forEach((c, i) => place(c, Math.min(end, base + marks[c.id]), i + 1 < marked.length ? Math.min(end, base + marks[marked[i + 1].id]) : end, marks));
    };
    const visit = (node) => {
      const seg = segs.find((s) => s.id === node.id);
      if (seg) return place(node, seg.start, seg.start + seg.frames, S.clips[node.id]?.marks);
      node.children.forEach(visit);
      const inner = node.children.map((c) => ranges.get(c.id)).filter(Boolean);
      if (inner.length) ranges.set(node.id, { start: inner[0].start, end: inner.at(-1).end });
    };
    visit(S.tree);
    return ranges;
  }

  // A sound plays under the part it is on. On a line of direction, such as "Music: slow piano", it
  // plays under whatever that line applies to.
  /** Sounds as they lie in a timeline: [{ id, file, seconds, start, end }], start and end in frames. */
  function beds(timeline) {
    const ranges = places(timeline);
    return chains().flatMap((c) => {
      const s = S.sounds[c.at(-1).id], range = s && ranges.get(scopeOf(c).at(-1).id);
      return range && fs.existsSync(s.files[s.take].file) ? [{ id: c.at(-1).id, ...s.files[s.take], ...range }] : [];
    });
  }
  const filmed = (chain) => { // nothing left to make here
    if (chain.some((n) => S.clips[n.id])) return true;
    const inner = chain.at(-1).children.map((c) => [...chain, c]).filter((c) => !isDirection(c));
    return inner.length > 0 && inner.every(filmed);
  };
  /** Why a sound no longer fits, if it does not. While parts are still missing its length says nothing. */
  function misfit(chain, ranges) {
    const s = S.sounds[chain.at(-1).id], scope = scopeOf(chain), range = ranges.get(scope.at(-1).id);
    if (!fs.existsSync(s.files[s.take].file)) return 'the file is gone';
    if (scope !== chain && s.said !== undefined && s.said !== wording(chain.at(-1))) return 'the spec changed since it was made';
    const now = range && (range.end - range.start) / S.fps;
    return now && s.fits && filmed(scope) && Math.abs(now - s.fits) > 0.2 ? `made for ${s.fits.toFixed(1)}s, now ${now.toFixed(1)}s` : null;
  }
  /** What a sound is made to match: the length of its part, or its own when that is not finished yet. */
  const fitting = (chain, seconds) => { const scope = scopeOf(chain), r = places(S.timeline).get(scope.at(-1).id); return r && filmed(scope) ? (r.end - r.start) / S.fps : seconds; };

  /** Join again if the order of the parts or the sounds under them changed. */
  function relay() {
    const ids = (segs) => segs.map((s) => s.id).join();
    return ids(segments()) !== ids(S.timeline.segs) || JSON.stringify(beds(S.timeline)) !== S.laid ? assemble() : null;
  }

  let building = null, again = false;
  function assemble() {
    if (building) { again = true; return building; }
    return (building = (async () => {
      try { do { again = false; await assembleOnce(); } while (again); } finally { building = null; }
    })());
  }
  async function assembleOnce() {
    // Clips are joined without re-encoding, so they all have to be the size the preview is now.
    const short = S.preview, odd = () => segments().filter((s) => S.clips[s.id].short !== S.preview);
    await Promise.all(odd().map(async (s) => {
      const clip = S.clips[s.id], ver = ++S.n;
      await ingest(`${clipBase(s)}.mp4`, clipBase({ id: s.id, ver }), { ...dims(short), sound: `${clipBase(s)}.wav` });
      if (S.clips[s.id] === clip) Object.assign(clip, { ver, short });
    }));
    if (odd().length) { again = true; return; } // changed meanwhile
    let start = 0;
    const segs = segments().map((s) => { const seg = { ...s, start }; start += s.frames; return seg; });
    const version = ++S.n;
    const silent = !segs.some((s) => S.clips[s.id].audio);
    const laid = beds({ segs });
    if (segs.length) await join(segs.map((s) => clipBase(s)), at(`preview-${version}.mp4`), { silent, sounds: inSeconds(laid) });
    S.timeline = { version, segs, total: start, audio: !silent || laid.length > 0 };
    S.laid = JSON.stringify(laid);
    changed();
    // Files a player still has open cannot be removed on Windows; they go next time.
    const keep = new Set(segs.map((s) => path.basename(clipBase(s))));
    const old = fs.readdirSync(home).filter((f) => /^preview-\d+\.mp4$/.test(f)).sort((a, b) => b.match(/\d+/)[0] - a.match(/\d+/)[0]).slice(4);
    for (const f of old) fs.rm(at(f), { force: true }, () => {});
    for (const f of fs.readdirSync(at('clips'))) {
      const base = f.replace(/(\.sound)?\.(mp4|wav|jpg)$/, '');
      const [, id, ver] = base.match(/^(.*)\.(\d+)$/) ?? [];
      if (id && !keep.has(base) && S.clips[id]?.ver !== Number(ver) && !jobs.has(id)) fs.rm(at('clips', f), { force: true }, () => {});
    }
  }
  const inSeconds = (laid, from = 0) => laid.map((b) => ({ ...b, from: (b.start - from) / S.fps, to: (b.end - from) / S.fps }));
  const clipBase = ({ id, ver }) => at('clips', `${id}.${ver}`);

  // ---------------------------------------------------------------- rendering

  const slots = { busy: 0, queue: [] };
  const fillSlots = () => { while (!paused && slots.busy < S.jobs && slots.queue.length) { slots.busy++; slots.queue.shift().go(); } };
  /** Render when there is room. What the human is waiting for starts at once, and takes up room so that less starts beside it. */
  async function slot(job, signal, fn, now = false) {
    if (now) slots.busy++;
    else await new Promise((go, no) => {
      const place = { job, go };
      slots.queue.push(place);
      signal.addEventListener('abort', () => { const i = slots.queue.indexOf(place); if (i >= 0) { slots.queue.splice(i, 1); no(new Error('Cancelled')); } }, { once: true });
      fillSlots();
    });
    try { return await fn(); } finally { slots.busy--; fillSlots(); }
  }

  let paused = null; // while the human has paused rendering: the renders that are frozen, and how to let them go on
  let turning = Promise.resolve();
  /** Freeze everything that is rendering and start nothing new, or go on from there. One frame the human asks for after that is still made. */
  function setPaused(on) {
    turning = turning.catch(() => {}).then(async () => {
      if (on === !!paused) return;
      if (on) {
        const signals = new Set([...[...jobs.values()].map((job) => job.abort.signal), stops.final?.signal, stops.frame?.signal].filter(Boolean));
        paused = { signals, release: null };
        try { paused.release = await pause(signals); } catch (e) { paused = null; fillSlots(); throw new Problem(`Could not pause. ${e.message}`); }
      } else {
        const { release } = paused;
        await release();
        paused = null;
        fillSlots();
      }
      news = news ? null : on ? 'paused' : 'resumed'; // both since it last heard is nothing new
      changed();
      setTimeout(deliver, 60);
    });
    return turning;
  }
  /** What is rendering and then what waits for its turn, in order. */
  function lineup() {
    const clips = new Map([...jobs].map(([id, job]) => [job, { of: 'clip', id }])), now = [];
    if (S.frame?.state === 'rendering') now.push({ of: 'frame' });
    if (S.final?.state === 'rendering' && !S.final.waiting) now.push({ of: 'final' });
    for (const [job, item] of clips) if (job.state === 'rendering') now.push(item);
    return [...now, ...[...new Set(slots.queue.map((q) => q.job))].map((job) => (job === S.final ? job.waiting && { of: 'final' } : clips.get(job))).filter(Boolean)];
  }
  const frameNow = () => S.frame && { ...S.frame, held: !!paused?.signals.has(stops.frame?.signal) };

  /** Our own page renderer can always make one frame alone, whether or not the command says so. */
  const withFrame = (c) => (Array.isArray(c) && c.some((a) => /(^|[\\/])capture\.mjs$/.test(a)) && !c.includes('--frame') ? [...c, '--frame', '{frame}'] : c);
  /** Can this part's command make one frame alone? */
  const oneFrame = (clip) => !clip.file && JSON.stringify(withFrame(clip.command)).includes('{frame}');
  /** Run a part's kept command at some size, for all of it or one frame. Returns the file it made. */
  async function produce(clip, id, { size, quality, tag, signal, onProgress, frame = 'all' }) {
    if (clip.file) return clip.file;
    const out = at('tmp', `${id}.${tag}.${frame === 'all' ? 'mp4' : 'png'}`);
    const values = { out, ...size, quality, frame };
    const fill = (s) => s.replace(/\{(out|width|height|fps|quality|frame)\}/g, (_, k) => values[k]);
    fs.rmSync(out, { force: true });
    const command = withFrame(clip.command);
    await run(Array.isArray(command) ? command.map(fill) : fill(command), {
      cwd: clip.cwd, signal,
      onText: (s) => { // "12/96" or "40%" anywhere in the output is progress
        const m = [...s.matchAll(/(\d+)\s*\/\s*(\d+)|(\d+(?:\.\d+)?)\s*%/g)].pop();
        if (m) onProgress(Math.min(1, m[3] ? m[3] / 100 : m[1] / m[2] || 0));
      },
    });
    if (!fs.existsSync(out)) throw new Error(`The command finished but wrote nothing to {out} (${out}).`);
    return out;
  }

  async function render(id, how, asked) {
    const parts = need(id);
    const node = parts.at(-1);
    if (isDirection(parts)) throw new Problem(`"${id}" is marked as direction, so it is not filmed. If it should be: direction off ${id}`);
    const above = parts.slice(0, -1).find((p) => S.clips[p.id]);
    if (above) throw new Problem(`"${above.id}" already has a clip that covers "${id}". Render "${above.id}" instead, or run: drop ${above.id}`);
    jobs.get(id)?.abort.abort();
    // Hold it to what the spec asks for now, not when the render ends.
    const job = { state: 'queued', progress: null, abort: new AbortController(), asked: asked ?? asks(parts) };
    claim(id);
    jobs.delete(id); // to the end of the line
    jobs.set(id, job);
    delete S.errors[id];
    changed();
    const ver = ++S.n, short = S.preview;
    const base = clipBase({ id, ver });
    const signal = job.abort.signal;
    try {
      const made = await slot(job, signal, async () => {
        job.state = 'rendering';
        changed();
        let last = 0;
        const file = await produce(how, id, { size: dims(short), quality: 'preview', tag: ver, signal, onProgress: (p) => {
          job.progress = p;
          if (Date.now() - last > 120) { last = Date.now(); push('progress', { id, progress: p }); }
        } });
        const info = await ingest(file, base, { ...dims(short), signal });
        if (!how.file) await fsp.rm(file, { force: true });
        return info;
      });
      const [picks, heard] = await Promise.all([sheet(`${base}.mp4`, made.frames, `${base}.jpg`), made.audio ? listen(`${base}.wav`, `${base}.sound.jpg`) : null]);
      if (jobs.get(id) !== job) throw new Error('Cancelled');
      S.clips[id] = { ver, short, ...how, frames: made.frames, audio: made.audio, ...job.asked };
      walk(node, (n) => { delete S.notes[n.id]; delete S.errors[n.id]; if (n !== node) delete S.clips[n.id]; });
      jobs.delete(id);
      await assemble();
      return `${id}: ${made.frames} frames, ${seconds(made.frames)}s, now in the video.\nLook at it: ${base}.jpg (frames ${picks.join(', ')})\n${heard ? `Its sound: ${loud(heard)}: ${base}.sound.jpg\n` : ''}Clip: ${base}.mp4${how.file || oneFrame(how) ? '' : '\nThis command cannot make one frame alone, so one full quality frame means rendering the whole part. Give it {frame} if you can.'}`;
    } catch (e) {
      if (jobs.get(id) === job) { jobs.delete(id); if (!signal.aborted) S.errors[id] = e.message; }
      changed();
      if (signal.aborted) return `${id}: stopped, a newer render replaced it.`;
      throw new Problem(`${id} failed to render:\n${e.message}`);
    }
  }

  const loud = (h) => `${h.loudness} LUFS, peak ${h.peak} dB, a line every ${h.step}s`;

  function marksFor(id, marks) {
    const inside = new Set();
    walk(need(id).at(-1), (n) => { if (n.id !== id) inside.add(n.id); });
    return Object.fromEntries(marks.map((m) => {
      const [, child, sec] = m.match(/^(.+)=([\d.]+)$/) ?? [];
      if (!child || !inside.has(child)) throw new Problem(`--mark ${m}: use child=seconds, with a part inside "${id}".`);
      return [child, Math.round(Number(sec) * S.fps)];
    }));
  }

  /** Change the size of the preview. What is there is scaled at once, so the video never goes away, and each part is made again behind it. */
  function resize(short) {
    if (short === S.preview) return;
    S.preview = short;
    const ids = segments().map((s) => s.id);
    if (ids.length) assemble().catch(report);
    for (const id of ids) if (!jobs.has(id)) render(id, keep(id), { said: S.clips[id].said, under: S.clips[id].under }).catch(report);
  }

  function settings({ preview, full, jobs: many }) {
    const whole = (n, min, max, what) => { if (!(Number.isInteger(n) && n >= min && n <= max)) throw new Problem(`${what} goes from ${min} to ${max}.`); return n; };
    if (preview !== undefined) whole(preview, 144, 2160, 'Preview quality');
    if (full !== undefined) S.full = whole(full, 144, 4320, 'Full quality');
    if (many !== undefined) { S.jobs = whole(many, 1, 16, 'Renders at once'); fillSlots(); }
    if (preview !== undefined) resize(preview);
    changed();
  }

  const stops = { final: null, frame: null }; // the full quality video and the full quality frame each go their own way
  /**
   * One exact frame at full quality, whatever else is rendering. Quick when the command can make a frame alone; otherwise
   * its whole part is rendered and the frame taken out. One at a time: the last one asked for.
   */
  function finalFrame(height, { clip: id, local }) {
    if (!(height >= 144 && height <= 4320)) throw new Problem('Give a height between 144 and 4320, like 1080.');
    const seg = S.timeline.segs.find((s) => s.id === id), clip = S.clips[id];
    if (!seg || !clip || !(Number.isInteger(local) && local >= 0 && local < seg.frames)) throw new Problem('That frame is not in the video any more.');
    stops.frame?.abort();
    const { signal } = (stops.frame = new AbortController()), n = seg.start + local;
    const file = `${path.basename(spec, path.extname(spec))}-frame-${n}-${height}p.png`;
    const job = (S.frame = { state: 'rendering', progress: null, height, title: `Frame ${n}`, file, size: dims(height), frame: n, version: S.timeline.version, ...(clip.file || oneFrame(clip) ? {} : { whole: seg.frames }) });
    changed();
    let last = 0;
    return (async () => {
      let made;
      try {
        const alone = oneFrame(clip), size = dims(height), out = path.join(path.dirname(spec), 'renders', file);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        await slot(job, signal, async () => {
          made = await produce(clip, id, { size, quality: 'final', tag: `frame-${++S.n}`, signal, frame: alone ? local : 'all', onProgress: (p) => { job.progress = p * 0.95; if (S.frame === job && Date.now() - last > 200) { last = Date.now(); push('frame', frameNow()); } } });
          await picture(made, alone ? 0 : local, out, { ...size, signal });
        }, true);
        Object.assign(job, { state: 'done', progress: 1, path: out, stamp: Date.now() });
        return `Rendered ${out}`;
      } catch (e) {
        if (signal.aborted) { if (S.frame === job) S.frame = null; return 'Full quality render cancelled.'; }
        Object.assign(job, { state: 'failed', error: e.message });
        throw new Problem(`Full quality render failed. ${e.message}`);
      } finally {
        if (made && !clip.file) fs.rm(made, { force: true }, () => {});
        changed();
      }
    })();
  }

  /**
   * A finished video, made by running every kept command again. `from` and `to` are frames of the video, for a
   * stretch of it; otherwise it is all of `id`. `under` is a file size in MB to stay below, in place of `quality`.
   */
  function final({ height, id = 'video', fps = S.fps, format = 'mp4', quality = 'best', under, sound = true, from, to }) {
    if (S.final?.state === 'rendering') throw new Problem('A full quality render is already running.');
    if (!(Number.isInteger(height) && height >= 144 && height <= 4320)) throw new Problem('Give a height between 144 and 4320, like 1080.');
    if (!(Number.isInteger(fps) && fps >= 1 && fps <= 120)) throw new Problem('Frames a second goes from 1 to 120.');
    if (!Object.hasOwn(FORMATS, format)) throw new Problem(`The format is one of: ${Object.keys(FORMATS).join(', ')}.`);
    if (!able.includes(format)) throw new Problem(`This ffmpeg cannot make ${FORMATS[format].name} files.`);
    if (format === 'gif' && fps > 50) throw new Problem('A GIF goes up to 50 frames a second.');
    if (!QUALITIES.includes(quality)) throw new Problem(`The quality is one of: ${QUALITIES.join(', ')}.`);
    if (under !== undefined && !FORMATS[format].crf) throw new Problem('A size to stay under works for mp4, h265 and webm.');
    const node = need(id).at(-1), all = segments(need(id)).map((s) => S.timeline.segs.find((x) => x.id === s.id)).filter(Boolean);
    if (!all.length) throw new Problem('Nothing has been rendered yet.');
    const span = from !== undefined || to !== undefined, last = all.at(-1);
    [from, to] = [from ?? all[0].start, to ?? last.start + last.frames];
    if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from < to && to <= S.timeline.total)) throw new Problem(`That stretch is not in the video, which is ${seconds(S.timeline.total)}s long.`);

    // Every part keeps its place at the new frame rate, so nothing drifts against the sound.
    const on = (f) => Math.round((f * fps) / S.fps), [first, end] = [on(from), on(to)];
    const segs = all.map((s) => ({ ...s, cut: { skip: Math.max(0, first - on(s.start)), frames: Math.min(end, on(s.start + s.frames)) - Math.max(first, on(s.start)) } })).filter((s) => s.cut.frames > 0);
    const frames = end - first;
    if (!frames) throw new Problem('That stretch is shorter than one frame.');
    if (under !== undefined && !(under > 0 && (under * 8e6) / (frames / fps) > 60e3)) throw new Problem(`${under} MB is too small for ${(frames / fps).toFixed(1)} seconds of video.`);

    const clock = (f) => { const s = f / S.fps; return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`; };
    const { ext, name } = FORMATS[format], outDir = path.join(path.dirname(spec), 'renders');
    const file = [path.basename(spec, path.extname(spec)), span ? `${seconds(from)}s-to-${seconds(to)}s` : id !== 'video' && id, `${height}p`, fps !== S.fps && `${fps}fps`, format === 'h265' && 'h265',
      under !== undefined ? `under-${under}mb` : quality !== 'best' && format !== 'png' && quality, !sound && format !== 'gif' && 'silent', !ext && 'frames'].filter(Boolean).join('-') + (ext ? `.${ext}` : '');
    const abort = (stops.final = new AbortController());
    const signal = abort.signal;
    setMaxListeners(0, signal); // every part listens for it
    const size = { ...dims(height), fps };
    const job = (S.final = { state: 'rendering', waiting: true, progress: null, height, title: span ? `${clock(from)} to ${clock(to)}` : node.text, file, size, format, from, version: S.timeline.version });
    changed();
    const dir = at('tmp', `final-${++S.n}`), out = path.join(outDir, file);
    // An ordinary MP4 is encoded once, part by part. Anything else is made from a joined copy that is close to lossless.
    const again = format !== 'mp4' || under !== undefined, level = QUALITIES.indexOf(quality);
    const done = segs.map(() => 0), work = segs.reduce((n, s) => n + s.frames, 0);
    let told = 0, encoded = 0;
    const tell = () => {
      const made = segs.reduce((n, s, i) => n + done[i] * s.frames, 0) / work;
      job.progress = again ? made * 0.75 + encoded * 0.25 : made;
      if (Date.now() - told > 200) { told = Date.now(); push('final', job); }
    };
    return (async () => {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.mkdirSync(outDir, { recursive: true });
        const parts = await Promise.all(segs.map((seg, i) => slot(job, signal, async () => {
          if (job.waiting) { job.waiting = false; changed(); }
          const clip = S.clips[seg.id];
          const made = await produce(clip, seg.id, { size, quality: 'final', tag: `final-${S.n}`, signal, onProgress: (p) => { done[i] = p * 0.95; tell(); } });
          const base = path.join(dir, String(i));
          const info = await ingest(made, base, { ...size, crf: again ? 6 : FORMATS.mp4.crf[level], cut: seg.cut, signal });
          if (!clip.file) await fsp.rm(made, { force: true });
          done[i] = 1;
          tell();
          return { base, small: info.source.height < size.height * 0.9, id: seg.id, ...info };
        }).catch((e) => { if (!signal.aborted) { job.error = `${seg.id}: ${e.message}`; abort.abort(); } throw e; })));
        const laid = sound ? beds(S.timeline).filter((b) => b.start < to && b.end > from) : [];
        const silent = !sound || !(laid.length || parts.some((p) => p.audio)), made = ext ? path.join(dir, `made.${ext}`) : out, joined = again ? path.join(dir, 'joined.mkv') : made;
        await join(parts.map((p) => p.base), joined, { silent, sounds: inSeconds(laid, from), master: again, signal });
        if (again) {
          if (!ext) { // a folder of its own: clear only what an earlier render left in it
            fs.mkdirSync(out, { recursive: true });
            for (const f of fs.readdirSync(out)) if (/^(\d{5}\.png|sound\.wav)$/.test(f)) fs.rmSync(path.join(out, f), { force: true });
          }
          await encode(joined, made, { format, level, under: under && under * 1e6, frames, fps, silent, dir, signal, onProgress: (p) => { encoded = p; tell(); } });
        }
        if (ext) try { fs.renameSync(made, out); } catch { fs.copyFileSync(made, out); } // only a whole one takes the place of the last; copied when that is still open
        const small = parts.filter((p) => p.small).map((p) => p.id);
        const bytes = ext ? fs.statSync(out).size : fs.readdirSync(out).reduce((n, f) => n + fs.statSync(path.join(out, f)).size, 0);
        Object.assign(job, { state: 'done', progress: 1, path: out, stamp: Date.now(), small, bytes, frames });
        return `Rendered ${job.path} (${name}, ${size.width}x${size.height} at ${fps} fps, ${(frames / fps).toFixed(2)}s, ${(bytes / 1e6).toFixed(1)} MB)${small.length ? `\nScaled up from a smaller source: ${small.join(', ')}` : ''}`;
      } catch (e) {
        if (job.error || !signal.aborted) {
          Object.assign(job, { state: 'failed', error: job.error ?? e.message });
          throw new Problem(`Full quality render failed. ${job.error}`);
        }
        S.final = null;
        return 'Full quality render cancelled.';
      } finally {
        fs.rm(dir, { recursive: true, force: true }, () => {});
        changed();
      }
    })();
  }

  /** Show the last video or frame in the computer's own file window. */
  function reveal(what) {
    const file = S[what]?.path;
    if (!file || !fs.existsSync(file)) throw new Problem('The file is not in the renders folder any more.');
    const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [`/select,"${file}"`]] : process.platform === 'darwin' ? ['open', ['-R', file]] : ['xdg-open', [path.dirname(file)]];
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsVerbatimArguments: true }).on('error', () => {}).unref();
  }

  // ---------------------------------------------------------------- prompts

  /** A frame of the video, said so that it stays true when parts move: which clip, and how far in. */
  function locate({ clip: id, local: at }) {
    const clip = S.clips[id], seg = S.timeline.segs.find((s) => s.id === id);
    if (!clip) throw new Problem('That frame is no longer in the video.');
    const local = Math.max(0, Math.min(clip.frames - 1, Math.round(at)));
    return { clip: id, local, global: (seg?.start ?? 0) + local };
  }

  async function addPrompt({ node, frame, range, region, text, send }) {
    text = String(text ?? '').trim();
    if (!text) throw new Problem('The prompt is empty.');
    const p = { id: `p${(S.lastPrompt = (S.lastPrompt ?? 0) + 1)}`, node, where: need(node).map((n) => n.text), text, state: 'draft', at: Date.now() };
    if (frame) {
      p.frame = locate(frame);
      if (region) p.region = Object.fromEntries(['x', 'y', 'w', 'h'].map((k) => [k, Math.max(0, Math.min(1, Number(region[k]) || 0))]));
      // What the human was looking at, kept even after the clip is replaced.
      await still(`${clipBase({ id: frame.clip, ver: S.clips[frame.clip].ver })}.mp4`, p.frame.local, S.fps, at('stills', `${p.id}.png`), { box: p.region });
    } else if (range) {
      const [from, to] = [locate(range.from), locate(range.to)].sort((a, b) => a.global - b.global);
      p.range = { from, to };
      const video = at(`preview-${S.timeline.version}.mp4`);
      [, p.shown] = await Promise.all([still(video, from.global, S.fps, at('stills', `${p.id}.png`)), sheet(video, to.global - from.global + 1, at('stills', `${p.id}.jpg`), { from: from.global, fps: S.fps })]);
    }
    S.prompts.push(p);
    if (send) sendPrompts([p.id]); else changed();
    return p;
  }

  function sendPrompts(ids, withSpec = false) {
    for (const p of S.prompts) if (p.state === 'draft' && (!ids || ids.includes(p.id))) p.state = 'sent';
    if (withSpec && unread().length) S.specSent = true;
    changed();
    setTimeout(deliver, 60);
  }

  const reach = (chain) => { const at = scopeOf(chain).at(-1); return at.id === 'video' ? 'the whole video' : `everything in "${at.id}"`; };
  const pct = (n) => `${Math.round(n * 100)}%`;
  const heardAt = (from, to = from + 1) => beds(S.timeline).filter((b) => b.start < to && b.end > from).map((b) => `  what was playing: ${b.file} at ${((Math.max(from, b.start) - b.start) / S.fps).toFixed(2)}s (on ${b.id})`);
  function describe(p) {
    const lines = [`[${p.id}] ${p.where.join(' > ')}  (id: ${p.node})`];
    const chain = trail(p.node);
    if (p.frame) {
      lines.push(`  frame ${p.frame.global} of the video = frame ${p.frame.local} (${(p.frame.local / S.fps).toFixed(3)}s) of clip "${p.frame.clip}"`);
      if (p.region) lines.push(`  boxed area: x ${pct(p.region.x)} to ${pct(p.region.x + p.region.w)}, y ${pct(p.region.y)} to ${pct(p.region.y + p.region.h)}`);
      lines.push(`  what they saw: ${at('stills', `${p.id}.png`)}`);
      lines.push(...heardAt(p.frame.global));
    } else if (p.range) {
      const { from, to } = p.range, last = to.global + 1;
      lines.push(`  a stretch of time: frames ${from.global} to ${to.global} of the video, ${seconds(from.global)}s to ${seconds(last)}s (${seconds(last - from.global)}s long)`);
      for (const s of S.timeline.segs.filter((s) => s.start < last && s.start + s.frames > from.global)) {
        const [a, b] = [Math.max(0, from.global - s.start), Math.min(s.frames, last - s.start)];
        lines.push(`    frames ${a} to ${b - 1} (${(a / S.fps).toFixed(3)}s to ${(b / S.fps).toFixed(3)}s) of clip "${s.id}"`);
      }
      lines.push(`  what they saw: ${at('stills', `${p.id}.jpg`)} (frames ${p.shown.join(', ')} of the video)`, ...heardAt(from.global, last));
    } else lines.push(p.node === 'video' ? '  about the whole video' : chain && isDirection(chain) ? `  about this direction, which applies to ${reach(chain)}` : '  about this whole part');
    const s = !p.frame && !p.range && S.sounds[p.node];
    if (s) lines.push(`  its sound: ${s.files[s.take].file}${s.files.length > 1 ? ` (take ${s.take + 1} of ${s.files.length})` : ''}`);
    lines.push(`  "${p.text}"`);
    return lines.join('\n');
  }

  let news = null; // whether rendering was 'paused' or 'resumed' since the agent last heard
  const PAUSED = 'The human paused all rendering. What you asked for is frozen or waits its turn, and goes on by itself when they resume, so leave it. Until then start no renders of your own, and stop any that are running.';
  /** Hand everything sent so far to the waiting agent. */
  function deliver() {
    if (!waiter) return;
    const sent = S.prompts.filter((p) => p.state === 'sent');
    if (!sent.length && !S.specSent && !news) return;
    const work = sent.length || S.specSent, text = news ? [`${news === 'paused' ? PAUSED : 'The human resumed rendering.'}\n`] : [];
    if (sent.length) text.push(`${sent.length} prompt${sent.length > 1 ? 's' : ''} from the human:\n`, sent.map(describe).join('\n\n'));
    if (S.specSent) text.push(`${sent.length ? '\n' : ''}The human edited the spec and wants it built:\n\n${showDiff(unread())}`);
    const { reply } = waiter;
    waiter = null;
    leaving = setTimeout(forget, 120e3).unref(); // it starts another wait first thing, so by then it is not coming back
    for (const p of sent) p.state = 'seen';
    if (S.specSent) caughtUp(S.text);
    news = null;
    text.push(...toSort(), work ? '\nStart another wait now, then do these. Close each prompt with done.' : 'Start another wait now.');
    save(); // on disk first: if anything stops now, status still lists them as open
    reply(text.join('\n'));
    changed();
  }

  // ---------------------------------------------------------------- what the UI sees

  // Only what is known: whether an agent is listening now, what is rendering, and what the agent says it
  // is doing, for as long as it is there to say so. Nothing is inferred from what happened a while ago.
  const forget = () => { S.notes = {}; changed(); };

  /** The line of an error that says what went wrong. Many tools print more after it. */
  const gist = (text) => { const lines = text.trim().split('\n'); return (lines.findLast((l) => /^\s*[\w.]*(Error|Exception)\b.*:/.test(l)) ?? lines.at(-1)).trim(); };
  function view(forAgent = false) {
    const { timeline } = S;
    const ranges = places(timeline);

    const parts = [];
    walk(S.tree, (n, parents) => {
      const clip = S.clips[n.id];
      const job = jobs.get(n.id);
      const range = ranges.get(n.id);
      const chain = [...parents, n];
      const part = { id: n.id, parent: parents.at(-1)?.id ?? null, depth: parents.length, text: n.text, body: n.body, kind: n.kind, line: n.line };
      if (isDirection(chain)) Object.assign(part, { direction: true, reach: reach(chain) });
      else if (unsorted(chain)) part.unsorted = true;
      const s = S.sounds[n.id];
      if (s) part.sound = { take: s.take, takes: s.files.map((f) => path.basename(f.file)), chosen: !!s.chosen, stale: misfit(chain, ranges) };
      if (range) {
        Object.assign(part, range);
        const mid = Math.floor(range.start + (range.end - range.start) * 0.4);
        const seg = timeline.segs.find((s) => mid >= s.start && mid < s.start + s.frames);
        if (seg) part.thumb = `/thumb/${seg.id}/${seg.ver}/${mid - seg.start}.jpg`;
      }
      if (clip && !part.direction) { part.clip = true; part.stale = stale(chain); }
      if (parents.some((p) => S.clips[p.id])) part.inside = true;
      if (job) Object.assign(part, { job: job.state, progress: job.progress });
      if (S.errors[n.id]) part.error = gist(S.errors[n.id]);
      if (S.notes[n.id] && (waiter || forAgent)) part.note = S.notes[n.id];
      parts.push(part);
    });
    return {
      title: S.tree.text, spec: path.basename(spec), fps: S.fps, size: S.size, preview: S.preview, full: S.full ?? Math.min(...S.size), jobs: S.jobs, timeline, parts,
      prompts: S.prompts.map((p) => ({ ...p, note: waiter ? S.notes[p.id] : undefined, still: p.frame || p.range ? `/still/${p.id}.png` : null })),
      specSent: S.specSent, listening: !!waiter, final: S.final, frame: frameNow(), queue: lineup(), paused: !!paused, formats: able,
    };
  }

  // ---------------------------------------------------------------- agent commands

  const cli = {
    ping: () => spec,
    status() {
      const v = view(true);
      const rows = v.parts.map((p) => {
        const state = p.direction ? `direction for ${p.reach}` : p.unsorted ? 'not sorted' : p.job ? [p.job, p.progress !== null && pct(p.progress)].filter(Boolean).join(' ') : p.error ? `FAILED: ${p.error}` : p.stale ? `OUT OF DATE (${p.stale === 'spec' ? 'spec' : 'the direction it follows'} changed since it was rendered)`
          : p.clip ? 'built' : p.inside ? 'inside the clip above' : p.start !== undefined ? '' : '-';
        const time = p.start === undefined ? '' : `  ${seconds(p.start)}-${seconds(p.end)}s`;
        const s = p.sound;
        const sound = s ? `  sound: ${s.takes[s.take]}${s.takes.length > 1 ? ` (take ${s.take + 1} of ${s.takes.length}${s.chosen ? ', the human\'s pick' : ''})` : ''}${s.stale ? ` OUT OF DATE (${s.stale})` : ''}` : '';
        return `${'  '.repeat(p.depth)}${p.id}  "${p.text.length > 80 ? `${p.text.slice(0, 80)}...` : p.text}"  ${state}${time}${sound}${p.note ? `  [${p.note}]` : ''}`;
      });
      const size = dims(S.preview);
      const out = [`${spec}`, `${S.size.join('x')} at ${S.fps} fps, preview ${size.width}x${size.height}, ${v.timeline.total} frames (${seconds(v.timeline.total)}s)`, ...(paused ? [PAUSED] : []), '', ...rows];
      const open = S.prompts.filter((p) => p.state === 'seen');
      if (open.length) out.push('', 'Prompts you have picked up but not closed:', '', open.map(describe).join('\n\n'));
      const sent = S.prompts.filter((p) => p.state === 'sent').length;
      if (sent) out.push('', `${sent} more sent. Run wait to get them.`);
      const known = S.specSent ? S.text : S.settled, news = diff(S.read, known), typing = diff(known, S.text);
      if (news.length) out.push('', 'Spec changed since your last sync:', showDiff(news));
      out.push(...toSort());
      if (typing.length) out.push('', 'The human is still changing the spec. Leave this until they send it:', showDiff(typing));
      return out.join('\n');
    },
    building({ args: [id, ...what] }) {
      if (!S.prompts.some((p) => p.id === id && p.state === 'seen')) { need(id); if (what.length) claim(id); }
      if (what.length) S.notes[id] = what.join(' '); else delete S.notes[id];
      changed();
      return 'ok';
    },
    async render({ args: [id], command, marks, cwd }) {
      if (id === 'all') {
        const ids = segments().map((s) => s.id);
        if (!ids.length) throw new Problem('Nothing has been rendered yet.');
        const results = await Promise.allSettled(ids.map((x) => render(x, keep(x))));
        const text = results.map((r) => r.value ?? r.reason.message).join('\n\n');
        if (results.some((r) => r.reason)) throw new Problem(text);
        return text;
      }
      need(id);
      if (!command?.length) {
        if (!S.clips[id]) throw new Problem(`"${id}" has no kept command yet. Give one after --`);
        return render(id, { ...keep(id), ...(marks.length ? { marks: marksFor(id, marks) } : {}) });
      }
      const kept = command.length === 1 && /\s/.test(command[0]) ? command[0] : command;
      if (!JSON.stringify(kept).includes('{out}')) throw new Problem('The command must write its video to {out}. In PowerShell, quote it: "{out}"');
      return render(id, { command: kept, cwd, marks: marksFor(id, marks) });
    },
    use({ args: [id, file], marks, cwd }) {
      if (!file) throw new Problem('use <id> <file>');
      const full = path.resolve(cwd, file);
      if (!fs.existsSync(full)) throw new Problem(`No file at ${full}`);
      return render(id, { file: full, marks: marksFor(id, marks) });
    },
    async drop({ args: [id] }) {
      need(id);
      jobs.get(id)?.abort.abort();
      delete S.clips[id];
      delete S.errors[id];
      await assemble();
      return `${id} has no clip now.`;
    },
    async direction({ args }) {
      const off = args[0] === 'off', none = args.length === 1 && args[0] === 'none', ids = none ? [] : off ? args.slice(1) : args;
      if (!ids.length && !none) throw new Problem('direction <id>..., direction off <id>..., or direction none if all of it is filmed');
      for (const id of ids) { need(id); if (id === 'video') throw new Problem('The whole video cannot be direction.'); }
      resort(() => { for (const id of ids) { S.direction[id] = !off; delete S.errors[id]; } });
      markSorted(ids);
      changed();
      await relay();
      const filmed = S.tree.children.filter((n) => !isDirection([S.tree, n]) && !unsorted([S.tree, n])).map((n) => n.id);
      return [...ids.map((id) => (isDirection(trail(id)) ? `${id}: direction for ${reach(trail(id))}` : `${id}: filmed`)), `The video is: ${filmed.join(', ') || 'nothing yet'}`].join('\n');
    },
    async audio({ args, cwd }) {
      const [id, files] = args.length > 1 ? [args[0], args.slice(1)] : ['video', args];
      if (!files.length) throw new Problem('audio [id] <file> [another take]..., or audio [id] none');
      const chain = need(id), scope = scopeOf(chain);
      if (files[0] === 'none') {
        resort(() => delete S.sounds[id]);
        await assemble();
        return `No sound on ${id}.`;
      }
      const full = files.map((f) => path.resolve(cwd, f));
      for (const f of full) if (!fs.existsSync(f)) throw new Problem(`No file at ${f}`);
      const pictures = full.map((_, i) => at('tmp', `${id}.take-${i + 1}.jpg`));
      const heard = await Promise.all(full.map((f, i) => listen(f, pictures[i]))).catch((e) => { throw new Problem(e.message); });
      resort(() => { S.sounds[id] = { files: full.map((file, i) => ({ file, seconds: heard[i].seconds })), take: 0, said: wording(chain.at(-1)), fits: fitting(chain, heard[0].seconds) }; });
      delete S.notes[id];
      await assemble();
      const range = places(S.timeline).get(scope.at(-1).id);
      const lasts = range && (range.end - range.start) / S.fps;
      return [
        ...heard.map((h, i) => `${path.basename(full[i])}: ${h.seconds.toFixed(2)}s, ${loud(h)}: ${pictures[i]}`),
        range ? `Plays under ${scope.at(-1).id}, ${seconds(range.start)}-${seconds(range.end)}s (${lasts.toFixed(2)}s).${heard.some((h) => h.seconds > lasts + 0.05) ? ' What does not fit is faded out.' : ''}`
          : `${scope.at(-1).id} is not in the video yet, so this waits for it.${scope === chain && chain.length > 1 ? ` If "${id}" is a line about sound and not something to film, say so: direction ${id}` : ''}`,
        ...(full.length > 1 ? ['The human picks a take in the UI. Until then it is the first one.'] : []),
      ].join('\n');
    },
    ok({ args }) {
      const ranges = places(S.timeline);
      const ids = args[0] === 'all' ? chains().map((c) => c.at(-1).id).filter((id) => S.clips[id] || S.sounds[id]) : args;
      if (!ids.length) throw new Problem('ok <id>..., or ok all');
      for (const id of ids) {
        const chain = need(id), s = S.sounds[id];
        if (!S.clips[id] && !s) throw new Problem(`"${id}" has no clip or sound.`);
        if (S.clips[id]) Object.assign(S.clips[id], asks(chain));
        if (s) Object.assign(s, { said: wording(chain.at(-1)), fits: fitting(chain, s.files[s.take].seconds) });
      }
      changed();
      return 'Marked as up to date.';
    },
    sync({ args: [id] }) {
      const now = S.specSent ? S.text : S.settled, changes = diff(S.read, now);
      const p = id && S.prompts.find((x) => x.id === id);
      if (id && !p) throw new Problem(`No prompt called ${id}.`);
      if (p && changes.length) p.spec = [...(p.spec ?? []), ...changes];
      caughtUp(now);
      changed();
      return changes.length ? `Read. If any of this is not yours, the human wrote it; build it too:\n${showDiff(changes)}` : 'The spec has not changed since your last sync.';
    },
    done({ args: [id, ...words] }) {
      const p = S.prompts.find((x) => x.id === id);
      if (!p) throw new Problem(`No prompt called ${id}.`);
      Object.assign(p, { state: 'done', reply: words.join(' '), doneAt: Date.now() });
      delete S.notes[p.id];
      delete S.notes[p.node];
      changed();
      const left = S.prompts.filter((x) => x.state === 'seen').length;
      return left ? `Closed. ${left} still open.` : 'Closed. None left open.';
    },
    final: ({ args: [height, id], options: { fps, from, to, under, ...rest } = {} }) => {
      const number = (v) => (v === undefined ? undefined : Number(v)), frame = (s) => (s === undefined ? undefined : Math.round(Number(s) * S.fps));
      return final({ height: number(height), id, fps: number(fps), from: frame(from), to: frame(to), under: number(under), ...rest });
    },
  };
  const keep = (id) => { const { command, file, cwd, marks } = S.clips[id]; return { command, file, cwd, marks }; };

  // ---------------------------------------------------------------- http

  const thumbs = new Map();
  function thumb(id, ver, frame) {
    const out = at('thumbs', `${id}.${ver}.${frame}.jpg`);
    if (!thumbs.has(out)) thumbs.set(out, fs.existsSync(out) ? Promise.resolve() : still(`${clipBase({ id, ver })}.mp4`, frame, S.fps, out, { width: 192 }));
    return thumbs.get(out).then(() => out, (e) => { thumbs.delete(out); throw e; });
  }

  function sendFile(req, res, file, cache = 'no-cache') {
    let stat;
    try { stat = fs.statSync(file); } catch { res.writeHead(404).end(); return; }
    const head = { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': cache, 'accept-ranges': 'bytes' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let from = 0, to = stat.size - 1;
    if (range && (range[1] || range[2])) {
      if (range[1]) { from = Number(range[1]); if (range[2]) to = Math.min(to, Number(range[2])); } else from = Math.max(0, stat.size - Number(range[2]));
      if (from > to) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end(); return; }
      head['content-range'] = `bytes ${from}-${to}/${stat.size}`;
    }
    res.writeHead(range ? 206 : 200, { ...head, 'content-length': to - from + 1 });
    if (req.method === 'HEAD' || !stat.size) { res.end(); return; }
    fs.createReadStream(file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res);
  }

  const readJson = async (req) => {
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > 1e6) throw new Problem('Too large.'); }
    return text ? JSON.parse(text) : {};
  };
  const FOREVER = 'public, max-age=31536000, immutable';

  const server = http.createServer(async (req, res) => {
    const here = [`127.0.0.1:${port}`, `localhost:${port}`];
    // Other websites must not be able to reach this server through the browser.
    if (!here.includes(req.headers.host) || (req.headers.origin && !here.some((h) => req.headers.origin === `http://${h}`))) { res.writeHead(403).end(); return; }
    const url = new URL(req.url, 'http://x');
    const [, top, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    const json = (data, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (!top) return sendFile(req, res, path.join(UI, 'index.html'));
        if (top === 'events') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
          res.write(`event: state\ndata: ${JSON.stringify(view())}\n\nevent: spec\ndata: ${JSON.stringify(specPage())}\n\n`);
          streams.add(res);
          req.on('close', () => streams.delete(res));
          return;
        }
        if (top === 'preview' && /^\d+\.mp4$/.test(rest[0])) return sendFile(req, res, at(`preview-${rest[0]}`), FOREVER);
        if (top === 'thumb' && /^[a-z0-9-]+$/.test(rest[0]) && /^\d+$/.test(rest[1]) && /^\d+\.jpg$/.test(rest[2])) return sendFile(req, res, await thumb(rest[0], Number(rest[1]), parseInt(rest[2], 10)), FOREVER);
        if (top === 'still' && /^p\d+\.png$/.test(rest[0])) return sendFile(req, res, at('stills', rest[0]), FOREVER);
        if (top === 'renders') return sendFile(req, res, path.join(path.dirname(spec), 'renders', path.basename(rest[0] ?? '')));
        if (/^[a-z]+\.(js|css|svg)$/.test(top)) return sendFile(req, res, path.join(UI, top));
        return res.writeHead(404).end();
      }
      const body = await readJson(req);
      if (top === 'cli') {
        if (body.name === 'wait') {
          waiter?.reply('Another wait took over from this one.');
          const mine = { reply: (text) => json({ text, code: 0 }) };
          waiter = mine;
          clearTimeout(leaving);
          res.on('close', () => { if (waiter === mine) { waiter = null; forget(); } }); // stopped, not answered
          changed();
          deliver();
          return;
        }
        if (!Object.hasOwn(cli, body.name)) throw new Problem(`Unknown command "${body.name}". Run help.`);
        const text = await cli[body.name]({ args: [], marks: [], cwd: process.cwd(), ...body });
        return json({ text, code: 0 });
      }
      if (top === 'prompts' && req.method === 'POST') return json(await addPrompt(body));
      if (top === 'prompts') {
        const p = S.prompts.find((x) => x.id === rest[0]);
        if (!p) throw new Problem('That prompt is gone.');
        if (req.method === 'DELETE') S.prompts.splice(S.prompts.indexOf(p), 1);
        else if (p.state !== 'draft') throw new Problem('That prompt has already been sent.');
        else if (String(body.text ?? '').trim()) p.text = String(body.text).trim();
        changed();
        return json({});
      }
      if (top === 'spec') return json(editSpec(req.method === 'DELETE' ? { base: S.text, text: S.settled } : body));
      if (top === 'send') { sendPrompts(body.ids, body.spec); return json({}); }
      if (top === 'take') {
        const s = S.sounds[body.id];
        if (!s?.files[body.take]) throw new Problem('That take is gone.');
        Object.assign(s, { take: body.take, chosen: true });
        await assemble();
        return json({});
      }
      if (top === 'final') { final(body).catch(() => {}); return json({}); }
      if (top === 'frame') { finalFrame(Number(body.height), body).catch(() => {}); return json({}); }
      if (top === 'settings') { settings(body); return json({}); }
      const what = body.what === 'frame' ? 'frame' : 'final';
      if (top === 'reveal') { reveal(what); return json({}); }
      if (top === 'cancel') { stops[what]?.abort(); return json({}); }
      if (top === 'pause') { await setPaused(body.on === true); return json({}); }
      res.writeHead(404).end();
    } catch (e) {
      if (!(e instanceof Problem)) console.error(e);
      if (res.headersSent) return res.end();
      json(top === 'cli' ? { text: e.message, code: 1 } : { error: e.message }, top === 'cli' ? 200 : 400);
    }
  });

  port = Number(port);
  for (;;) {
    const ok = await new Promise((resolve, reject) => {
      server.once('error', (e) => (e.code === 'EADDRINUSE' ? resolve(false) : reject(e)));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (ok) break;
    port++;
  }

  readSpec();
  if (!S.sorted) { S.sorted = []; if ([S.clips, S.direction].some((x) => Object.keys(x).length)) markSorted(); } // from before this was kept: an agent has been at it
  resort(() => {}); // clips from before direction was tracked start out matching it
  save();
  if (S.timeline.segs.length && !fs.existsSync(at(`preview-${S.timeline.version}.mp4`))) assemble().catch(report);
  if (flags.preview) settings({ preview: Number(flags.preview) });
  fs.watchFile(spec, { interval: 300 }, readSpec);

  fs.writeFileSync(at('server.json'), JSON.stringify({ port, pid: process.pid, code: CODE }));
  const link = `http://127.0.0.1:${port}`;
  console.log(`videospec is running at ${link}\nSpec: ${spec}`);
  if (browser) {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', link]] : process.platform === 'darwin' ? ['open', [link]] : ['xdg-open', [link]];
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: true }).on('error', () => {}).unref();
  }
}
