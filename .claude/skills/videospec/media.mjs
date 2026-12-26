// Everything that touches ffmpeg or runs a render command.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const RATE = 48000;

function killTree(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else { child.kill('SIGTERM'); child.kill('SIGCONT'); } // a held one only ends when it goes on
}

/** Run a command (argv array, or one string for the shell). Resolves with its output; rejects with the end of it. */
export function run(command, { cwd, onText, signal, started } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled'));
    const shell = typeof command === 'string';
    const child = spawn(shell ? command : command[0], shell ? [] : command.slice(1), { cwd, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    started?.(child);
    let out = '';
    const take = (chunk) => { const s = chunk.toString(); out = (out + s).slice(-20000); onText?.(s); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const stop = () => killTree(child);
    signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => reject(e.code === 'ENOENT' ? new Error(`Could not start "${shell ? command : command[0]}" from ${cwd ?? process.cwd()}`) : e));
    child.on('close', (code) => {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(new Error('Cancelled'));
      else if (code) reject(new Error(out.trim().slice(-3000) || `Exited with code ${code}`));
      else resolve(out);
    });
  });
}

const ffmpeg = (args, opts) => run([FFMPEG, '-hide_banner', '-nostdin', '-v', 'error', '-y', ...args], opts);

export async function checkTools() {
  for (const tool of [FFMPEG, FFPROBE]) await run([tool, '-version']).catch(() => { throw new Error(`${tool} was not found. Install ffmpeg and make sure it is on PATH.`); });
}

