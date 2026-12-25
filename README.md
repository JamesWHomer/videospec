# videospec

Spec-driven video. You write what you want in a markdown file. An AI agent builds the video from it, and you steer by watching and saying what should change.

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

It shows only what is known. The timeline appears once the agent has worked out which parts of your spec are scenes, and the player once there is video. *Agent* is there while one is listening. A bar fills with real progress, and slides when something is being made but does not say how far it is.

- **Picture**: plays straight through every part, and carries on by itself when the next one arrives. Drag on it to box an area.
- **Timeline**: the film, and your spec laid out under it, so every line sits under its own frames. It scrolls and zooms, and follows along as it plays. Fold a section to make it one small block, which keeps a long film easy to see. Sounds lie underneath, and where the agent offers a few takes you pick one there.
- **Prompts**: the box at the bottom shows what your prompt is about, with a picture of it. That is the exact frame you are on, unless you pick something wider next to it: the part it is in, or any level up to the whole video. Shift + click two places on the timeline to write about the time between them. *Save* it for later, or *Send* it.
- **Spec**: the markdown file itself, on the right. Write in it, or write a prompt and let the agent do it. What you type is saved as you go and shows as a diff until you send it, and the agent gets only that diff. The pencil on a line starts a prompt about it. Your prompts sit under the lines they are about. Each one's picture shows where it is: a clock while it waits for an agent, an empty bar once it is picked up, then the bar for the work on it. When it is done, it says what the agent did. Editing the file in any other editor works too.
- **Render**: full quality, for the whole video, one part or a time range. Pick the kind of file (MP4, H.265, WebM, ProRes, GIF or PNG images), the size, the frame rate, and how good it looks or a file size to stay under. It opens in the app when it is done. It repeats the commands the agent used, so it does not need the agent, and a higher frame rate is real new frames.
- **Render frame**: the same for the frame you are on. It starts at once, even while other things render, and is quick when the part's command can make a single frame. If not, the whole part has to render, and the app says so.
- **Queue**: what is rendering, how far it is, and what waits for its turn. *Pause all* freezes it where it is, and *Resume* goes on from the same place. A single frame you ask for while paused is still made. The agent is told too, so it can hold back what it renders outside the app.
- **Settings**: preview quality, full quality, and how many parts render at once.

| Key | |
| --- | --- |
| Space | play or pause |
| ← → | one frame (ten with Shift) |
| Shift + click | pick a time range on the timeline |
| Ctrl + scroll, + − | zoom the timeline |
| Enter | save the prompt |
| Ctrl + Enter | send the prompt, or your spec edits |
| Ctrl + B | show or hide the spec |

If a prompt clearly adds to the spec or contradicts it, the agent makes the smallest edit it can to the spec first, and shows you that edit with your prompt. Everything else leaves the spec alone.

## How it works

`videospec.mjs open` starts a small server that only this computer can reach. It reads the spec into a tree, runs the agent's render commands, joins the clips, lays the sound under them and serves the app. The agent talks to it with the same command: `render` to add a clip, `audio` to add sound, `direction` to mark what is not filmed, `wait` to receive your prompts, `done` to close one.

| File in `.claude/skills/videospec` | |
| --- | --- |
| `SKILL.md` | what the agent reads |
| `videospec.mjs` | the command |
| `server.mjs` | state, rendering, prompts |
| `spec.mjs` | markdown to tree, stable ids |
| `media.mjs` | ffmpeg |
| `capture.mjs` | any web page to exact video frames |
| `freeze.mjs`, `.ps1`, `.sh` | pausing a render and everything it started |
| `ui/` | the app. `lines.js` in it compares and merges text, for the server too |

Working files go in `.videospec/` next to the spec, and finished videos and frames in `renders/`. Run the tests with `node --test`.

## License

[MIT](LICENSE)
