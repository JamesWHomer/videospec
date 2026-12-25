// Everything that touches ffmpeg or runs a render command.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const RATE = 48000;

function killTree(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else child.kill('SIGTERM');
}

/** Run a command (argv array, or one string for the shell). Resolves with its output; rejects with the end of it. */
export function run(command, { cwd, onText, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled'));
    const shell = typeof command === 'string';
    const child = spawn(shell ? command : command[0], shell ? [] : command.slice(1), { cwd, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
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

async function probe(file) {
  const out = await run([FFPROBE, '-v', 'error', '-show_entries', 'stream=codec_type,nb_frames,width,height', '-of', 'json', file]);
  const streams = JSON.parse(out).streams ?? [];
  return { video: streams.find((s) => s.codec_type === 'video'), audio: streams.some((s) => s.codec_type === 'audio') };
}

/**
 * Bring whatever a render command produced to one common format, so parts can be joined without
 * re-encoding and every frame number is exact. Writes <base>.mp4 (picture) and <base>.wav (sound).
 */
export async function ingest(source, base, { width, height, fps, final = false, signal }) {
  const { video, audio } = await probe(source).catch(() => { throw new Error(`The command finished but ${source} is not a readable video.`); });
  if (!video) throw new Error(`${source} has no picture in it.`);
  const fit = `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos:out_color_matrix=bt709:out_range=tv,pad=${width}:${height}:-1:-1,setsar=1,format=yuv420p`;
  // The preview is all keyframes: stepping backwards is as quick as forwards.
  const encode = final ? ['-preset', 'slow', '-crf', '15', '-g', String(fps * 2)] : ['-preset', 'veryfast', '-crf', '19', '-g', '1'];
  await ffmpeg(['-i', source, '-map', '0:v:0', '-vf', fit, '-c:v', 'libx264', ...encode, '-bf', '0',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-video_track_timescale', String(fps * 512), `${base}.mp4`], { signal });
  const frames = Number((await probe(`${base}.mp4`)).video?.nb_frames);
  if (!frames) throw new Error(`${source} has no frames in it.`);

  const samples = Math.round((frames * RATE) / fps);
  const sound = audio ? ['-i', source, '-map', '0:a:0', '-af', `aresample=${RATE},apad=whole_len=${samples},atrim=end_sample=${samples}`]
    : ['-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=stereo`, '-af', `atrim=end_sample=${samples}`];
  await ffmpeg([...sound, '-ar', String(RATE), '-ac', '2', '-c:a', 'pcm_s16le', `${base}.wav`], { signal });
  return { frames, audio, source: { width: video.width, height: video.height } };
}

const quote = (file) => `file '${file.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;

/** Join ingested parts, in order, into one file. `soundtrack` runs under all of it, starting `from` seconds in. */
export async function join(bases, out, { silent, soundtrack, from = 0, signal }) {
  const list = `${out}.txt`, sounds = `${out}.wav.txt`;
  await fs.writeFile(list, bases.map((b) => quote(`${b}.mp4`)).join('\n'));
  await fs.writeFile(sounds, bases.map((b) => quote(`${b}.wav`)).join('\n'));
  const inputs = ['-f', 'concat', '-safe', '0', '-i', list], sound = [];
  if (!silent || soundtrack) {
    inputs.push('-f', 'concat', '-safe', '0', '-i', sounds);
    if (soundtrack) {
      inputs.push('-ss', String(from), '-i', soundtrack);
      sound.push('-filter_complex', '[1:a][2:a]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97:level=false[a]', '-map', '[a]');
    } else sound.push('-map', '1:a');
    sound.push('-c:a', 'aac', '-b:a', '256k');
  }
  await ffmpeg([...inputs, '-map', '0:v', ...sound, '-c:v', 'copy', '-movflags', '+faststart', out], { signal });
  await Promise.all([fs.rm(list, { force: true }), fs.rm(sounds, { force: true })]);
}

/** One exact frame as an image, optionally with the human's box drawn on it. */
export function still(file, frame, fps, out, { width, box } = {}) {
  const filters = [];
  if (box) filters.push(`drawbox=x=iw*${box.x}:y=ih*${box.y}:w=iw*${box.w}:h=ih*${box.h}:color=yellow:t=3`);
  if (width) filters.push(`scale=${width}:-2`);
  return ffmpeg(['-ss', String(Math.max(0, (frame - 0.5) / fps)), '-i', file, '-frames:v', '1', ...(filters.length ? ['-vf', filters.join(',')] : []), '-q:v', '3', '-update', '1', out]);
}

/** Nine evenly spaced frames on one image, so the agent can look at what it made. */
export async function sheet(file, frames, out) {
  const picks = [...new Set(Array.from({ length: 9 }, (_, i) => Math.round((i * (frames - 1)) / 8)))];
  await ffmpeg(['-i', file, '-vf', `select='${picks.map((n) => `eq(n,${n})`).join('+')}',scale=480:-2,tile=3x3:padding=4`, '-fps_mode', 'vfr', '-frames:v', '1', '-q:v', '3', '-update', '1', out]);
  return picks;
}
