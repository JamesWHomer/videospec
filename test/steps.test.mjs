// The buttons beside play and their keys: how far each goes, and that the page has them in this order and says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BUTTONS, step, stepKey } from '../.claude/skills/videospec/ui/steps.js';

test('a frame or a second, and ten of them with Shift', () => {
  const by = (name, shift, fps = 24) => step(name, shift, fps).by;
  assert.deepEqual([by('back', false), by('forward', false), by('back', true), by('forward', true)], [-1, 1, -10, 10]);
  assert.deepEqual([by('back-second', false), by('forward-second', false), by('back-second', true), by('forward-second', true)], [-24, 24, -240, 240]);
  assert.equal(by('forward-second', false, 29.97), 30, 'whole frames');
  assert.deepEqual([step('forward', false, 24).keepPlaying, step('forward-second', false, 24).keepPlaying], [false, true]);
});

test('the keys, with Shift held too', () => {
  assert.deepEqual(['ArrowLeft', 'ArrowRight', 'j', 'l', 'J', 'L'].map(stepKey), ['back', 'forward', 'back-second', 'forward-second', 'back-second', 'forward-second']);
  assert.deepEqual([' ', 'v', 'Escape'].map(stepKey), [undefined, undefined, undefined]);
});

test('the page has them around play, and each says what it does', () => {
  const page = fs.readFileSync(new URL('../.claude/skills/videospec/ui/index.html', import.meta.url), 'utf8');
  const row = [...page.match(/<div class="keys">([\s\S]*?)<\/div>/)[1].matchAll(/<button id="([\w-]+)"[^>]* title="([^"]*)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(row.map(([id]) => id), ['prev-part', 'back-second', 'back', 'play', 'forward', 'forward-second', 'next-part']);
  assert.deepEqual(BUTTONS.map((id) => new Map(row).get(id)), ['Back 1 frame, with Shift 10 (←)', 'Forward 1 frame, with Shift 10 (→)', 'Back 1 second, with Shift 10 (J)', 'Forward 1 second, with Shift 10 (L)']);
});
