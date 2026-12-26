// How a note (a prompt or a change to the spec you sent) stands: a reaction for it, and the same in words.

const svg = (inside) => `<svg viewBox="0 0 16 16" aria-hidden="true">${inside}</svg>`;
export const TICK = svg('<path d="M3.5 8.5l3 3 6-7"/>');
const face = (emoji) => `<i class="face" aria-hidden="true">${emoji}</i>`;
/** What the agent does with it, one after the other. Until it says that it read it there is only an empty ring. */
export const FACES = { sent: svg('<circle cx="8" cy="8" r="5"/>'), read: face('👀'), work: face('🛠️'), render: face('🎬'), done: face('✅') };
export const WORDS = { sent: 'Pending', read: 'Read', work: 'Working on it', render: 'Rendering', done: 'Done' };

/** The time of day, with the date when that was another day. */
export function when(ms, now = Date.now()) {
  const d = new Date(ms), time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`;
}

/** Every step it went through and when. Only what is known: a note from before the times were kept has none. */
export function says(p, now) {
  const at = (ms, word = '') => (ms ? `${word} ${when(ms, now)}` : '');
  if (p.stage === 'draft') return 'Not sent yet';
  if (p.stage === 'sent') return `Sent${at(p.sentAt)}, not read yet`;
  const read = p.readAt ?? p.seenAt, done = p.stage === 'done'; // before the agent confirmed it, being handed over counted as read
  const steps = [p.sentAt && `sent${at(p.sentAt)}`, (read || p.stage === 'read') && `read${at(read)}`,
    done ? p.onAt && `worked on from${at(p.onAt)}` : p.stage !== 'read' && `being worked on${at(p.onAt, ' since')}`,
    p.stage === 'render' && `rendering${at(p.renderAt, ' since') || ' now'}`, done && `done${at(p.doneAt)}`].filter(Boolean).join(', ');
  return steps[0].toUpperCase() + steps.slice(1);
}

/** The notes of a part together: how many are open, how many are finished, and that in words. */
export function tally(list) {
  const n = (stage) => list.filter((p) => p.stage === stage).length, done = n('done'), open = list.length - done;
  const some = [[n('draft'), 'not sent'], [n('sent'), 'pending'], [n('read'), 'read'], [n('work'), 'being worked on'], [n('render'), 'rendering'], [done, 'finished']];
  return { open, done, says: some.filter(([k]) => k).map(([k, what]) => `${k} ${what}`).join(', ') };
}
