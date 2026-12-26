#!/usr/bin/env node
// The agent's side. `open` runs the server; every other command is a message to it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './spec.mjs';

const HELP = `videospec: build a video from a markdown spec

  open <spec.md>                  start the review UI and keep it running (run this in the background)
       [--size 1920x1080] [--fps 24] [--preview 480] [--jobs 4] [--port 4747] [--no-browser]
  status                          the tree with ids, what is built, what is out of date, open prompts
  direction <id>...               these say something about the video and are not filmed (undo: direction off <id>..., or none if all of it is filmed)
  building <id> ["what"]          show in the UI that you are working on a part
  render <id> [--mark child=sec]... [--full] [--can-hide "..."] -- <command with {out} {width} {height} {fps} {quality} {frame} {pass}>
                                  run the command, add the clip to the video, keep the command for later.
                                  A slow part comes back rough first and then gets sharper by itself (--full: wait for the best one)
                                  ({frame} is optional: 'all', or one frame number, and then {out} is a .png.
                                  A line "look <image>" in the output shows that picture until the frame is done.
                                  {pass} is optional: 1 rough, 2, 3, 4 the full look, to spend less on the early ones.
                                  {box} is optional: 'all', or x0,y0,x1,y1 from 0 to 1 and the top left: draw only that area of {frame}, to fill
                                  {width} x {height}. The human sees what they enlarge much sooner with it.
                                  --can-hide "motion=Motion blur,focus=Focus blur", before the --, gives the human a button for each beside a
                                  picture at full quality. {off} in the command is what they switched off, like motion,focus, or none.
                                  A video always gets none)
  render <id> | render all        run the kept command again
  run -- <command>                run anything else that is heavy, such as a test picture, in the same queue and under the same limit
  time [<id>...]                  see how long full quality takes: one frame of each part, so that the human knows before they render
  limit <percent>                 how much of the graphics card rendering may use, such as 50 while the human plays a game (100: all of it)
  outside <key> --title "Full HD render" [--quality "1920x1080"] [--done 895 --of 2952] [--state drawing|waiting|paused|done]
       [--why "what it waits for"] [--left sec] [--starts sec] [--part <id> it is drawing now, so its prompts show it]
                                  show heavy work of a script of yours in the queue menu; call it every few seconds.
                                  It prints "hold" while the human waits for something here, so step aside then, or else "go"
  outside <key> done              it is finished
  pause | resume                  hold everything that renders where it is, or go on
  use <id> <file> [--rough] [--can-hide "..."] [-- <command>]
                                  use an existing video file as the clip. The command (as for render) then draws its
                                  single frames, enlarged areas and the full quality video; without one they come from the file.
                                  --rough: it is not the final look yet, and the app says so (it does by itself when the file is small)
  drop <id>                       remove a part's clip
  show made | show all            whether the timeline leaves out parts without a clip (the human can switch it there too)
  audio [id] <file> [take]...     lay a sound under a part, or the whole video; more files are takes to choose from
  audio [id] none                 take it away again
  ok <id>... | ok all             still right as it is, though the spec, its direction or the cut changed
  wait                            block until the human sends something, then print it
  sync [prompt]                   mark the spec as read; with a prompt id, record your spec edit on it
  read <prompt>...                you have read these prompts. Until then the human sees them as pending
  ask <prompt> "question" [--choices "A|B|C"]
                                  only when it is really unclear and a wrong guess would cost much. The human answers at the
                                  prompt, and wait brings you the answer. Go on with everything else until then
  on <prompt>...                  you or a subagent begins on these now, which the human sees
  rendering <prompt>...           something outside of this app is drawing them (its own renders show by themselves); on takes it back
  done <prompt> "what changed"    close a prompt. Changes to the spec that the human sent (e1, e2...) take read, ask, on, rendering and done too
  final <height> [id]             full quality render, same as the button in the UI
        [--from sec] [--to sec] [--fps 60] [--format mp4|h265|webm|mov|gif|png] [--silent]
        [--quality best|balanced|small] or [--under MB]

  -s <spec.md>                    which spec, if it cannot be found from the current folder`;

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const command = split < 0 ? null : argv.slice(split + 1);
const flags = { mark: [] };
const args = [];
const own = split < 0 ? argv : argv.slice(0, split);
for (let i = 0; i < own.length; i++) {
  const a = own[i];
  if (a === '-s' || a === '--spec') flags.spec = own[++i];
  else if (a === '--mark') flags.mark.push(own[++i]);
  else if (a === '--no-browser') flags.browser = false;
  else if (a === '--silent') flags.sound = false;
  else if (a === '--full') flags.full = true;
  else if (a === '--rough') flags.rough = true;
  else if (a === '-h' || a === '--help') flags.help = true;
  else if (/^--(size|fps|preview|jobs|port|format|quality|under|from|to|title|done|of|state|why|left|starts|part|choices|can-hide)$/.test(a)) flags[a.slice(2)] = own[++i];
  else args.push(a);
}
const name = args.shift();

