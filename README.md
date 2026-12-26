# videospec

Spec-driven video. You write what you want in a markdown file. An AI agent builds the video from it, and you steer by watching and saying what should change.

![The app: a robot setting a breakfast table in the preview, the spec with prompts beside it, the timeline and the prompt box below](docs/app.webp)

*A film in the making: the picture, the spec with prompts under its lines, and the timeline.*

- **You** own the spec and the taste.
- **The agent** is the build system. It decides how to model, light, animate and render everything.
- **The app** sits between you: it shows the video coming together and carries your prompts to the agent.

## Install

You need Node 22 or newer, ffmpeg, and Chrome or Edge. There are no packages to install: the app is part of the skill. Built and tested on Windows. macOS and Linux should work, but have not been tried yet.

Clone it, then link the skill into your personal skills folder so `/videospec` works in every project.

Windows (PowerShell):

```powershell
git clone https://github.com/JamesWHomer/videospec
New-Item -ItemType Directory -Force "$HOME\.claude\skills"
New-Item -ItemType Junction -Path "$HOME\.claude\skills\videospec" -Target "$PWD\videospec\.claude\skills\videospec"
```

macOS and Linux:

```sh
git clone https://github.com/JamesWHomer/videospec
mkdir -p ~/.claude/skills
ln -s "$PWD/videospec/.claude/skills/videospec" ~/.claude/skills/videospec
```

To update, run `git pull` in the cloned folder. Copying the folder instead of linking it works too. Any other agent can use it: point it at `SKILL.md` in that folder.

## Use it

In Claude Code, with any markdown file:

    /videospec path/to/spec.md

A browser tab opens, parts appear as they finish, and the agent keeps building until the whole spec is done. To try the sample, open Claude Code in the cloned folder and use `examples/last-light/spec.md`.

## The spec

A tree, as deep or as shallow as you like. The top is the whole video, and every level below adds detail. Levels have no names.

```markdown
# The Last Light
A tiny lighthouse at the edge of a quiet sea. Handmade and toy-like.

## Night
### The boat
- A small boat, lost in the dark
- The beam finds it and it turns for home
```

Write it in any shape. Sections that describe the video instead of being filmed, such as an overview, a style or the sound, are fine anywhere: the agent works out which is which, and the app keeps them apart from the parts it films. If it gets one wrong, tell it.

Headings then nested lists is a good default, but one sentence is a valid spec. Say less than you think you need to: what you leave out, the agent decides, and you can always correct it. `<!-- comments -->` stay out of the tree.

## The app

The timeline appears once the agent has worked out which parts of your spec are scenes, and the player once there is video. Until then the spec is the page.

- **Picture**: plays straight through every part, and carries on by itself when the next one arrives. Drag on it to box an area: it opens large at once, and is then drawn anew at full quality, before everything else, while you write about it. It says how far that is, and when there is no better picture to be had.

  ![A yellow box around a robot hand opening an egg over a pan, and a prompt about it in the box at the bottom](docs/box.webp)

  *An area of one frame, boxed, and a prompt about what is in it.*

- **Timeline**: the film, and your spec laid out under it, so every line sits under its own frames. It scrolls and zooms, and follows along as it plays. Fold a section to make it one small block, which keeps a long film easy to see. Sounds lie underneath, and where the agent offers a few takes you pick one there.
- **Prompts**: the box at the bottom shows what your prompt is about, with a picture of it. That is the exact frame you are on, unless you pick something wider next to it: the part it is in, or any level up to the whole video. Shift + click two places on the timeline to write about the time between them. *Save for later* (Enter) keeps it until you press *Send* above the box or at the spec, which sends all you saved at once. *Send now* sends just this one. Click a prompt's symbol on the timeline to go to it in the spec. Every prompt says where it stands: ○ pending until the agent says that it read it, 👀 read, 🛠️ being worked on, 🎬 rendering, ✅ done, with what was done. *Not right yet* there puts it back in the box.

  <img src="docs/notes.webp" width="540" alt="Five prompts under the lines of the spec: one being worked on, one done with what was done, one rendering, one read and one pending">

  *Where each prompt stands, under the line it is about.*

