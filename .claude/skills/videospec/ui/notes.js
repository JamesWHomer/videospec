// How a note (a prompt or a change to the spec you sent) stands: a reaction for it, and the same in words.

const svg = (inside) => `<svg viewBox="0 0 16 16" aria-hidden="true">${inside}</svg>`;
export const TICK = svg('<path d="M3.5 8.5l3 3 6-7"/>');
const face = (emoji) => `<i class="face" aria-hidden="true">${emoji}</i>`;
/** What the agent does with it, one after the other. Until it says that it read it there is only an empty ring. */
export const FACES = { sent: svg('<circle cx="8" cy="8" r="5"/>'), read: face('👀'), ask: '<i class="face ask" aria-hidden="true">?</i>', work: face('🛠️'), render: face('🎬'), done: face('✅') };
export const WORDS = { sent: 'Pending', read: 'Read', ask: 'Question for you', work: 'Working on it', render: 'Rendering', done: 'Done' };

/** The time of day, with the date when that was another day. */
export function when(ms, now = Date.now()) {
  const d = new Date(ms), time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`;
}

/** Every step it went through and when. Only what is known: a note from before the times were kept has none. */
export function says(p, now) {
  const at = (ms, word = '') => (ms ? `${word} ${when(ms, now)}` : '');
  if (p.stage === 'draft') return 'Not sent yet';
  const q = p.asks?.at(-1), asked = q && [`asked${at(q.at)}`, q.answer !== undefined && `answered${at(q.answeredAt)}`], open = q && q.answer === undefined;
  if (p.stage === 'sent') return [`Sent${at(p.sentAt)}`, ...(asked ?? []), 'not read yet'].filter(Boolean).join(', ');
  const read = p.readAt ?? p.seenAt, done = p.stage === 'done'; // before the agent confirmed it, being handed over counted as read
  // An answer sends it through the stages again, so those come after it. A question still open came during them.
  const steps = [p.sentAt && `sent${at(p.sentAt)}`, ...(asked && !open ? asked : []), (read || p.stage === 'read') && `read${at(read)}`,
    done ? p.onAt && `worked on from${at(p.onAt)}` : (p.onAt || !['read', 'ask'].includes(p.stage)) && `being worked on${at(p.onAt, ' since')}`,
    p.stage === 'render' && `rendering${at(p.renderAt, ' since') || ' now'}`, ...(open ? [...asked, 'not answered'] : []), done && `done${at(p.doneAt)}`].filter(Boolean).join(', ');
  return steps[0].toUpperCase() + steps.slice(1);
}

const rank = (p) => (p.stage === 'ask' ? 0 : p.stage === 'done' ? 2 : 1);
/** Notes in the order you want them: what asks you something, what is open, what is finished. */
export const ordered = (list) => [...list].sort((x, y) => rank(x) - rank(y));
/** Of the notes in one place, the one a click goes to: the first, and after the one you went to last the next. */
export const nextNote = (list, last) => { const all = ordered(list); return all[(all.findIndex((p) => p.id === last) + 1) % all.length]; };
/** Symbols closer than this many pixels hide each other, so they share one place. The others can each be clicked. */
export function stacks(marks, near = 9) {
  const all = [];
  for (const m of [...marks].sort((a, b) => a.x - b.x)) { const at = all.at(-1); if (at && m.x - at[0].x < near) at.push(m); else all.push([m]); }
  return all;
}
/** The first words of a note. */
export const inBrief = (text, most = 90) => (text.length > most ? `${text.slice(0, most).trimEnd()}…` : text);

/** The notes of a part together: how many are open, how many of those ask you something, how many are finished, and that in words. */
export function tally(list) {
  const n = (stage) => list.filter((p) => p.stage === stage).length, done = n('done'), open = list.length - done, asks = n('ask');
  const some = [[asks, asks > 1 ? 'questions for you' : 'question for you'], [n('draft'), 'not sent'], [n('sent'), 'pending'], [n('read'), 'read'], [n('work'), 'being worked on'], [n('render'), 'rendering'], [done, 'finished']];
  return { open, asks, done, says: some.filter(([k]) => k).map(([k, what]) => `${k} ${what}`).join(', ') };
}