const fail = (message) => { console.error(message); process.exit(1); };
const infoOf = (spec) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir(spec), 'server.json'), 'utf8')); } catch { return null; } };
const portOf = (spec) => infoOf(spec)?.port;

function send(port, body) {
  return new Promise((resolve, reject) => {
    // Plain http, not fetch: `wait` and long renders outlive fetch's timeouts.
    const req = http.request({ host: '127.0.0.1', port, path: '/cli', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => { try { resolve(JSON.parse(text)); } catch { reject(new Error('cut off')); } });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

/** The nearest folder, going up, that holds a spec with a server. */
async function findPort() {
  if (flags.spec) return portOf(path.resolve(flags.spec));
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    const base = path.join(dir, '.videospec');
    const live = [];
    for (const entry of fs.existsSync(base) ? fs.readdirSync(base) : []) {
      const port = portOf(path.join(dir, `${entry}.md`));
      if (port && (await send(port, { name: 'ping' }).catch(() => null))) live.push(port);
    }
    if (live.length > 1) fail('More than one spec is open here. Say which with -s <spec.md>.');
    if (live.length) return live[0];
    if (dir === path.dirname(dir)) return null;
  }
}

if (!name || name === 'help' || flags.help) {
  console.log(HELP);
} else if (name === 'open') {
  const spec = path.resolve(args[0] ?? flags.spec ?? 'spec.md');
  if (!fs.existsSync(spec)) fail(`No spec at ${spec}`);
  const { serve, CODE } = await import('./server.mjs'); // only here: the other commands should be quick to call
  const info = infoOf(spec);
  const answers = async () => info && (await send(info.port, { name: 'ping' }).catch(() => null))?.text === spec;
  const running = await answers();
  if (running && info.code === CODE) console.log(`Already open: http://127.0.0.1:${info.port}`);
  else {
    if (running) { // left over from an older version of this tool: take its place, on the same address
      try { process.kill(info.pid); } catch { /* just gone */ }
      for (let i = 0; i < 50 && (await answers()); i++) await new Promise((r) => setTimeout(r, 100));
      flags.port ??= info.port;
    }
    await serve({ spec, ...flags }).catch((e) => fail(e.message));
  }
} else {
  const port = await findPort();
  if (!port && name === 'outside') { console.log('go'); process.exit(); } // no app, so nobody waits for anything in it
  if (!port) fail('No open spec found from this folder. Start one with: open <spec.md>, or say which with -s <spec.md>.');
  try {
    const { text, code } = await send(port, { name, args, command, marks: flags.mark, options: { ...flags, mark: undefined, spec: undefined }, cwd: process.cwd() });
    (code ? console.error : console.log)(text);
    process.exitCode = code;
  } catch {
    if (name === 'outside') { console.log('go'); process.exit(); }
    fail('The videospec server is not running. Start it again with: open <spec.md>');
  }
}