- **Questions**: if something you wrote is really unclear, the agent asks. The prompt then has a yellow **?**, and so has the top of the app: click there to go to it. Pick one of the choices or write your answer (Enter sends it). You can also leave it: the agent goes on with everything else.
- **Spec**: the markdown file itself, on the right. Write in it, or write a prompt and let the agent do it. What you type is saved as you go and shows as a diff until you send it, and the agent gets only that diff. The pencil on a line starts a prompt about it. Your prompts sit under the lines they are about, with what the agent did. Editing the file in any other editor works too.
- **Render**: full quality, for the whole video, one part or a time range. It says about how long that takes on your computer. Pick the kind of file (MP4, H.265, WebM, ProRes, GIF or PNG images), the size, the frame rate, and how good it looks or a file size to stay under. It opens in the app when it is done. It repeats the commands the agent used, so it does not need the agent, and a higher frame rate is real new frames.
- **The eye**: this frame at full quality, drawn over the picture. It is quick when the part's command can make a single frame, and you watch it sharpen. If not, the whole part has to render, and the app says so. Click again, press Esc, play or move on to go back. A frame drawn before shows at once, and a right click saves it. Where the part's command can leave things out, such as motion blur, focus blur or the colour grade, a button for each opens beside the eye. What you switch off stays off for every picture you look at, also when you box an area, and the picture says so. The video itself always has everything.
- **The grid**, beside the eye: the frames around this one, all at once, to see a movement frame by frame. Choose how many across and down, the gap between them, where the current frame sits, and preview or full quality; with an area marked, only that. Previews are there at once. At full quality the frames come one after another, the current one first, and the menu says beforehand how long that takes. Click a frame to go there, or save the whole grid as one picture.
- **Queue**: the button at the top names what is rendering. Click it for everything that is and will be: how far, at what quality, what waits for what and about when it starts. Move one to the front or stop it there. What you ask for always goes before what runs by itself.

  ![The queue menu: a frame is drawn at full quality, and two parts and a Full HD render are held for it](docs/queue.webp)

  *A frame at full quality goes first, and the rest is held for it.*

- **Fly through**: in such a scene, press **F**, or the button beside the playback controls, to move the camera through that moment yourself, drawn live. The picture sharpens when you stand still. Other renders wait meanwhile.
- **Rough first**: a part shows up rough within seconds and then keeps getting better by itself, from the frame you are on outwards. The part you are looking at is always next, and a frame you pause on gets as good as a finished one. Press **I** to see how good the frame on screen is and what it was rendered with.
- **Settings**: preview quality, full quality, how much of the graphics card rendering may use (so you can play a game meanwhile), and how many parts render at once. **Pause rendering** is there too: it holds everything where it is, and nothing is lost.

| Key | |
| --- | --- |
| Space | play or pause |
| ← → | one frame (ten with Shift) |
| J L | one second back or forward (ten with Shift) |
| Shift + click | on the timeline: from here to there |
| Ctrl + scroll, + − | zoom the timeline |
| Enter | save the prompt for later |
| V | this frame at full quality |
| Ctrl + Enter | send the prompt, or your spec edits, now |
| Ctrl + B | show or hide the spec |

If a prompt clearly adds to the spec or contradicts it, the agent makes the smallest edit it can to the spec first, and shows you that edit with your prompt. Everything else leaves the spec alone.

## How it works

`videospec.mjs open` starts a small server that only this computer can reach. It reads the spec into a tree, runs the agent's render commands, joins the clips, lays the sound under them and serves the app. The agent talks to it with the same command: `render` to add a clip, `audio` to add sound, `direction` to mark what is not filmed, `wait` to receive your prompts, `done` to close one.

| File in `.claude/skills/videospec` | |
| --- | --- |
| `SKILL.md` | what the agent reads |
| `videospec.mjs` | the command |
| `server.mjs` | state, rendering, prompts |
| `work.mjs` | which render goes first, and which is held |
| `share.mjs`, `share.ps1` | holding programs back, and their share of the graphics card |
| `spec.mjs` | markdown to tree, stable ids |
| `media.mjs` | ffmpeg |
| `capture.mjs` | any web page to exact video frames |
| `ui/` | the app. `lines.js` in it compares and merges text, for the server too |

Working files go in `.videospec/` next to the spec, and finished videos in `renders/`. Run the tests with `node --test`.

## License

[MIT](LICENSE)

The pictures show a film made with videospec. The city outside its windows is made from [Singapore river at River Valley](https://commons.wikimedia.org/wiki/File:Singapore_river_at_River_Valley._Facing_South.jpg) by Bob Tan, and the toast from [Toast bread slice](https://commons.wikimedia.org/wiki/File:Toast_bread_slice.jpg) by Gnu-Bricoleur, both changed and under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
