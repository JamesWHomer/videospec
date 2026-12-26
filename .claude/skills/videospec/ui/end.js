// What the player does at the end of what is rendered: it waits when the film goes on, and stops when that was all of it.

/**
 * The next part of the film, when the last one shown is not the end of it: it comes later in the spec and is not in the video yet.
 * `parts` are in the order of the spec, `segs` what is shown. A part that is only made again is in the video already,
 * and direction, or what the agent has not sorted yet, is not filmed.
 */
export function toCome(parts, segs) {
  const last = parts.findIndex((p) => p.id === segs.at(-1)?.id);
  return last < 0 ? undefined : parts.slice(last + 1).find((p) => !p.direction && !p.unsorted && !p.inside && !segs.some((s) => s.id === p.id));
}