/** What a finished video can be saved as. `crf` and `profile` go from best to smallest. */
export const FORMATS = {
  mp4: { ext: 'mp4', name: 'H.264', codec: 'libx264', crf: [15, 20, 26], args: ['-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'], sound: 'aac' },
  h265: { ext: 'mp4', name: 'H.265', codec: 'libx265', crf: [18, 23, 29], args: ['-preset', 'medium', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', '-movflags', '+faststart'], sound: 'aac' },
  webm: { ext: 'webm', name: 'WebM', codec: 'libvpx-vp9', crf: [20, 30, 38], args: ['-pix_fmt', 'yuv420p', '-deadline', 'good', '-cpu-used', '3', '-row-mt', '1', '-tile-columns', '2'], sound: 'libopus' },
  mov: { ext: 'mov', name: 'ProRes', codec: 'prores_ks', profile: [3, 2, 1], args: ['-pix_fmt', 'yuv422p10le', '-vendor', 'apl0'], sound: 'pcm_s16le' },
  gif: { ext: 'gif', name: 'GIF', codec: 'gif' },
  png: { ext: null, name: 'PNG', codec: 'png' },
};
export const QUALITIES = ['best', 'balanced', 'small'];
/** The formats this ffmpeg can make. */
export async function formats() {
  const list = await run([FFMPEG, '-hide_banner', '-encoders']);
  return Object.keys(FORMATS).filter((f) => new RegExp(`^ [VA.]\\S+ ${FORMATS[f].codec} `, 'm').test(list));
}

async function probe(file) {
  const out = await run([FFPROBE, '-v', 'error', '-show_entries', 'stream=codec_type,nb_frames,width,height,avg_frame_rate', '-of', 'json', file]);
  const streams = JSON.parse(out).streams ?? [];
  return { video: streams.find((s) => s.codec_type === 'video'), audio: streams.some((s) => s.codec_type === 'audio') };
}

const fitted = ({ width, height, fps }, how = '') => `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos${how},pad=${width}:${height}:-1:-1,setsar=1`;

/** One frame of what a render command produced, counted as `ingest` counts them, as a full quality image. */
export async function picture(source, frame, out, { signal, ...size }) {
  await fs.rm(out, { force: true });
  // A picture alone counts as a 25th of a second, too short to be a frame at a low frame rate, so it is held for longer.
  await ffmpeg(['-i', source, '-map', '0:v:0', '-vf', `tpad=stop_mode=clone:stop_duration=1,${fitted(size)},select=eq(n\\,${frame})`, '-fps_mode', 'passthrough', '-frames:v', '1', '-update', '1', out], { signal });
  await fs.access(out).catch(() => { throw new Error('That frame did not come out of the render.'); });
}

/**
 * Bring whatever a render command produced to one common format, so parts can be joined without
 * re-encoding and every frame number is exact. Writes <base>.mp4 (picture) and <base>.wav (sound).
 * `sound` is where its sound is, when that is another file. For a finished video, `crf` is how good, and
 * `cut` holds it to exactly the frames it should have: `frames` of them from `skip`, the last one held if it runs out.
 */
export async function ingest(source, base, { width, height, fps, crf, cut, sound: heard, signal }) {
  const { video, audio } = await probe(source).catch(() => { throw new Error(`The command finished but ${source} is not a readable video.`); });
  if (!video) throw new Error(`${source} has no picture in it.`);
  const fit = `${fitted({ width, height, fps }, ':out_color_matrix=bt709:out_range=tv')},format=yuv420p${cut ? `,tpad=stop=${cut.skip + cut.frames}:stop_mode=clone,trim=start_frame=${cut.skip}:end_frame=${cut.skip + cut.frames},setpts=PTS-STARTPTS` : ''}`;
  // The preview is all keyframes: stepping backwards is as quick as forwards.
  const encode = crf !== undefined ? ['-preset', crf < 10 ? 'veryfast' : 'slow', '-crf', String(crf), '-g', String(fps * 2)] : ['-preset', 'veryfast', '-crf', '19', '-g', '1'];
  await ffmpeg(['-i', source, '-map', '0:v:0', '-vf', fit, '-c:v', 'libx264', ...encode, '-bf', '0',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-video_track_timescale', String(fps * 512), `${base}.mp4`], { signal });
  const frames = Number((await probe(`${base}.mp4`)).video?.nb_frames);
  if (!frames) throw new Error(`${source} has no frames in it.`);

  const samples = Math.round((frames * RATE) / fps);
  const sound = audio || heard ? ['-i', heard ?? source, '-map', '0:a:0', '-af', `aresample=${RATE},${cut?.skip ? `atrim=start=${cut.skip / fps},asetpts=PTS-STARTPTS,` : ''}apad=whole_len=${samples},atrim=end_sample=${samples}`]
    : ['-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=stereo`, '-af', `atrim=end_sample=${samples}`];
  await ffmpeg([...sound, '-ar', String(RATE), '-ac', '2', '-c:a', 'pcm_s16le', `${base}.wav`], { signal });
  const [over, under] = (video.avg_frame_rate ?? '').split('/').map(Number);
  return { frames, audio, source: { width: video.width, height: video.height, fps: over / under || undefined } };
}

/** The sound of a part, at exactly its length: from `source`, or silence. */
export async function sounding(source, base, { frames, fps, signal }) {
  const samples = Math.round((frames * RATE) / fps);
  await ffmpeg([...(source ? ['-i', source, '-map', '0:a:0', '-af', `aresample=${RATE},apad=whole_len=${samples},atrim=end_sample=${samples}`] : ['-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=stereo`, '-af', `atrim=end_sample=${samples}`]), '-ar', String(RATE), '-ac', '2', '-c:a', 'pcm_s16le', `${base}.wav`], { signal });
}
const PLAIN = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'];
/** Raw pictures of an ingested video, as `reel` keeps them. */
export const unroll = (file, out, { signal }) => ffmpeg(['-i', file, '-map', '0:v:0', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', out], { signal });
/** A video like `ingest` makes, from raw pictures one after the other. */
export function strip(pictures, out, { width, height, fps, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${width}x${height}`, '-r', String(fps), '-i', '-', '-vf', 'setsar=1', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-g', '1', '-bf', '0', '-color_range', 'tv', ...PLAIN, '-video_track_timescale', String(fps * 512), out], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', (d) => { said = (said + d).slice(-3000); });
    child.stdin.on('error', () => {}); // it ended early: `close` says why
    child.on('error', reject).on('close', (code) => (code ? reject(new Error(signal?.aborted ? 'Cancelled' : said.trim() || 'ffmpeg failed')) : resolve()));
    signal?.addEventListener('abort', () => child.kill(), { once: true });
    const next = () => { // not for...of: leaving one early ends what it reads from
      for (;;) { const { done, value } = pictures.next(); if (done) return child.stdin.end(); if (!child.stdin.write(value)) return child.stdin.once('drain', next); }
    };
    next();
  });
}

const quote = (file) => `file '${file.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;

/** Join ingested parts, in order, into one file, with `sounds` laid over them: [{ file, seconds, from, to }], in seconds of the result. A `master` is to be encoded again, so its sound stays as it is. */
export async function join(bases, out, { silent, sounds: beds = [], master, signal }) {
  const list = `${out}.txt`, sounds = `${out}.wav.txt`;
  await fs.writeFile(list, bases.map((b) => quote(`${b}.mp4`)).join('\n'));
  await fs.writeFile(sounds, bases.map((b) => quote(`${b}.wav`)).join('\n'));
  const inputs = ['-f', 'concat', '-safe', '0', '-i', list], sound = [];
  if (!silent || beds.length) {
    inputs.push('-f', 'concat', '-safe', '0', '-i', sounds);
    if (beds.length) {
      const laid = beds.map(({ file, seconds, from, to }, i) => {
        inputs.push('-i', file);
        const skip = Math.max(0, -from), length = to - Math.max(0, from);
        const fade = seconds - skip > length + 0.05 ? `,afade=t=out:st=${Math.max(0, length - 0.3)}:d=0.3` : ''; // too long for its part: do not chop it
        return `[${i + 2}:a:0]aresample=${RATE},aformat=channel_layouts=stereo,atrim=start=${skip}:duration=${length},asetpts=PTS-STARTPTS${fade},adelay=${Math.round(Math.max(0, from) * RATE)}S:all=1[s${i}]`;
      });
      sound.push('-filter_complex', `${laid.join(';')};[1:a]${beds.map((_, i) => `[s${i}]`).join('')}amix=inputs=${beds.length + 1}:duration=first:normalize=0,alimiter=limit=0.97:level=false:latency=1[a]`, '-map', '[a]');
    } else sound.push('-map', '1:a');
    sound.push(...(master ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '256k']));
  }
  await ffmpeg([...inputs, '-map', '0:v', ...sound, '-c:v', 'copy', ...(master ? [] : ['-movflags', '+faststart']), out], { signal });
  await Promise.all([fs.rm(list, { force: true }), fs.rm(sounds, { force: true })]);
}

/**
 * Save a joined video in another format. `level` is 0 for best, up to 2 for smallest; `under` is a size in
 * bytes to stay below instead. `dir` is for working files. For PNG, `out` is a folder.
 */
export async function encode(master, out, { format, level = 0, under, frames, fps, silent, dir, onProgress, signal }) {
  const { codec, crf, profile, args = [], sound } = FORMATS[format];
  let passes = 1, pass = 0;
  // Names in `dir` are relative: the encoders read these options themselves and trip over a drive's colon.
  const go = async (list, cwd = dir) => {
    const at = pass++;
    await ffmpeg(['-progress', 'pipe:1', '-nostats', ...list], { cwd, signal, onText: (s) => { const m = [...s.matchAll(/^frame=\s*(\d+)/gm)].pop(); if (m) onProgress?.(Math.min(1, (at + Math.min(1, m[1] / frames)) / passes)); } })
      .catch((e) => { throw new Error(e.message.replace(/^\w+=.*\r?\n?/gm, '').trim() || 'ffmpeg could not write that format.'); });
  };
  if (format === 'png') {
    await go(['-i', master, '-map', '0:v:0', '-start_number', '1', '%05d.png'], out);
    if (!silent) await ffmpeg(['-i', master, '-map', '0:a:0', '-c:a', 'pcm_s16le', 'sound.wav'], { cwd: out, signal });
    return;
  }
  if (format === 'gif') { // its colours first, from the whole video, so nothing has to be held in memory
    passes = 2;
    await go(['-i', master, '-vf', `palettegen=max_colors=${[256, 256, 96][level]}:stats_mode=diff`, '-update', '1', 'palette.png']);
    await go(['-i', master, '-i', 'palette.png', '-lavfi', `paletteuse=dither=${['sierra2_4a', 'bayer:bayer_scale=3', 'bayer:bayer_scale=5'][level]}:diff_mode=rectangle`, '-loop', '0', out]);
    return;
  }
  const seconds = frames / fps, voice = silent ? 0 : under ? Math.min(128e3, (under * 8 * 0.15) / seconds) : 0;
  const heard = silent ? ['-an'] : ['-map', '0:a:0', '-c:a', sound, ...(sound === 'pcm_s16le' ? [] : ['-b:a', String(Math.round(voice || (sound === 'aac' ? 256e3 : 160e3)))])];
  const video = ['-i', master, '-map', '0:v:0', '-c:v', codec, ...args, '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'];
  const quiet = codec === 'libx265' ? ['log-level=error'] : [];
  const extra = (...more) => (quiet.length ? ['-x265-params', [...quiet, ...more].join(':')] : []);
  if (!under) {
    await go([...video, ...(profile ? ['-profile:v', String(profile[level])] : ['-crf', String(crf[level]), ...(codec === 'libvpx-vp9' ? ['-b:v', '0'] : [])]), ...extra(), ...heard, out]);
    return;
  }
  // Twice over: once to see where the detail is, once to spend the bytes there. Again with less if it still came out too big.
  let rate = ((under * 8 * 0.97) / seconds) - voice;
  for (let tries = 0; ; tries++) {
    passes = tries * 2 + 2;
    const step = (n) => ['-b:v', String(Math.round(rate)), ...(codec === 'libx265' ? extra(`pass=${n}`, 'stats=passes') : ['-pass', String(n), '-passlogfile', 'passes'])];
    await go([...video, ...step(1), '-an', '-f', 'null', '-']);
    await go([...video, ...step(2), ...heard, out]);
    const { size } = await fs.stat(out);
    if (size <= under) return;
    if (tries === 3) throw new Error(`It does not fit: the smallest it came out was ${(size / 1e6).toFixed(1)} MB. Try a smaller size or fewer frames a second.`);
    rate *= (under / size) * 0.95;
  }
}

/** One exact frame as an image, optionally with the human's box drawn on it. */
export function still(file, frame, fps, out, { width, box } = {}) {
  const filters = [];
  if (box) filters.push(`drawbox=x=iw*${box.x}:y=ih*${box.y}:w=iw*${box.w}:h=ih*${box.h}:color=yellow:t=3`);
  if (width) filters.push(`scale=${width}:-2`);
  return ffmpeg(['-ss', String(Math.max(0, (frame - 0.5) / fps)), '-i', file, '-frames:v', '1', ...(filters.length ? ['-vf', filters.join(',')] : []), '-q:v', '3', '-update', '1', out]);
}

/** What can be checked about a sound without hearing it: length, loudness, and a picture of it with a line every `step` seconds. */
export async function listen(file, picture) {
  const { format, streams } = JSON.parse(await run([FFPROBE, '-v', 'error', '-select_streams', 'a', '-show_entries', 'format=duration:stream=duration', '-of', 'json', file]).catch(() => '{}'));
  const seconds = Number(streams?.[0]?.duration ?? format?.duration);
  if (!streams?.length || !(seconds > 0)) throw new Error(`${file} has no sound in it.`);
  const step = seconds <= 30 ? 1 : seconds <= 150 ? 5 : 30;
  const out = await run([FFMPEG, '-hide_banner', '-nostdin', '-y', '-i', file, '-filter_complex',
    `[0:a:0]asplit[a][b];[a]ebur128=peak=true:framelog=quiet[m];[b]aformat=channel_layouts=mono,showwavespic=s=1200x200:colors=white:scale=sqrt,drawgrid=w=${(1200 * step) / seconds}:h=0:t=1:c=gray@0.7[p]`,
    '-map', '[m]', '-f', 'null', '-', '-map', '[p]', '-frames:v', '1', '-update', '1', picture]);
  const last = (re) => [...out.matchAll(re)].pop()?.[1] ?? '-inf';
  return { seconds, step, loudness: last(/I:\s+(-?[\d.]+|-inf) LUFS/g), peak: last(/Peak:\s+(-?[\d.]+|-inf) dBFS/g) };
}

/** Nine evenly spaced frames on one image, so the agent can look at what it made. `from` starts further in. */
export async function sheet(file, frames, out, { from = 0, fps } = {}) {
  const picks = [...new Set(Array.from({ length: 9 }, (_, i) => Math.round((i * (frames - 1)) / 8)))];
  await ffmpeg([...(from ? ['-ss', String((from - 0.5) / fps)] : []), '-i', file, '-vf', `select='${picks.map((n) => `eq(n,${n})`).join('+')}',scale=480:-2,tile=3x3:padding=4`, '-fps_mode', 'vfr', '-frames:v', '1', '-q:v', '3', '-update', '1', out]);
  return picks.map((n) => n + from);
}
