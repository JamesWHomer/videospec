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

Write it in any shape. Sections that describe the video instead of being filmed, such as an overview, a style or the sound, are fine anywhere: the agent works out which is which, and the app lists them apart from the parts it films. If it gets one wrong, tell it.

Headings then nested lists is a good default, but one sentence is a valid spec. Say less than you think you need to: what you leave out, the agent decides, and you can always correct it. `<!-- comments -->` stay out of the tree.

## The app

- **Tree**: your spec, with a thumbnail and live progress on each part. The pencil writes a prompt about that part.
- **Picture**: plays straight through every part, and carries on by itself when the next one arrives. Drag on it to box an area.
- **Sound**: effects come with each part. Music and ambience go under any part, or the whole video, and the agent can offer a few takes: pick one in the tree and it swaps in where you are.
- **Prompts**: aimed at the exact frame by default. Click a higher level above the text box to widen it. Save them up and *Send all*, or *Send now*.
- **Spec edits**: edit the file in any editor. The change shows up beside your prompts, and goes to the agent when you send it.
- **Render**: full quality at the size you pick, for the whole video or one part. It repeats the commands the agent used, so it does not need the agent.
- **Render frame**: the frame you are on at full quality. It takes the place of the preview, now and whenever you come back to that frame, and is saved too. It is quick when the part's command can make a single frame. If not, the whole part has to render, and the app says so.
- **Settings**: preview quality, full quality, and how many parts render at once.

| Key | |
| --- | --- |
| Space | play or pause |
| ← → | one frame (ten with Shift) |
| Enter | save the prompt |
| Ctrl + Enter | send it now |

If a prompt clearly adds to the spec or contradicts it, the agent makes the smallest edit it can to the spec first, and shows you that edit beside your prompt. Everything else leaves the spec alone.

## How it works

`videospec.mjs open` starts a small server that only this computer can reach. It reads the spec into a tree, runs the agent's render commands, joins the clips, lays the sound under them and serves the app. The agent talks to it with the same command: `render` to add a clip, `audio` to add sound, `direction` to mark what is not filmed, `wait` to receive your prompts, `done` to close one.

| File in `.claude/skills/videospec` | |
| --- | --- |
| `SKILL.md` | what the agent reads |
| `videospec.mjs` | the command |
| `server.mjs` | state, rendering, prompts |
| `spec.mjs` | markdown to tree, stable ids, changes |
| `media.mjs` | ffmpeg |
| `capture.mjs` | any web page to exact video frames |
| `ui/` | the app |

Working files go in `.videospec/` next to the spec, and finished videos and frames in `renders/`. Run the tests with `node --test`.

## License

[MIT](LICENSE)
