// A part whose pictures come one by one and in any order, the most wanted first. At any moment it can be made into a
// video: where nothing has come yet, the nearest picture stands in, or what the part looked like before.
import fs from 'node:fs';
import { strip } from './media.mjs';

/** RGBA to planar 4:2:0 in BT.709, as video has it. */
export function planar(rgba, width, height, out = Buffer.allocUnsafe((width * height * 3) / 2)) {
  const area = width * height, half = width >> 1;
  for (let i = 0, p = 0; i < area; i++, p += 4) out[i] = (rgba[p] * 11966 + rgba[p + 1] * 40254 + rgba[p + 2] * 4064 + 1081344) >> 16;
  for (let y = 0, at = area; y < height; y += 2) {
    for (let x = 0, p = y * width * 4; x < width; x += 2, p += 8, at++) {
      const q = p + width * 4, r = rgba[p] + rgba[p + 4] + rgba[q] + rgba[q + 4], g = rgba[p + 1] + rgba[p + 5] + rgba[q + 1] + rgba[q + 5], b = rgba[p + 2] + rgba[p + 6] + rgba[q + 2] + rgba[q + 6];
      out[at] = (r * -6596 + g * -22189 + b * 28784 + 33685504) >> 18;
      out[at + half * (height >> 1)] = (r * 28784 + g * -26145 + b * -2639 + 33685504) >> 18;
    }
  }
  return out;
}

/**
 * `frames` pictures of one size, kept in `file`. `before` is raw video to start from. Without it a picture stands in for
 * every one that is missing around it, and with it only for the next one, so that two looks do not take turns.
 */
export function reel(file, { width, height, frames, before }) {
  const size = (width * height * 3) / 2, own = fs.openSync(file, 'w+'), old = before ? fs.openSync(before, 'r') : null, came = new Set();
  const source = (n) => {
    if (came.has(n)) return n;
    if (old !== null) return came.has(n - 1) ? n - 1 : -1;
    for (let d = 1; d < frames; d++) { if (came.has(n - d)) return n - d; if (came.has(n + d)) return n + d; }
    return -1;
  };
  return {
    came,
    put(n, rgba) { if (!(Number.isInteger(n) && n >= 0 && n < frames)) return; fs.writeSync(own, planar(rgba, width, height), 0, size, n * size); came.add(n); },
    /** The video as it is now, in `out`. */
    async film(out, { fps, signal }) {
      const plan = Array.from({ length: frames }, (_, n) => source(n));
      await strip((function* () { for (let n = 0; n < frames; n++) { const b = Buffer.allocUnsafe(size), from = plan[n]; fs.readSync(from < 0 ? old : own, b, 0, size, (from < 0 ? n : from) * size); yield b; } })(), out, { width, height, fps, signal });
    },
    close() { fs.closeSync(own); if (old !== null) fs.closeSync(old); for (const f of [file, before]) if (f) fs.rm(f, { force: true }, () => {}); },
  };
}

/** Which pictures to draw next: the one on screen, then around it as far as a look needs them. */
export function wanted({ frames, fps, from = 0, look, step, came }) {
  const start = Math.min(Math.max(0, from), frames - 1), list = new Set([start]), round = (by) => { for (let i = 0; i < frames; i += by) { const n = (start - (start % by) + i) % (Math.ceil(frames / by) * by); if (n < frames) list.add(n); } };
  if (look === 'rough') { round(step * 4); round(step); } // all of it soon, then more of it
  else { for (let n = start; n <= start + fps && n < frames; n++) list.add(n); round(2); round(1); } // the next second as it should be, then the rest
  return [...list].filter((n) => !came.has(n));
}
