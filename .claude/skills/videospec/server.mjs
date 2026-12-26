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
import { parse, adopt, walk, wording, dataDir } from './spec.mjs';
import { diff, hunks, merge, showDiff } from './ui/lines.js';
import { queue, RANK } from './work.mjs';
import { door, lane, viewpoint, area } from './fly.mjs';
import { reel, wanted } from './reel.mjs';
import { run, ingest, sounding, unroll, join, listen, still, picture, sheet, encode, formats, checkTools, FORMATS, QUALITIES } from './media.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(HERE, 'ui');
/** Which version of this tool a server is running, so `open` can replace an older one. */
export const CODE = createHash('sha1').update(['server.mjs', 'work.mjs', 'fly.mjs', 'reel.mjs', 'share.mjs', 'share.ps1', 'spec.mjs', 'media.mjs', 'ui/lines.js'].map((f) => fs.readFileSync(path.join(HERE, f))).join()).digest('hex').slice(0, 12);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webm': 'video/webm', '.mov': 'video/quicktime' };

/** Something the caller got wrong: shown as is, without a stack. */
class Problem extends Error {}

export async function serve({ spec, port = 4747, browser = true, ...flags }) {
  await checkTools();
  const able = await formats();
  const home = dataDir(spec);
  const at = (...p) => path.join(home, ...p);
  for (const d of ['clips', 'thumbs', 'stills', 'shots', 'tmp']) fs.mkdirSync(at(d), { recursive: true });
  fs.writeFileSync(path.join(home, '..', '.gitignore'), '*\n');

  // ---------------------------------------------------------------- state

  const S = {
    size: [1920, 1080], fps: 24, preview: 480, full: null, jobs: Math.max(2, Math.min(6, Math.floor(os.cpus().length / 4))), limit: 100, paused: null, n: 0,
    tree: null, text: null, read: null, settled: null, fresh: [], gone: {}, clips: {}, direction: {}, sorted: null, sounds: {}, laid: '[]', notes: {}, errors: {}, prompts: [],
    timeline: { version: 0, segs: [], total: 0, audio: false }, final: null, shots: {}, specSent: false,
  };
  try { Object.assign(S, JSON.parse(fs.readFileSync(at('state.json'), 'utf8'))); } catch { /* first run */ }
  if (flags.size) S.size = flags.size.split('x').map(Number);
  if (flags.fps) S.fps = Number(flags.fps);
  if (flags.jobs) S.jobs = Number(flags.jobs);
  if (S.size.length !== 2 || !S.size.every((n) => n > 0)) throw new Error('--size looks like 1920x1080');
  if (!Number.isInteger(S.fps) || S.fps < 1) throw new Error('--fps is a whole number, like 24');
  if (S.final?.state === 'rendering' || S.final?.frame !== undefined) S.final = null;
  for (const [key, shot] of Object.entries(S.shots)) if (shot.state !== 'done') delete S.shots[key];
  S.notes = {};
  for (const clip of Object.values(S.clips)) clip.short ??= S.preview;
  if (S.audio) S.sounds.video ??= { files: [{ file: S.audio, seconds: 1e6 }], take: 0 }; // from before sounds could go on any part
  delete S.audio;
  delete S.frames;

  const jobs = new Map(); // id -> { state, progress, abort }
  const streams = new Set();
  let waiter = null;
  let lastSeen = 0;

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
    queued ??= setTimeout(() => { queued = null; sharpen(); save(); push('state', view()); }, 40);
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
    const going = [...jobs].filter(([id, job]) => trail(id) && job.asked && job.asked.under === guidance(trail(id)));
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
    if (range && S.timeline.segs.some((x) => x.start < range.end && x.start + x.frames > range.start && rough(S.clips[x.id]))) return null; // its length may still change by a few frames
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
    tidyShots();
  }
  const inSeconds = (laid, from = 0) => laid.map((b) => ({ ...b, from: (b.start - from) / S.fps, to: (b.end - from) / S.fps }));
  const clipBase = ({ id, ver }) => at('clips', `${id}.${ver}`);

  // ---------------------------------------------------------------- rendering

  /** The part on screen, and whether it plays. What the human looks at gets better first, then what comes after it. */
  let onScreen = null;
  const away = () => {
    const ids = chains().map((c) => c.at(-1).id), at = ids.indexOf(onScreen?.id);
    return (id) => { const n = ids.indexOf(id); return n < 0 || at < 0 ? 1 + n : (n - at + ids.length) % ids.length; };
  };
  const renders = queue({ settings: () => ({ jobs: S.jobs, limit: S.limit, paused: S.paused, playing: onScreen?.playing, away: away() }), changed: () => changed() });
  let told = false;
  /** While anything renders, tell the page once a second how it goes and how long it still takes. */
  setInterval(() => {
    const any = renders.busy() || outside.size > 0;
    if (!any && !told) return;
    told = any; // once more after the last, so that the page hears it is over
    push('work', { queue: queueRows(), parts: Object.fromEntries([...jobs].map(([id, job]) => [id, { ...(job.info?.() ?? { work: 'waiting', progress: 0 }), sharpening: job.sharpening }])), final: S.final?.state === 'rendering' ? finalNow() : null });
  }, 1000).unref();

  /**
   * A part is filmed in passes: rough first (small, a few frames a second), so there is soon something to watch,
   * and then again and again as something better, while nothing more urgent is waiting. The parts take turns, the
   * roughest first. A command gets the size and frame rate of the pass. If it asks for {pass} too, 1 to 4, it can also
   * spend less on the early ones; then the last two are the same size, and only 4 has to have the full look.
   */
  const PASSES = ['', 'rough', 'draft', 'smooth', 'full'];
  const takesPass = (clip) => JSON.stringify(clip.command ?? '').includes('{pass}');
  const lastPass = (clip) => (clip.file ? 0 : takesPass(clip) ? 4 : 3);
  const rough = (clip) => !!clip?.pass && clip.pass < lastPass(clip);
  /** A frame rate about `by` times slower, whose frames are all frames of the video if there is one. */
  const slower = (by) => {
    const want = S.fps / by, even = Array.from({ length: S.fps }, (_, i) => i + 1).filter((n) => S.fps % n === 0 && n > want * 0.75 && n < want * 1.25);
    return even.sort((a, b) => Math.abs(a - want) - Math.abs(b - want))[0] ?? Math.max(1, Math.round(want));
  };
  const sizeOf = (pass) => (pass === 1 ? { ...dims(Math.min(S.preview, Math.max(144, Math.round(S.preview * 0.5625)))), fps: slower(4) } : { ...dims(S.preview), fps: pass === 2 ? slower(2) : S.fps });
  /** How long the last pass takes at most, from how long the rough one did. */
  const guess = (ms) => { const a = sizeOf(1), b = sizeOf(4); return (ms * b.width * b.height * b.fps) / (a.width * a.height * a.fps); };
  const QUICK = Number(process.env.VIDEOSPEC_QUICK ?? 30) * 1e3; // a part that renders in this time is not worth showing rough

  /** Our own page renderer can always make one frame alone, whether or not the command says so. */
  const withFrame = (c) => (Array.isArray(c) && c.some((a) => /(^|[\\/])capture\.mjs$/.test(a)) && !c.includes('--frame') ? [...c, '--frame', '{frame}'] : c);
  /** Can this part's command make one frame alone? */
  const oneFrame = (clip) => !!clip.command && JSON.stringify(withFrame(clip.command)).includes('{frame}');
  /** Can this part's command show one moment live, for the human to fly through? */
  const flies = (clip) => !!clip.command && JSON.stringify(clip.command).includes('{live}');
  /** Can this part's command draw one area of a frame alone? */
  const oneArea = (clip) => oneFrame(clip) && JSON.stringify(clip.command).includes('{box}');
  /** An area is drawn as large as a screen can show it. */
  const areaSize = ([, , w, h]) => { const wide = w * S.size[0], high = h * S.size[1], k = Math.min(1600 / wide, 1000 / high), even = (n) => Math.max(16, Math.round((n * k) / 2) * 2); return { width: even(wide), height: even(high), fps: S.fps }; };
  /** What a part's command can leave out of a picture, as the agent said it: "motion=Motion blur,focus=Focus blur". */
  function hideable(said, command) {
    if (said === undefined) return {};
    if (said === 'none') return { hides: undefined };
    const hides = String(said).split(',').map((one) => { const [, name, label] = one.match(/^\s*([a-z]\w*)\s*=\s*(\S.*?)\s*$/i) ?? []; if (!name || name === 'none' || label.length > 30) throw new Problem('--can-hide takes names and what to call them, like "motion=Motion blur,focus=Focus blur".'); return { name, label }; });
    if (new Set(hides.map((h) => h.name)).size < hides.length) throw new Problem('--can-hide has a name twice.');
    if (!JSON.stringify(command ?? '').includes('{off}')) throw new Problem('With --can-hide the command needs {off}: what the human switched off, with commas between, or none.');
    return { hides };
  }
  /** What the human switched off, of what this part can leave out. Only for single pictures they look at: a video always has everything. */
  const offIn = (clip) => (clip.hides ?? []).filter((h) => S.off?.includes(h.name));
  const offText = (off) => off.map((h) => h.name).join() || 'none';
  /** A part's kept command with everything it asked for filled in. */
  const filled = (clip, values) => {
    const all = { box: 'all', off: 'none', live: 0, ...values }, fill = (s) => s.replace(/\{(out|width|height|fps|quality|frame|pass|live|box|off)\}/g, (_, k) => all[k]), command = withFrame(clip.command);
    return Array.isArray(command) ? command.map(fill) : fill(command);
  };
  /** Run a part's kept command at some size, for all of it or one frame. Returns the file it made, or the finished file of a part that has only that. */
  async function produce(clip, id, { size, quality, tag, pass = 4, on, onLook, settings = [], frame = 'all', box = 'all', off = 'none' }) {
    if (!clip.command) return clip.file;
    const out = at('tmp', `${id}.${tag}.${frame === 'all' ? 'mp4' : 'png'}`);
    fs.rmSync(out, { force: true });
    let rest = ''; // output comes in pieces, not lines
    await run(filled(clip, { out, ...size, quality, frame, pass, box, off }), {
      cwd: clip.cwd, signal: on.signal, started: on.started,
      // A line "look <image>" is what there is to see so far, and "settings Samples: 16" is what it is made with. "12/96" or "40%" anywhere else is progress.
      onText: (s) => {
        const lines = (rest + s).split(/\r?\n/);
        rest = lines.pop();
        if (onLook) for (const l of lines) if (l.startsWith('look ')) onLook(path.resolve(clip.cwd ?? '.', l.slice(5).trim()));
        for (const l of lines) if (l.startsWith('settings ') && settings.length < 40 && !settings.includes(l.slice(9).trim())) settings.push(l.slice(9).trim().slice(0, 200));
        const m = [...s.replace(/^(look|settings) .*$/gm, '').matchAll(/(\d+)\s*\/\s*(\d+)|(\d+(?:\.\d+)?)\s*%/g)].pop();
        on.heard(m ? Math.min(1, m[3] ? m[3] / 100 : m[1] / m[2] || 0) : undefined);
      },
    });
    if (!fs.existsSync(out)) throw new Error(`The command finished but wrote nothing to {out} (${out}).`);
    return out;
  }

  /** Film one pass of a part, when it is its turn. Gives the clip it makes and what to look at. */
  async function film(id, how, pass, job, turn) {
    const ver = ++S.n, short = S.preview, base = clipBase({ id, ver });
    const task = renders.add({ ...turn, id, signal: job.abort.signal, expect: () => (how.file ? undefined : passTime(id, pass)), then: () => passesAfter(id, how, pass), row: partRow(id, how, pass, job) }, async (on) => {
      const settings = [], size = sizeOf(pass), file = how.file ?? (await produce(how, id, { size, quality: 'preview', tag: ver, pass, on, settings })); // a finished file is what plays, whatever command it has
      const took = on.active(), info = await ingest(file, base, { ...dims(short), signal: on.signal });
      if (!how.file) learnPass(id, pass, took, info.frames);
      if (!how.file) await fsp.rm(file, { force: true });
      return { ...info, took, made: { ...info.source, ...(how.file ? {} : { fps: size.fps }), settings, took: how.file ? undefined : Math.round(took / 1000), at: Date.now() } };
    });
    job.info = task.info;
    const made = await task.done;
    const [picks, heard] = await Promise.all([sheet(`${base}.mp4`, made.frames, `${base}.jpg`), made.audio ? listen(`${base}.wav`, `${base}.sound.jpg`) : null]);
    if (jobs.get(id) !== job) throw new Error('Cancelled');
    return { clip: { ver, short, frames: made.frames, audio: made.audio, pass, made: made.made }, took: made.took, base, picks, heard };
  }

  /** A command that asks for {live} and {pass} sends a part's early passes as single pictures, in the order we ask for. */
  const singly = (clip) => !clip.file && flies(clip) && takesPass(clip);
  /**
   * The rough pass, or the ones after it in one go, picture by picture: from the frame on screen on, wherever the human goes.
   * `show(clip)` puts what there is so far in the video, more often at first. Gives the same as `film`.
   */
  async function stream(id, how, pass, job, turn, show) {
    const look = pass === 1 ? 'rough' : 'good', before = look === 'good' ? S.clips[id] : null, short = S.preview, size = dims(short), step = Math.max(1, Math.round(S.fps / slower(4))), settings = [], mark = ++S.n;
    let r = null, sound = null, shown = 0, showing = null, last = null, took = 0, from = 0;
    const goal = () => (look === 'rough' ? wanted({ frames: r.frames, fps: S.fps, from: 0, look, step, came: new Set() }).length : r.frames);
    const cut = async (signal) => {
      const ver = ++S.n, base = clipBase({ id, ver }), had = r.reel.came.size;
      await Promise.all([r.reel.film(`${base}.mp4`, { fps: S.fps, signal }), sounding(sound, base, { frames: r.frames, fps: S.fps, signal })]);
      shown = had;
      return (last = { base, clip: { ver, short, frames: r.frames, audio: !!sound, pass, made: { width: size.width, height: size.height, fps: look === 'rough' ? slower(4) : S.fps, settings, took: Math.round(took / 1000), at: Date.now() } } });
    };
    const task = renders.add({ ...turn, id, signal: job.abort.signal, expect: () => passTime(id, pass), then: () => passesAfter(id, how, pass), row: partRow(id, how, pass, job) }, async (on) => {
      const stop = new AbortController(), signal = AbortSignal.any([on.signal, stop.signal]);
      let trouble = null, full = false;
      const wire = await door({ play: look }, (head, data) => {
        if (head.frames) {
          if (r && r.frames !== head.frames) { r.reel.close(); r = null; }
          sound = head.sound ?? null;
          r ??= { frames: head.frames, reel: reel(at('tmp', `${id}.${mark}.raw`), { ...size, frames: head.frames, before: before?.frames === head.frames ? at('tmp', `${id}.${mark}.before.raw`) : undefined }) };
          job.ask();
        } else if (r && head.width === size.width && head.height === size.height) {
          r.reel.put(head.frame, data);
          took = on.active();
          const have = r.reel.came.size, all = goal();
          on.heard(Math.min(1, have / all));
          if (!wanted({ frames: r.frames, fps: S.fps, from, look, step, came: r.reel.came }).length) { full = true; wire.close(); return; }
          if (!showing && have - shown >= Math.max(look === 'rough' ? 10 : S.fps, shown * 0.6)) showing = cut(signal).then(({ clip }) => show(look === 'rough' ? clip : { ...clip, pass: before.pass, made: before.made })).catch(() => {}).finally(() => { showing = null; });
        }
      }, (e) => { trouble = e; stop.abort(); });
      job.ask = () => { if (!r) return; from = onScreen?.id === id ? onScreen.frame ?? from : from; wire.tell({ draw: wanted({ frames: r.frames, fps: S.fps, from, look, step, came: r.reel.came }) }); };
      try {
        if (before && !r) await unroll(`${clipBase({ id, ver: before.ver })}.mp4`, at('tmp', `${id}.${mark}.before.raw`), { signal });
        await run(filled(how, { out: at('tmp', `${id}.${mark}.mp4`), ...size, quality: 'preview', frame: 0, pass, live: wire.port }), { cwd: how.cwd, signal, started: on.started, onText: (s) => { on.heard(); for (const l of s.split(/\r?\n/)) if (l.startsWith('settings ') && settings.length < 40 && !settings.includes(l.slice(9).trim())) settings.push(l.slice(9).trim().slice(0, 200)); } });
        if (!full) throw new Error('Its command ended before all its pictures had come.');
        learnPass(id, pass, took, r.frames);
        await showing;
        return await cut(on.signal);
      } catch (e) { throw trouble ?? e; } finally { job.ask = null; wire.close(); }
    });
    job.info = task.info;
    try {
      const { base, clip } = await task.done;
      const [picks, heard] = await Promise.all([sheet(`${base}.mp4`, clip.frames, `${base}.jpg`), sound ? listen(`${base}.wav`, `${base}.sound.jpg`) : null]);
      if (jobs.get(id) !== job) throw new Error('Cancelled');
      return { clip, took, base, picks, heard };
    } finally { await showing; r?.reel.close(); fs.rm(at('tmp', `${id}.${mark}.before.raw`), { force: true }, () => {}); }
  }

  /** The passes a part still gets after this one. */
  function passesAfter(id, how, pass) {
    const out = [];
    while (pass < lastPass(how)) { pass = how.quick ? lastPass(how) : singly(how) && pass < 3 ? 3 : pass + 1; out.push({ order: pass, expect: passTime(id, pass) }); }
    return out;
  }
  const named = (id) => trail(id)?.at(-1).text ?? id;
  /** What the queue menu says about a part, and what happens when the human stops it there. */
  const partRow = (id, how, pass, job) => ({ key: `part:${id}`, what: named(id), quality: how.file || pass === lastPass(how) ? 'preview' : pass === 1 ? 'rough' : 'better', stop() {
    if (S.clips[id]) S.clips[id].enough = true; // or what is there would go on getting sharper
    job.stopped = true;
    job.abort.abort();
  } });
  // How long a pass takes, from how long passes took here before: how many milliseconds for each pixel it draws.
  const pixels = (pass, frames) => { const { width, height, fps } = sizeOf(pass); return (width * height * frames * fps) / S.fps; };
  const learnPass = (id, pass, ms, frames) => { if (ms > 0 && frames) ((S.speeds ??= {})[id] ??= {})[pass] = ms / pixels(pass, frames); };
  /** By the same pass of this part, or by an earlier one and how the two compare in other parts. Undefined when there is nothing to go by. */
  function passTime(id, pass) {
    const all = S.speeds ?? {}, mine = all[id] ?? {}, frames = S.clips[id]?.frames;
    let per = mine[pass];
    for (let known = pass - 1; !per && known > 0; known--) if (mine[known]) per = mine[known] * middle(Object.entries(all).filter(([x, s]) => x !== id && s[known] && s[pass]).map(([, s]) => s[pass] / s[known])) || undefined;
    return per && frames ? per * pixels(pass, frames) : undefined;
  }

  async function render(id, how, asked, { full = false } = {}) {
    const parts = need(id);
    const node = parts.at(-1);
    if (isDirection(parts)) throw new Problem(`"${id}" is marked as direction, so it is not filmed. If it should be: direction off ${id}`);
    const above = parts.slice(0, -1).find((p) => S.clips[p.id]);
    if (above) throw new Problem(`"${above.id}" already has a clip that covers "${id}". Render "${above.id}" instead, or run: drop ${above.id}`);
    jobs.get(id)?.abort.abort();
    // Hold it to what the spec asks for now, not when the render ends.
    const job = { abort: new AbortController(), asked: asked ?? asks(parts) };
    claim(id);
    jobs.set(id, job);
    delete S.errors[id];
    for (const f of flights.values()) if (f.clip === id) f.end(); // it shows what the part was
    changed();
    const signal = job.abort.signal, last = lastPass(how), turn = { rank: RANK.rough }, born = ++S.n; // full quality frames belong to this render, and stay while it gets sharper
    try {
      const put = (clip) => { S.clips[id] = { ...clip, ...how, ...job.asked, born }; walk(node, (n) => { if (n !== node) delete S.clips[n.id]; }); };
      let made, quick = Infinity;
      if (singly(how) && !full) made = await stream(id, how, 1, job, turn, (clip) => { if (jobs.get(id) !== job) return null; put(clip); return assemble(); });
      else {
        made = await film(id, how, full ? last : Math.min(1, last), job, turn);
        quick = guess(made.took);
        if (rough({ ...how, ...made.clip }) && quick < QUICK) made = await film(id, how, last, job, turn);
      }
      put({ ...made.clip, ...(quick < QUICK * 2 ? { quick: true } : {}) });
      walk(node, (n) => { delete S.notes[n.id]; delete S.errors[n.id]; });
      jobs.delete(id);
      await assemble();
      const { clip, base, picks, heard } = made;
      return `${id}: ${rough(S.clips[id]) ? 'a rough version, ' : ''}${clip.frames} frames, ${seconds(clip.frames)}s, now in the video.${rough(S.clips[id]) ? ' It gets sharper by itself from here; status says how far it is.' : ''}\nLook at it: ${base}.jpg (frames ${picks.join(', ')})\n${heard ? `Its sound: ${loud(heard)}: ${base}.sound.jpg\n` : ''}Clip: ${base}.mp4${!how.command || oneFrame(how) ? '' : '\nThis command cannot make one frame alone, so one full quality frame means rendering the whole part. Give it {frame} if you can.'}`;
    } catch (e) {
      if (jobs.get(id) === job) { jobs.delete(id); if (!signal.aborted) S.errors[id] = e.message; }
      changed();
      if (signal.aborted) return job.stopped ? `${id}: the human stopped this in the app. Leave it until they ask for it.` : `${id}: stopped, a newer render replaced it.`;
      throw new Problem(`${id} failed to render:\n${e.message}`);
    }
  }

  /** Give every part that is not at its best yet its next pass, once nobody is changing it. Runs whenever anything changed. */
  function sharpen() {
    const free = (id) => { const chain = trail(id); return chain && !chain.some((n) => S.notes[n.id]) && !S.errors[id] && !stale(chain); };
    for (const [id, job] of jobs) if (job.sharpening && !free(id)) job.abort.abort();
    // In the order they will get their turn, so none starts only to be held for the next.
    const far = away(), ids = segments().map((s) => s.id).filter((id) => rough(S.clips[id]) && !S.clips[id].enough && !jobs.has(id) && free(id));
    for (const id of ids.sort((a, b) => !!far(a) - !!far(b) || S.clips[a].pass - S.clips[b].pass || far(a) - far(b))) better(id);
  }
  async function better(id) {
    let clip = S.clips[id];
    const single = singly(clip) && clip.pass < 3, pass = clip.quick ? lastPass(clip) : single ? 3 : clip.pass + 1, job = { abort: new AbortController(), sharpening: true };
    jobs.set(id, job);
    try {
      const turn = { rank: RANK.sharpen, order: pass }, made = single ? await stream(id, clip, pass, job, turn, (next) => { if (jobs.get(id) !== job || S.clips[id] !== clip) return null; clip = S.clips[id] = { ...clip, ...next }; return assemble(); }) : await film(id, clip, pass, job, turn);
      if (S.clips[id] === clip) S.clips[id] = { ...clip, ...made.clip };
      jobs.delete(id);
      if (!rough(S.clips[id])) renders.enough(id);
      await assemble();
    } catch (e) {
      if (jobs.get(id) === job) { jobs.delete(id); if (!job.abort.signal.aborted) S.errors[id] = `It could not be made sharper: ${e.message}`; }
      renders.enough(id);
      changed();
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

  /** Change the size of the preview. What is there is scaled at once, so the video never goes away, and each part gets its last pass again behind it. */
  function resize(short) {
    if (short === S.preview) return;
    S.preview = short;
    for (const { id } of segments()) {
      const clip = S.clips[id];
      if (clip.file) { if (!jobs.has(id)) render(id, keep(id), { said: clip.said, under: clip.under }).catch(report); continue; }
      if (jobs.get(id)?.sharpening) jobs.get(id).abort.abort();
      clip.pass = Math.min(clip.pass ?? 4, lastPass(clip) - 1);
      delete clip.enough;
    }
    if (segments().length) assemble().catch(report);
  }

  function settings({ preview, full, jobs: many, limit, paused, only, off, grid }) {
    const whole = (n, min, max, what) => { if (!(Number.isInteger(n) && n >= min && n <= max)) throw new Problem(`${what} goes from ${min} to ${max}.`); return n; };
    if (preview !== undefined) whole(preview, 144, 2160, 'Preview quality');
    if (full !== undefined) S.full = whole(full, 144, 4320, 'Full quality');
    if (many !== undefined) { S.jobs = whole(many, 1, 16, 'Renders at once'); }
    if (limit !== undefined) S.limit = whole(limit, 10, 100, 'The share of the graphics card');
    if (paused !== undefined) S.paused = paused ? (S.paused ?? Date.now()) : null;
    if (only !== undefined) S.only = !!only;
    if (off !== undefined) { if (!Array.isArray(off) || off.length > 100 || off.some((n) => !/^[a-z]\w*$/i.test(n))) throw new Problem('What is switched off is a list of names.'); S.off = [...new Set(off)]; }
    if (grid !== undefined) { // how the last grid was made, for the next one
      const whole = (n, most) => Number.isInteger(n) && n >= 1 && n <= most, { across, down, gap, at: seat = null, full: best, area: only } = grid ?? {};
      if (!whole(across, 10) || !whole(down, 8) || !whole(gap, 999) || (seat && !(Array.isArray(seat) && seat.length === 2 && seat.every((n) => Number.isInteger(n) && n >= 0 && n < 10)))) throw new Problem('A grid is 1 to 10 across, 1 to 8 down, with a gap of 1 to 999.');
      S.grid = { across, down, gap, at: seat, full: !!best, area: !!only };
    }
    renders.plan();
    if (preview !== undefined) resize(preview);
    changed();
  }

  /** How long a full quality frame of a part takes, learned from every one that was made. */
  const learn = (id, ms, frames, { width, height }, begin = 0) => { if (ms > 0 && frames) (S.pace ??= {})[id] = { ms: Math.round(ms / frames), area: width * height, begin: Math.round(begin) }; };
  const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1];
  /** How many milliseconds a full quality frame of a part takes at some size, once one of it or of another part was made. Reading the scene takes as long at any size. */
  const frameTime = (id, { width, height }) => { const p = Object.keys(S.pace ?? {}).length ? paces().get(id) : null; return p ? p.ms * (0.1 + (0.9 * width * height) / p.area) : undefined; };
  /** The same for any part: { ms, area }, and `guess` while none was made of it. Then it goes by its preview, and by how the two compare in other parts. */
  function paces() {
    const known = S.pace ?? {}, per = ({ ms, area }) => ms / area, out = new Map(), draft = (c) => (c?.made?.took && c.made.width && c.pass === lastPass(c) && c.frames ? (c.made.took * 1000) / c.frames / (c.made.width * c.made.height) : null);
    const ratio = middle(Object.keys(known).filter((id) => draft(S.clips[id])).map((id) => per(known[id]) / draft(S.clips[id]))) ?? 4, usual = middle([...Object.keys(known).map((id) => per(known[id])), ...(Object.keys(known).length ? [] : Object.values(S.clips).map(draft).filter(Boolean).map((d) => d * ratio))]);
    for (const [id, clip] of Object.entries(S.clips)) if (clip.command) { const d = draft(clip), a = known[id] ?? (d || usual ? { ms: (d ? d * ratio : usual) * 1e6, area: 1e6, guess: true } : null); if (a) out.set(id, a); }
    return out;
  }
  // How long single pictures of a part really took. They differ much: one frame is there already, and only has to be handed over, the next has to be drawn.
  const sortOf = (off, boxed) => `${offText(off)}${boxed ? ' area' : ''}`;
  const tookOne = (id, local, { width, height }, sort, ms) => { S.took ??= {}; S.took[id] = [...(S.took[id] ?? []).filter((t) => t.local !== local || t.sort !== sort), { local, sort, area: width * height, ms: Math.round(ms) }].slice(-80); };
  /** So one more takes as long as the nearest of its sort did. Before there is one, it is what its part takes, or the longest that any picture of it took, or else what is usual in other parts. */
  function pictureTime(id, local, size, sort) {
    const here = (t) => ({ ...t, ms: t.ms * (0.1 + (0.9 * size.width * size.height) / t.area) }), all = (S.took?.[id] ?? []).map(here), near = all.filter((t) => t.sort === sort).sort((a, b) => Math.abs(a.local - local) - Math.abs(b.local - local))[0];
    const usual = frameTime(id, size), known = [...all.map((t) => t.ms), ...(usual ? [(S.pace[id]?.begin ?? 0) + usual] : [])];
    return near?.ms ?? (known.length ? Math.max(...known) : middle(Object.values(S.took ?? {}).flat().map((t) => here(t).ms)));
  }
  const fullOf = ({ width, height }) => `full ${width}x${height}`;
  /** Make one full quality frame from the middle of a part, only to see how long it takes. */
  async function time(id) {
    const clip = S.clips[id], size = dims(S.full ?? Math.min(...S.size)), abort = new AbortController();
    if (!clip || !oneFrame(clip)) return `${id}: its command cannot make one frame alone, so its time is known once it was rendered in full.`;
    await renders.add({ rank: RANK.frame, order: 1e3, alone: true, signal: abort.signal, row: { what: `Timing one frame of ${named(id)}`, quality: fullOf(size), stop: () => abort.abort() } }, async (on) => { // alone on the graphics card, or it looks slower than it is
      let began = null;
      const made = await produce(clip, id, { size, quality: 'final', tag: `time-${++S.n}`, frame: clip.frames >> 1, on: { ...on, heard: (p) => { on.heard(p); if (p !== undefined) began ??= on.active(); } } });
      learn(id, on.active() - (began ?? 0), 1, size, began ?? 0);
      await fsp.rm(made, { force: true });
    }).done.catch((e) => { throw new Problem(e.message); });
    changed();
    return `${id}: ${(S.pace[id].ms / 1000).toFixed(1)} s a frame at ${size.width}x${size.height}`;
  }

  let finalInfo = null;
  /** The finished video or frame, with how its work goes. */
  const finalNow = () => S.final && (S.final.state === 'rendering' ? { ...S.final, ...finalInfo?.(), progress: S.final.progress } : S.final);
  const tellFinal = () => push('final', finalNow());

  // One exact frame at full quality. It is kept as long as its part is what it was, so that it is there at once the next time.
  const drawing = new Map(); // key -> { ask, stop }
  const tellShot = (shot) => push('shot', shot);
  for (const f of fs.readdirSync(at('tmp'))) if (f.startsWith('look-')) fs.rm(at('tmp', f), { force: true }, () => {});
  function tidyShots() {
    const old = Object.values(S.shots).filter((x) => x.state === 'done').sort((x, y) => y.at - x.at).slice(120);
    for (const shot of Object.values(S.shots)) {
      if (S.clips[shot.clip] && (S.clips[shot.clip].born ?? 0) === shot.born && !old.includes(shot)) continue;
      drawing.get(shot.key)?.stop();
      delete S.shots[shot.key];
      tellShot({ key: shot.key, state: 'gone' });
      fs.rm(shot.path, { force: true }, () => {});
    }
  }
  /** What a picture is, before it is drawn: of which clip, how large, by which key it is kept. */
  function pictureOf({ clip: id, local, height = S.full ?? Math.min(...S.size), box }) {
    if (!(height >= 144 && height <= 4320)) throw new Problem('Give a height between 144 and 4320, like 1080.');
    const seg = S.timeline.segs.find((s) => s.id === id), clip = S.clips[id];
    if (!seg || !clip || !(Number.isInteger(local) && local >= 0 && local < seg.frames)) throw new Problem('That frame is not in the video any more.');
    if (box !== undefined && !area(box)) throw new Problem('That is not an area of the picture.');
    const boxed = box && oneArea(clip) ? box.map((n) => Math.round(n * 1e4) / 1e4) : null;
    const off = offIn(clip), born = clip.born ?? 0, key = `${id}.${born}.${local}.${boxed ? `box-${boxed.join('-')}` : height}${off.length ? `.no-${off.map((h) => h.name).join('-')}` : ''}`; // a picture belongs to what was switched off in it
    // Without a command there is only the file, and nothing better to be had than its own frame.
    const plain = !clip.command, size = boxed ? areaSize(boxed) : plain && clip.made?.width ? { ...dims(height), width: clip.made.width, height: clip.made.height } : dims(height);
    return { id, local, seg, clip, boxed, off, born, key, plain, alone: oneFrame(clip), size, there: S.shots[key]?.state === 'done' && fs.existsSync(S.shots[key].path) };
  }
  /**
   * Gives how it stands at once; the page hears of the rest. Quick when the command can make a frame alone; otherwise its whole part is rendered and the frame taken out.
   * With `box` [x, y, width, height] only that area is drawn, large, by a command that can. From any other the whole frame comes, and the page cuts it out.
   * `grid` is the grid it is for, which waits while the human looks at a single picture.
   */
  function shoot(what, grid) {
    const { id, local, seg, clip, boxed, off, born, key, plain, alone, size, there } = pictureOf(what), had = S.shots[key];
    if (had?.state === 'rendering') { if (!grid) drawing.get(key)?.ask?.(); return had; }
    if (there) return had;
    const abort = new AbortController(), signal = abort.signal, looks = [];
    const shot = (S.shots[key] = { key, clip: id, local, born, state: 'rendering', progress: 0, title: boxed ? 'The area you boxed' : `Frame ${seg.start + local}`, size, path: at('shots', `${key}.png`), at: Date.now(), ...(boxed ? { box: boxed } : {}), ...(off.length ? { off: off.map((h) => h.label) } : {}), ...(plain ? { plain } : alone ? {} : { whole: seg.frames }) });
    // Once stopped it is gone at once, so that asking for it again starts it again.
    const mine = { grid, stop() { if (S.shots[key] === shot) { delete S.shots[key]; tellShot({ key, state: 'gone' }); } abort.abort(); } };
    drawing.set(key, mine);
    let last = 0;
    /** The picture so far, copied, because the command may write over it or clear it away. */
    const onLook = (from) => {
      const look = `${++S.n}${path.extname(from).toLowerCase()}`;
      try { fs.copyFileSync(from, at('tmp', `look-${look}`)); } catch { return; }
      looks.push(look);
      shot.look = look;
      tellShot(shot);
    };
    (async () => {
      let made;
      try {
        const cut = () => picture(clip.file, local, shot.path, { ...size, signal });
        if (plain) await (grid ? (grid.turn = grid.turn.then(cut, cut)) : cut()); // nothing heavy, so it need not wait for its turn, but those of a grid come one after another
        else {
          const row = { key: `shot:${key}`, what: shot.title, quality: fullOf(size), stop: mine.stop }, sort = sortOf(off, boxed);
          const task = renders.add({ rank: RANK.frame, human: true, cell: !!grid, order: grid ? grid.keys.length : 0, signal, expect: () => { if (alone) return pictureTime(id, local, size, sort); const ms = frameTime(id, size); return ms && (S.pace[id]?.begin ?? 0) + ms * seg.frames; }, row: grid?.row ?? row }, async (on) => {
            let began = null;
            shot.progress = 0;
            const heard = (p) => { on.heard(p); if (p !== undefined) { shot.progress = p * 0.95; began ??= on.active(); } if (Date.now() - last > 200) { last = Date.now(); tellShot(shot); } };
            made = await produce(clip, id, { size, quality: 'final', tag: `frame-${++S.n}`, frame: alone ? local : 'all', box: boxed ? [boxed[0], boxed[1], boxed[0] + boxed[2], boxed[1] + boxed[3]].map((n) => Math.min(1, Math.round(n * 1e4) / 1e4)).join() : undefined, off: offText(off), onLook: alone ? onLook : undefined, on: { ...on, heard } });
            if (alone) tookOne(id, local, size, sort, on.active());
            if (!boxed && !off.length && !mine.grid) learn(id, on.active() - (alone ? began ?? 0 : 0), alone ? 1 : seg.frames, size, alone ? began ?? 0 : 0);
            await picture(made, alone ? 0 : local, shot.path, { ...size, signal: on.signal });
          });
          mine.ask = () => { mine.grid = null; task.ask(row); };
          await task.done;
        }
        Object.assign(shot, { state: 'done', progress: 1, at: Date.now() });
        tellShot(shot);
      } catch (e) {
        if (!signal.aborted) delete S.shots[key];
        if (!signal.aborted) tellShot({ ...shot, state: 'failed', error: gist(e.message) });
      } finally {
        if (drawing.get(key) === mine) drawing.delete(key);
        if (made) fs.rm(made, { force: true }, () => {});
        setTimeout(() => { for (const l of looks) fs.rm(at('tmp', `look-${l}`), { force: true }, () => {}); }, 5000).unref(); // a page may still be loading one
        changed();
      }
    })();
    changed();
    return shot;
  }

  // A grid of neighbouring frames: each is a picture like any other, drawn one after another in the order the page gives them.
  const grids = new Map(); // key -> { keys, row, turn, stop }, while something of it is drawn
  /**
   * `frames` are [{ clip, local }]. Gives { key, shots }, with nothing for a frame whose part can only be drawn as a whole: there the page keeps the preview.
   * With `key`, the one it gave before, it goes on with that grid.
   * With `ask` it only says what that would take: { ms, there, stay, off }, without `ms` while nobody knows. With `stop`, the key of one, that one is dropped.
   */
  function gridOf({ frames, box, ask, stop, key: again }) {
    if (stop) { grids.get(stop)?.stop(); return {}; }
    if (!Array.isArray(frames) || !frames.length || frames.length > 100) throw new Problem('A grid has 1 to 100 frames.');
    const all = frames.map((f) => pictureOf({ clip: f?.clip, local: f?.local, box })), can = (p) => p.plain || p.alone;
    if (ask) {
      const left = all.filter((p) => can(p) && !p.there && !p.plain).map((p) => pictureTime(p.id, p.local, p.size, sortOf(p.off, p.boxed)));
      return { ms: left.includes(undefined) ? undefined : Math.round(left.reduce((n, ms) => n + ms, 0)), there: all.filter((p) => p.there).length, stay: all.filter((p) => !can(p)).length, off: [...new Set(all.filter(can).flatMap((p) => p.off.map((h) => h.label)))] };
    }
    const known = grids.get(again), key = known ? again : `grid:${++S.n}`, grid = known ?? { keys: [], turn: Promise.resolve(), stop() { for (const k of this.keys) { const d = drawing.get(k); if (d?.grid === this) d.stop(); } } };
    grid.keys = [];
    grid.row ??= { key, what: `Grid of ${all.length} frames`, quality: fullOf(all.find(can)?.size ?? all[0].size), stop: () => grid.stop() };
    for (const old of grids.keys()) if (!grids.get(old).keys.some((k) => drawing.get(k)?.grid)) grids.delete(old);
    grids.set(key, grid);
    return { key, shots: all.map((p, i) => { if (!can(p)) return null; const shot = shoot({ ...frames[i], box }, grid); grid.keys.push(shot.key); return { ...shot }; }) };
  }

  const flights = new Map(); // one for each page that has one open
  const STILL = 96; // samples a pixel for the frame on screen: more is hard to tell apart
  /**
   * One moment of a part, live: its command draws what the camera sees while the human steers it, or one boxed area of it
   * large, or with `still` just the frame on screen, better and better. The computer is its own only until the picture is
   * as good as it gets. After that the command waits, with its scene read, for the next moment, until the page lets go.
   */
  async function fly(res, { page = '', clip: id, local, box, still: calm = false }) {
    const seg = S.timeline.segs.find((s) => s.id === id), clip = S.clips[id];
    if (!seg || !clip || !(Number.isInteger(local) && local >= 0 && local < seg.frames)) throw new Problem('That frame is not in the video any more.');
    if (!flies(clip)) throw new Problem('This part cannot be drawn live.');
    const crop = box === undefined ? [0, 0, 1, 1] : area(box);
    if (!crop) throw new Problem('That is not an area of the picture.');
    const size = box ? areaSize(crop) : dims(S.preview);
    flights.get(page)?.end();
    const abort = new AbortController(), out = lane(res);
    let heard = () => {}, trouble = null, shown = false, child = null, rest = null, begin = null;
    const wire = await door({ crop, ...(calm ? { samples: STILL } : {}) }, (head, data) => { shown = true; heard(); out.show(head, data); if (head.samples >= head.of) rest?.(); }, (e) => { trouble = e; abort.abort(); });
    const values = { out: at('tmp', `${id}.live.png`), ...size, fps: S.fps, quality: 'preview', frame: local, pass: 4, off: offText(box ? offIn(clip) : []), live: wire.port };
    const ended = new Promise((resolve, reject) => { begin = () => { begin = null; run(filled(clip, values), { cwd: clip.cwd, signal: abort.signal, started: (c) => { child = c; c.setMaxListeners(0); }, onText: () => heard() }).then(resolve, reject); }; abort.signal.addEventListener('abort', () => { if (begin) reject(new Error('Cancelled')); }); });
    ended.catch(() => {});
    let task = null;
    /** Its turn at the computer, until it rests or ends. */
    const work = () => {
      if (rest) { if (!calm) task?.ask(); return; }
      let over;
      const calmed = new Promise((resolve) => { over = resolve; });
      rest = () => { rest = null; over(); };
      // The frame on screen getting better by itself is nobody's click, so it does not go before one.
      task = renders.add({ rank: RANK.frame, human: !calm, signal: abort.signal, row: { key: `live:${page}`, what: calm ? `Frame ${seg.start + local}` : box ? 'The area you boxed' : 'Fly through', quality: calm ? 'better' : 'live', stop: () => abort.abort() } }, async (on) => { heard = on.heard; begin?.(); if (child) on.started(child); await Promise.race([calmed, ended]); });
      task.done.catch(() => { rest = null; });
    };
    const mine = { clip: id, frames: seg.frames, tell(more) { wire.tell(more); work(); }, end: () => abort.abort() };
    flights.set(page, mine);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    res.flushHeaders();
    res.on('close', mine.end);
    try {
      work();
      await ended;
      if (!shown) trouble = new Error('Its command ended without showing anything.');
    } catch (e) { if (!abort.signal.aborted) trouble = e; }
    wire.close();
    if (flights.get(page) === mine) flights.delete(page);
    out.end(trouble && { error: `The scene could not be shown. ${gist(trouble.message)}` });
  }

  /**
   * A finished video, made by running every kept command again. `from` and `to` are frames of the video, for a
   * stretch of it; otherwise it is all of `id`. `under` is a file size in MB to stay below, in place of `quality`.
   */
  function final({ human = false, height, id = 'video', fps = S.fps, format = 'mp4', quality = 'best', under, sound = true, from, to }) {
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
    const abort = new AbortController();
    const signal = abort.signal;
    setMaxListeners(0, signal); // every part listens for it
    const size = { ...dims(height), fps };
    const job = (S.final = { state: 'rendering', progress: 0, height, title: span ? `${clock(from)} to ${clock(to)}` : node.text, file, size, format, from, version: S.timeline.version });
    changed();
    const dir = at('tmp', `final-${++S.n}`), out = path.join(outDir, file);
    // An ordinary MP4 is encoded once, part by part. Anything else is made from a joined copy that is close to lossless.
    const again = format !== 'mp4' || under !== undefined, level = QUALITIES.indexOf(quality);
    const done = segs.map(() => 0), work = segs.reduce((n, s) => n + s.frames, 0);
    let told = 0, encoded = 0;
    const tell = () => {
      const made = segs.reduce((n, s, i) => n + done[i] * s.frames, 0) / work;
      job.progress = again ? made * 0.75 + encoded * 0.25 : made;
      if (Date.now() - told > 200) { told = Date.now(); tellFinal(); }
    };
    // Its parts take turns with what is more urgent, so time counts only while one of them runs.
    const tasks = [];
    let spent = 0, seen = Date.now();
    const share = S.limit < 100 ? 100 / S.limit : 1, atOnce = S.limit < 100 ? 1 : Math.min(S.jobs, segs.length), perFrame = (seg) => (S.clips[seg.id].command ? frameTime(seg.id, size) ?? NaN : 0) * ((seg.frames * fps) / S.fps) * share;
    const expected = segs.reduce((n, s) => n + perFrame(s), 0); // not a number when nothing says so
    finalInfo = () => {
      const all = tasks.map((t) => t.info()), going = all.filter((i) => i.work === 'rendering'), now = Date.now(), p = job.progress;
      if (going.length) spent += now - seen;
      seen = now;
      const left = p >= 0.01 && spent > 10e3 ? (spent * (1 - p)) / p : expected - spent;
      return { work: going.length ? 'rendering' : all.some((i) => i.work === 'paused') ? 'paused' : 'waiting', ...(left > 1000 ? { left: Math.round(left / 1000) } : {}), ...(going.length && going.every((i) => i.quiet) ? { quiet: Math.min(...going.map((i) => i.quiet)) } : {}) };
    };
    return (async () => {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.mkdirSync(outDir, { recursive: true });
        const parts = await Promise.all(segs.map((seg, i) => { const task = renders.add({ rank: RANK.final, order: i, human, signal, expect: () => perFrame(seg) * atOnce, row: { key: 'final', what: id === 'video' && !span ? 'The whole video' : job.title, quality: fullOf(size), stop: () => abort.abort() } }, async (on) => {
          const clip = S.clips[seg.id];
          const made = await produce(clip, seg.id, { size, quality: 'final', tag: `final-${S.n}-${i}`, on: { ...on, heard: (p) => { on.heard(p); if (p !== undefined) { done[i] = p * 0.95; tell(); } } } });
          if (made !== clip.file) learn(seg.id, on.active() * (S.limit < 100 ? S.limit / 100 : 1 / atOnce), Math.round((seg.frames * fps) / S.fps), size);
          const base = path.join(dir, String(i));
          const info = await ingest(made, base, { ...size, crf: again ? 6 : FORMATS.mp4.crf[level], cut: seg.cut, signal });
          if (made !== clip.file) await fsp.rm(made, { force: true });
          done[i] = 1;
          tell();
          return { base, small: info.source.height < size.height * 0.9, id: seg.id, ...info };
        }); tasks.push(task); return task.done.catch((e) => { if (!signal.aborted) { job.error = `${seg.id}: ${e.message}`; abort.abort(); } throw e; }); }));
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

  // Work that other programs do for this video, in scripts of their own. They tell of it, and the queue menu shows it beside ours.
  const outside = new Map(), FORGOTTEN = 120e3; // a script that says nothing for this long has ended
  /** The part a script outside is drawing, as long as it keeps telling. */
  const drawsOutside = (o) => (['drawing', 'paused'].includes(o?.state) && Date.now() - o.at < 90e3 ? o.part : undefined);
  function tellOutside({ key, title, quality, state, why, done, of, left, starts, part }) {
    if (!key) throw new Problem('outside <key> --title "what it is" [--state drawing|waiting|paused|done]');
    const number = (n, what) => { if (n === undefined) return undefined; if (!(Number(n) >= 0)) throw new Problem(`--${what} is a number.`); return Number(n); };
    if (state !== undefined && !['drawing', 'waiting', 'paused', 'done'].includes(state)) throw new Problem('--state is drawing, waiting, paused or done.');
    if (part) need(part);
    const before = drawsOutside(outside.get(key));
    if (state === 'done') outside.delete(key);
    else {
      const had = outside.get(key), now = Date.now(), so = number(done, 'done');
      if (!had && !title) throw new Problem('Say what it is with --title.');
      const next = { title: title ?? had.title, quality: quality ?? had?.quality, state: state ?? 'drawing', why, done: so, of: number(of, 'of') ?? had?.of, left: number(left, 'left'), starts: number(starts, 'starts'), part: part || undefined, at: now };
      // Its own pace since it began to tell, when it does not say what is left.
      next.first = had?.first && so >= had.first.done && had.of === next.of ? had.first : so === undefined ? undefined : { done: so, at: now };
      if (next.left === undefined && next.of && now - (next.first?.at ?? now) > 10e3 && so > next.first.done) next.left = ((now - next.first.at) * (next.of - so)) / (so - next.first.done) / 1000;
      outside.set(key, next);
    }
    push('work', { queue: queueRows() });
    if (before !== drawsOutside(outside.get(key))) changed(); // prompts about that part show it
    return renders.wanted() ? 'hold' : 'go';
  }
  /** What the queue menu shows, in the order it runs. */
  function queueRows() {
    const now = Date.now(), ours = renders.list(), info = ours.some((r) => r.key === 'final') && finalNow(), late = (s, o) => (s === undefined ? undefined : Math.max(0, Math.round(s - (now - o.at) / 1000)));
    for (const [key, o] of outside) if (now - o.at > FORGOTTEN) outside.delete(key);
    if (info) { // its parts are tasks of their own; people see one video
      Object.assign(ours.find((r) => r.key === 'final'), { progress: info.progress, left: info.left, quiet: info.quiet });
      for (const r of ours) if (r.after?.key === 'final') r.after.progress = info.progress;
    }
    for (const r of ours) { // the frames of a grid are tasks of their own too
      const grid = grids.get(r.key), waits = grid?.keys.filter((k) => S.shots[k]?.state === 'rendering');
      if (!grid) continue;
      const of = grid.keys.length, done = grid.keys.filter((k) => S.shots[k]?.state === 'done').length, rest = waits.map((k) => { const s = S.shots[k]; return pictureTime(s.clip, s.local, s.size, sortOf(offIn(S.clips[s.clip]), s.box)); });
      Object.assign(r, { done, of, left: rest.includes(undefined) || rest.length === 0 ? undefined : Math.round((rest.reduce((n, ms) => n + ms, 0) - (rest[0] ?? 0)) / 1000 + (r.left ?? rest[0] / 1000)), progress: (done + r.progress) / of });
    }
    const yours = ours.find((r) => r.after?.yours)?.after ?? ours.filter((r) => r.work === 'rendering' && r.yours).map((r) => ({ key: r.key, what: r.what, progress: r.progress, yours: true }))[0]; // the picture the human waits for
    const theirs = [...outside].map(([key, o]) => ({ key: `outside:${key}`, outside: true, what: o.title, quality: o.quality, work: { waiting: 'waiting', paused: 'paused' }[o.state] ?? 'rendering', ...(o.state === 'paused' && yours ? { after: yours } : {}), progress: o.of ? Math.min(1, (o.done ?? 0) / o.of) : 0, ...(o.of ? { done: o.done ?? 0, of: o.of } : {}), why: o.why, left: late(o.left, o) || undefined, starts: late(o.starts, o) || undefined }));
    const on = (r) => r.work === 'rendering';
    return [...ours.filter(on), ...theirs.filter(on), ...ours.filter((r) => !on(r)), ...theirs.filter((r) => !on(r))];
  }

  /** Show the last render in the computer's own file window. */
  function reveal() {
    const file = S.final?.path;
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
    for (const p of S.prompts) if (p.state === 'draft' && (!ids || ids.includes(p.id))) Object.assign(p, { state: 'sent', sentAt: Date.now() });
    if (withSpec && unread().length) { S.specSent = true; S.specSentAt = Date.now(); }
    changed();
    setTimeout(deliver, 60);
  }

  /** What the human changed in the spec, once the agent has it: an entry for each part it touched, which goes through the same stages as a prompt. */
  function takeEdits(before, after) {
    const nodes = [], was = before.split('\n'), by = new Map();
    walk(S.tree, (n) => nodes.push(n));
    nodes.sort((a, b) => a.line - b.line);
    const add = (line, sign, text) => { if (!text.trim()) return; const { id } = nodes.findLast((n) => n.line <= line + 1) ?? S.tree; by.set(id, [...(by.get(id) ?? []), { sign, text }]); };
    for (const h of hunks(before, after)) {
      const gone = was.slice(h.at, h.end), pairs = gone.length === h.lines.length;
      gone.forEach((text, i) => add(h.lines.length ? h.to + (pairs ? i : 0) : h.to - 1, '-', text));
      h.lines.forEach((text, i) => add(h.to + i, '+', text));
    }
    const now = Date.now(), made = [...by].map(([node, edit]) => {
      const came = edit.filter((c) => c.sign === '+'), text = (came.length ? came : edit).map((c) => c.text.trim()).join(' ');
      return { id: `e${(S.lastEdit = (S.lastEdit ?? 0) + 1)}`, node, where: need(node).map((n) => n.text), text: came.length ? text : `Removed: ${text}`, edit, state: 'seen', at: now, sentAt: S.specSentAt, seenAt: now };
    });
    S.prompts.push(...made);
    return made;
  }

  /** Is the part of a prompt that is at work being rendered now? For the whole video that says nothing, as some part nearly always is. */
  function filming(p) {
    if (!p.onAt || p.node === S.tree.id) return false;
    const near = (id) => trail(id)?.some((n) => n.id === p.node) || trail(p.node)?.some((n) => n.id === id);
    return [...jobs].some(([id, job]) => !job.sharpening && near(id)) || [...outside.values()].map(drawsOutside).some((part) => part && near(part));
  }
  /** What the agent asked about a prompt and the human has not answered. */
  const openAsk = (p) => { const q = p.asks?.at(-1); return q && q.answer === undefined ? q : undefined; };
  /** An answer puts its prompt back among those to hand over, so one that is sent and has questions brings an answer. */
  const bringsAnswer = (p) => p.state === 'sent' && !!p.asks?.length;
  /** Where it stands, as the human sees it: draft, sent, read, ask, work, render, done. One that was only handed over counts as sent, until the agent says that it read it. */
  const stageOf = (p) => (p.state !== 'seen' ? p.state : openAsk(p) ? 'ask' : p.renderAt || filming(p) ? 'render' : p.onAt ? 'work' : p.readAt ? 'read' : 'sent');

  const reach = (chain) => { const at = scopeOf(chain).at(-1); return at.id === 'video' ? 'the whole video' : `everything in "${at.id}"`; };
  const pct = (n) => `${Math.round(n * 100)}%`;
  const heardAt = (from, to = from + 1) => beds(S.timeline).filter((b) => b.start < to && b.end > from).map((b) => `  what was playing: ${b.file} at ${((Math.max(from, b.start) - b.start) / S.fps).toFixed(2)}s (on ${b.id})`);
  function describe(p) {
    const lines = [`[${p.id}] ${p.where.join(' > ')}  (id: ${p.node})${{ read: '  read', ask: '  waiting for an answer', work: '  being worked on', render: '  rendering' }[stageOf(p)] ?? ''}`];
    const talk = (p.asks ?? []).flatMap((q) => [`  you asked: "${q.q}"${q.choices ? ` (${q.choices.join(' | ')})` : ''}`, q.answer === undefined ? '  not answered' : `  they answered: "${q.answer}"`]);
    if (p.edit) return [...lines, '  the human changed the spec here:', ...p.edit.map((c) => `  ${c.sign} ${c.text}`), ...talk].join('\n');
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
    return [...lines, `  "${p.text}"`, ...talk].join('\n');
  }

  /** Hand everything sent so far to the waiting agent. */
  function deliver() {
    if (!waiter) return;
    const sent = S.prompts.filter((p) => p.state === 'sent');
    if (!sent.length && !S.specSent) return;
    const text = [], answers = sent.filter(bringsAnswer), fresh = sent.filter((p) => !bringsAnswer(p));
    if (fresh.length) text.push(`${fresh.length} prompt${fresh.length > 1 ? 's' : ''} from the human:\n`, fresh.map(describe).join('\n\n'));
    if (answers.length) text.push(`${fresh.length ? '\n' : ''}${answers.length} answer${answers.length > 1 ? 's' : ''} from the human to what you asked:\n`, answers.map(describe).join('\n\n'));
    if (S.specSent) text.push(`${sent.length ? '\n' : ''}The human edited the spec and wants it built:\n\n${showDiff(unread())}\n\nTo say how far you are with it: ${takeEdits(S.read, S.text).map((e) => `${e.id} (in ${e.node})`).join(', ')}`);
    text.push('\nStart another wait now, then do these. The human sees where each one stands, so say it: read <id>... as soon as you have read them, on <id> when you or a subagent begins on it, rendering <id> while something outside of this app draws it, done <id> "what changed" when it is finished. If something is really unclear and a wrong guess would cost much: ask <id> "question".');
    const { reply } = waiter;
    waiter = null;
    for (const p of sent) Object.assign(p, { state: 'seen', seenAt: Date.now() });
    if (S.specSent) caughtUp(S.text);
    text.splice(-1, 0, ...toSort()); // now that what it was sent counts
    save(); // on disk first: if anything stops now, status still lists them as open
    reply(text.join('\n'));
    changed();
  }

  // ---------------------------------------------------------------- what the UI sees

  function agentState() {
    const recent = Date.now() - lastSeen < 5 * 60e3;
    const busy = [...jobs.values()].some((j) => !j.sharpening) || Object.keys(S.notes).length || S.prompts.some((p) => p.state === 'seen' && !openAsk(p));
    if (waiter) return busy ? 'working' : 'ready';
    return recent ? 'working' : 'away';
  }

  /** The line of an error that says what went wrong. Many tools print more after it. */
  const gist = (text) => { const lines = text.trim().split('\n'); return (lines.findLast((l) => /^\s*[\w.]*(Error|Exception)\b.*:/.test(l)) ?? lines.at(-1)).trim(); };
  function view() {
    const { timeline } = S, pace = paces();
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
      if (job) { const { work: job_, ...rest } = job.info?.() ?? { work: 'waiting', progress: 0 }; if (!job.sharpening || job_ !== 'waiting') Object.assign(part, { job: job_, ...rest }); }
      if (rough(clip) && !part.direction) part.pass = PASSES[clip.pass];
      if (pace.has(n.id)) part.pace = pace.get(n.id);
      if (clip && !part.direction) part.made = { ...clip.made, ...(clip.file ? { file: path.basename(clip.file), draws: !!clip.command, rough: !!clip.rough || clip.made?.height < S.size[1] * 0.9 } : { enough: clip.enough, pass: clip.pass, of: lastPass(clip), next: singly(clip) && clip.pass < 3 ? 3 : (clip.pass ?? 0) + 1 }), flies: flies(clip), hides: clip.hides, sharpening: jobs.get(n.id)?.sharpening ? jobs.get(n.id).info?.() : undefined };
      if (S.errors[n.id]) part.error = gist(S.errors[n.id]);
      if (S.notes[n.id]) part.note = S.notes[n.id];
      parts.push(part);
    });
    return {
      title: S.tree.text, spec: path.basename(spec), fps: S.fps, size: S.size, preview: S.preview, full: S.full ?? Math.min(...S.size), jobs: S.jobs, limit: S.limit, paused: !!S.paused, only: !!S.only, off: S.off ?? [], grid: S.grid ?? null, trouble: renders.trouble(), timeline, parts,
      prompts: S.prompts.map((p) => ({ ...p, stage: stageOf(p), still: p.frame || p.range ? `/still/${p.id}.png` : null })),
      specSent: S.specSent, agent: agentState(), final: finalNow(), shots: [...drawing.keys()].map((k) => S.shots[k]).filter(Boolean), queue: queueRows(), formats: able,
    };
  }

  // ---------------------------------------------------------------- agent commands

  /** A prompt the agent may say something about. */
  function openPrompt(id) {
    const p = S.prompts.find((x) => x.id === id);
    if (!p) throw new Problem(`No prompt called ${id}.`);
    if (p.state === 'draft' || p.state === 'done') throw new Problem(`${id} ${p.state === 'done' ? 'is closed' : 'has not been sent yet'}.`);
    return p;
  }
  /** What the agent says about these, which the human sees at the prompt: read, on or rendering. */
  function tell(ids, what) {
    if (!ids.length) throw new Problem(`${what} <prompt>...`);
    const all = ids.map(openPrompt), now = Date.now(), news = all.filter(bringsAnswer);
    for (const p of all) {
      if (p.state === 'sent') Object.assign(p, { state: 'seen', seenAt: now }); // taken without wait, which then leaves it out
      if (!p.onAt) p.readAt ??= now; // whoever begins on it has read it
      if (what === 'read') continue;
      p.onAt ??= now;
      if (what === 'rendering') p.renderAt ??= now; else delete p.renderAt; // it was drawn, and there is more to do
    }
    changed();
    return news.length ? `ok\n\nThe human has answered you meanwhile:\n\n${news.map(describe).join('\n\n')}` : 'ok'; // wait leaves it out now
  }
  /** An answer nobody has seen yet may change what comes next, so that comes first. */
  function readFirst(p, what) {
    if (!bringsAnswer(p)) return;
    Object.assign(p, { state: 'seen', seenAt: Date.now() });
    changed();
    throw new Problem(`Not ${what}, as the human has answered you meanwhile:\n\n${describe(p)}\n\nIf it is still right after reading that, say it again.`);
  }
  /** Ask the human about a prompt. It waits for them there, and nothing else waits for it. */
  function ask([id, ...words], { choices }) {
    const text = words.join(' ').trim(), pick = choices === undefined ? undefined : [...new Set(String(choices).split('|').map((c) => c.trim()).filter(Boolean))];
    if (!id || !text) throw new Problem('ask <prompt> "question" [--choices "A|B|C"]');
    if (pick && pick.length < 2) throw new Problem('Give at least two choices, such as --choices "A|B", or none.');
    const p = openPrompt(id), now = Date.now(), before = openAsk(p);
    readFirst(p, 'asked');
    if (p.state === 'sent') Object.assign(p, { state: 'seen', seenAt: now });
    p.readAt ??= now;
    p.asks = [...(p.asks ?? []).filter((q) => q !== before), { q: text, ...(pick ? { choices: pick } : {}), at: now }];
    changed();
    return `Asked${before ? ', in place of your question that was still open' : ''}. The answer comes through wait. Go on with everything else.`;
  }
  /** The human answers. The prompt goes to the agent again with it, through the same stages. */
  function answer({ id, at, text }) {
    const p = S.prompts.find((x) => x.id === id), q = p?.state === 'seen' && openAsk(p), words = String(text ?? '').trim();
    if (!q) throw new Problem('That question is not open any more.');
    if (q.at !== at) throw new Problem('The agent asks something else now.');
    if (!words) throw new Problem('Write an answer first.');
    Object.assign(q, { answer: words, answeredAt: Date.now() });
    Object.assign(p, { state: 'sent', seenAt: undefined, readAt: undefined, onAt: undefined, renderAt: undefined });
    changed();
    setTimeout(deliver, 60);
  }

  const cli = {
    ping: () => spec,
    status() {
      const v = view();
      const rows = v.parts.map((p) => {
        const state = p.direction ? `direction for ${p.reach}` : p.unsorted ? 'not sorted' : p.job && !p.pass ? `${p.job} ${pct(p.progress)}` : p.error ? `FAILED: ${p.error}` : p.stale ? `OUT OF DATE (${p.stale === 'spec' ? 'spec' : 'the direction it follows'} changed since it was rendered)`
          : p.clip ? (p.pass ? `built, ${p.pass} so far${p.job ? `, a sharper one is ${p.job} ${pct(p.progress)}` : ''}` : 'built') : p.inside ? 'inside the clip above' : p.start !== undefined ? '' : '-';
        const time = p.start === undefined ? '' : `  ${seconds(p.start)}-${seconds(p.end)}s`;
        const s = p.sound;
        const sound = s ? `  sound: ${s.takes[s.take]}${s.takes.length > 1 ? ` (take ${s.take + 1} of ${s.takes.length}${s.chosen ? ', the human\'s pick' : ''})` : ''}${s.stale ? ` OUT OF DATE (${s.stale})` : ''}` : '';
        return `${'  '.repeat(p.depth)}${p.id}  "${p.text.length > 80 ? `${p.text.slice(0, 80)}...` : p.text}"  ${state}${time}${sound}${p.note ? `  [${p.note}]` : ''}`;
      });
      const size = dims(S.preview);
      const out = [`${spec}`, `${S.size.join('x')} at ${S.fps} fps, preview ${size.width}x${size.height}, ${v.timeline.total} frames (${seconds(v.timeline.total)}s)`,
        ...(S.paused ? ['Rendering is PAUSED by the human. Ask before you resume it.'] : []), ...(S.limit < 100 ? [`Rendering may use ${S.limit}% of the graphics card, so one thing renders at a time.`] : []), ...(v.trouble ? [`Holding renders back does not work here: ${v.trouble}`] : []), '', ...rows];
      const open = S.prompts.filter((p) => p.state === 'seen');
      if (open.length) out.push('', 'Prompts you have picked up but not closed:', '', open.map(describe).join('\n\n'));
      const pending = open.filter((p) => stageOf(p) === 'sent').map((p) => p.id);
      if (pending.length) out.push('', `Handed over, but not confirmed as read, so the human still sees them as pending: ${pending.join(', ')}. Once you have read them: read ${pending.join(' ')}`);
      const asked = open.filter(openAsk), answers = S.prompts.filter(bringsAnswer), sent = S.prompts.filter((p) => p.state === 'sent').length - answers.length;
      if (asked.length) out.push('', 'You asked, and the human has not answered yet. Go on with everything else:', ...asked.map((p) => `  ${p.id}: "${openAsk(p).q}"`));
      if (answers.length) out.push('', 'The human has answered, and you have not read it yet:', '', answers.map(describe).join('\n\n'), '', `Run wait to get ${answers.length > 1 ? 'them' : 'it'}, or: read ${answers.map((p) => p.id).join(' ')}`);
      if (sent) out.push('', `${sent} more sent. Run wait to get them.`);
      const known = S.specSent ? S.text : S.settled, news = diff(S.read, known), typing = diff(known, S.text);
      if (news.length) out.push('', 'Spec changed since your last sync:', showDiff(news));
      out.push(...toSort());
      if (typing.length) out.push('', 'The human is still changing the spec. Leave this until they send it:', showDiff(typing));
      return out.join('\n');
    },
    building({ args: [id, ...what] }) {
      need(id);
      if (what.length) claim(id);
      if (what.length) S.notes[id] = what.join(' '); else delete S.notes[id];
      changed();
      return 'ok';
    },
    async render({ args: [id], command, marks, cwd, options }) {
      const how = { full: !!options?.full };
      if (id === 'all') {
        const ids = segments().map((s) => s.id);
        if (!ids.length) throw new Problem('Nothing has been rendered yet.');
        const results = await Promise.allSettled(ids.map((x) => render(x, keep(x), undefined, how)));
        const text = results.map((r) => r.value ?? r.reason.message).join('\n\n');
        if (results.some((r) => r.reason)) throw new Problem(text);
        return text;
      }
      need(id);
      if (!command?.length) {
        if (!S.clips[id]) throw new Problem(`"${id}" has no kept command yet. Give one after --`);
        return render(id, { ...keep(id), ...hideable(options?.['can-hide'], S.clips[id].command), ...(marks.length ? { marks: marksFor(id, marks) } : {}) }, undefined, how);
      }
      return render(id, { command: kept(command), cwd, ...hideable(options?.['can-hide'], command), marks: marksFor(id, marks) }, undefined, how);
    },
    /** Any other heavy work, such as a test picture: in the same queue, under the same limit. */
    async run({ command, cwd, gone }) {
      if (!command?.length) throw new Problem('run -- <command>');
      try {
        const abort = new AbortController(), signal = AbortSignal.any([gone, abort.signal]);
        return (await renders.add({ rank: RANK.rough, order: -1, signal, row: { what: 'Other work of the agent', stop: () => abort.abort() } }, (on) => run(command.length === 1 && /\s/.test(command[0]) ? command[0] : command, { cwd, signal: on.signal, started: on.started, onText: () => on.heard() })).done).trim();
      } catch (e) { throw new Problem(e.message); }
    },
    limit({ args: [n] }) {
      if (n !== undefined) settings({ limit: Number(String(n).replace('%', '')) });
      return S.limit < 100 ? `Rendering uses at most ${S.limit}% of the graphics card, one thing at a time.` : 'Rendering may use all of the graphics card.';
    },
    async time({ args: ids }) {
      const all = segments().map((s) => s.id), list = !ids.length || ids[0] === 'all' ? all : ids;
      for (const id of list) need(id);
      const out = [];
      for (const id of list) out.push(await time(id));
      return `${out.join('\n')}\nThe Render dialog goes by this.`;
    },
    show({ args: [what] }) {
      if (what !== 'made' && what !== 'all') throw new Problem('show made, or show all');
      settings({ only: what === 'made' });
      return S.only ? 'The timeline shows only the parts that have a clip.' : 'The timeline shows every part.';
    },
    pause() { settings({ paused: true }); return 'Everything that renders is held where it is. Go on with: resume'; },
    resume() { settings({ paused: false }); return 'Rendering goes on.'; },
    use({ args: [id, file], command, marks, cwd, options = {} }) {
      if (!file) throw new Problem('use <id> <file> [--rough] [-- <command>]');
      const full = path.resolve(cwd, file);
      if (!fs.existsSync(full)) throw new Problem(`No file at ${full}`);
      return render(id, { file: full, ...(options.rough ? { rough: true } : {}), ...(command?.length ? { command: kept(command), cwd } : {}), ...hideable(options['can-hide'], command), marks: marksFor(id, marks) });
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
      const theirs = S.specSent && !p ? takeEdits(S.read, now) : []; // sent, and taken without wait
      caughtUp(now);
      changed();
      return changes.length ? `Read. If any of this is not yours, the human wrote it; build it too:\n${showDiff(changes)}${theirs.length ? `\n\nTo say how far you are with it (read, on, done): ${theirs.map((e) => `${e.id} (in ${e.node})`).join(', ')}` : ''}` : 'The spec has not changed since your last sync.';
    },
    read: ({ args }) => tell(args, 'read'),
    ask: ({ args, options = {} }) => ask(args, options),
    /** Somebody begins on these. */
    on: ({ args }) => tell(args, 'on'),
    /** It is being drawn by something this app does not know. What it renders itself shows without this. */
    rendering: ({ args }) => tell(args, 'rendering'),
    done({ args: [id, ...words] }) {
      const p = S.prompts.find((x) => x.id === id);
      if (!p) throw new Problem(`No prompt called ${id}.`);
      readFirst(p, 'closed');
      if (!p.onAt) p.readAt ??= Date.now();
      Object.assign(p, { state: 'done', reply: words.join(' '), doneAt: Date.now() });
      delete S.notes[p.node]; // what the agent said it was doing there
      changed();
      const left = S.prompts.filter((x) => x.state === 'seen').length;
      return left ? `Closed. ${left} still open.` : 'Closed. None left open.';
    },
    outside: ({ args: [key, over], options = {} }) => tellOutside({ ...options, key, ...(over === 'done' ? { state: 'done' } : {}) }),
    final: ({ args: [height, id], options: { fps, from, to, under, ...rest } = {} }) => {
      const number = (v) => (v === undefined ? undefined : Number(v)), frame = (s) => (s === undefined ? undefined : Math.round(Number(s) * S.fps));
      return final({ height: number(height), id, fps: number(fps), from: frame(from), to: frame(to), under: number(under), ...rest });
    },
  };
  /** A command as it is kept: its words, or one line for the shell. */
  const kept = (words) => {
    const command = words.length === 1 && /\s/.test(words[0]) ? words[0] : words;
    if (!JSON.stringify(command).includes('{out}')) throw new Problem('The command must write its video to {out}. In PowerShell, quote it: "{out}"');
    return command;
  };
  const keep = (id) => { const { command, file, cwd, marks, hides, rough: called } = S.clips[id]; return { command, file, cwd, marks, hides, ...(called ? { rough: called } : {}) }; };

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
    const json = (data, code = 200) => {
      if (queued) save(); // on disk before anyone hears that it is done, so that a restart right after loses nothing
      return res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    };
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
        if (top === 'look' && /^\d+\.(jpg|png)$/.test(rest[0])) return sendFile(req, res, at('tmp', `look-${rest[0]}`), FOREVER);
        if (top === 'shot' && Object.hasOwn(S.shots, rest[0])) return sendFile(req, res, S.shots[rest[0]].path, FOREVER);
        if (top === 'renders') return sendFile(req, res, path.join(path.dirname(spec), 'renders', path.basename(rest[0] ?? '')));
        if (/^[a-z]+\.(js|css|svg)$/.test(top)) return sendFile(req, res, path.join(UI, top));
        return res.writeHead(404).end();
      }
      const body = await readJson(req);
      if (top === 'cli') {
        if (!['ping', 'outside'].includes(body.name)) { lastSeen = Date.now(); changed(); }
        if (body.name === 'wait') {
          waiter?.reply('Another wait took over from this one.');
          const mine = { reply: (text) => json({ text, code: 0 }) };
          waiter = mine;
          res.on('close', () => { if (waiter === mine) { waiter = null; changed(); } });
          deliver();
          return;
        }
        if (!Object.hasOwn(cli, body.name)) throw new Problem(`Unknown command "${body.name}". Run help.`);
        const gone = new AbortController();
        res.on('close', () => { if (!res.writableEnded) gone.abort(); });
        const text = await cli[body.name]({ args: [], marks: [], cwd: process.cwd(), ...body, gone: gone.signal });
        if (body.name !== 'outside') lastSeen = Date.now(); // a script of its own says nothing about the agent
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
      if (top === 'answer') { answer(body); return json({}); }
      if (top === 'send') { sendPrompts(body.ids, body.spec); return json({}); }
      if (top === 'take') {
        const s = S.sounds[body.id];
        if (!s?.files[body.take]) throw new Problem('That take is gone.');
        Object.assign(s, { take: body.take, chosen: true });
        await assemble();
        return json({});
      }
      if (top === 'final') { final({ ...body, human: true }).catch(() => {}); return json({}); }
      if (top === 'frame') return json(shoot(body));
      if (top === 'grid') return json(gridOf(body));
      if (top === 'queue') {
        const there = body.do === 'front' ? renders.front(body.key) : body.do === 'stop' && renders.stop(body.key);
        if (!there) throw new Problem('That one is not in the queue any more.');
        return json({});
      }
      if (top === 'fly') return await fly(res, body);
      if (top === 'fly-to') {
        const f = flights.get(body.page ?? ''), to = Number.isInteger(body.frame) && f && body.frame >= 0 && body.frame < f.frames ? { frame: body.frame } : viewpoint(body);
        if (!to) throw new Problem('That is not a camera or a frame.');
        f?.tell(to);
        return json({});
      }
      if (top === 'at') { onScreen = trail(body.id) ? { id: body.id, playing: !!body.playing, frame: Number.isInteger(body.frame) ? body.frame : undefined } : null; jobs.get(body.id)?.ask?.(); renders.plan(); return json({}); }
      if (top === 'settings') { settings(body); return json({}); }
      if (top === 'reveal') { reveal(); return json({}); }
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
  changed();
  if (S.timeline.segs.length && !fs.existsSync(at(`preview-${S.timeline.version}.mp4`))) assemble().catch(report);
  if (flags.preview) settings({ preview: Number(flags.preview) });
  fs.watchFile(spec, { interval: 300 }, readSpec);
  let shown = agentState();
  setInterval(() => { const now = agentState(); if (now !== shown) { shown = now; push('state', view()); } }, 5000).unref();

  fs.writeFileSync(at('server.json'), JSON.stringify({ port, pid: process.pid, code: CODE }));
  const link = `http://127.0.0.1:${port}`;
  console.log(`videospec is running at ${link}\nSpec: ${spec}`);
  if (browser) {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', link]] : process.platform === 'darwin' ? ['open', [link]] : ['xdg-open', [link]];
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: true }).on('error', () => {}).unref();
  }
}
