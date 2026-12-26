// The step buttons beside play, and their keys: a frame or a second, and ten of them with Shift.

const STEPS = { back: [-1, false], forward: [1, false], 'back-second': [-1, true], 'forward-second': [1, true] };
export const BUTTONS = Object.keys(STEPS);
const KEYS = { arrowleft: 'back', arrowright: 'forward', j: 'back-second', l: 'forward-second' };
/** The step a key stands for, if any. */
export const stepKey = (key) => KEYS[key.toLowerCase()];
/** How many frames a step goes, and whether the film plays on from there, as it does between parts. */
export function step(name, shift, fps) {
  const [way, second] = STEPS[name];
  return { by: way * (second ? Math.round(fps) : 1) * (shift ? 10 : 1), keepPlaying: second };
}
