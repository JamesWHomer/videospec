---
name: videospec
description: Build a video from a markdown spec, with a live review UI where the human watches it come together and sends prompts on any part or exact frame. Use when the user runs /videospec, points at a spec to turn into a video, or asks to continue, change or render a video that has a .videospec folder.
argument-hint: "[spec.md]"
---

# videospec

The human writes what they want in a markdown file. You are the build system: you decide everything the spec leaves open, build it, and keep it in step with the spec and with the human's prompts. They judge by watching, so get something watchable in front of them early and keep improving it.

Spec: $ARGUMENTS (if empty, use the spec.md nearby; if there is none, ask what the video is about in one question, write a short spec, and start).

The tool is `node "${CLAUDE_SKILL_DIR}/videospec.mjs"`, written `videospec` below. (If that path was not filled in, it is the folder this file is in.) Run it with `help` for every command. It needs Node 22+ and ffmpeg.

## Start

1. Read the spec. Its tree is headings then nested lists, to any depth. Levels have no names. What each one means is up to the human.
2. In the background: `videospec open path/to/spec.md`. It starts the UI and opens the browser (`--no-browser` if you will show the URL in a browser pane yourself). Set `--size` and `--fps` if the spec implies them, such as a vertical video.
3. In the background: `videospec wait`. It exits when the human sends something, and what it prints is what they sent. **Always have exactly one running.** When it exits, start the next one before doing anything else, so prompts can reach you at any time.
4. `videospec status` for the ids. If parts are already built, only build what is missing or out of date.

If you cannot run things in the background, open the server in another terminal and run `wait` whenever you have nothing left to build.

## Build

Decide the look, the shared assets and the tools first, quickly. Then build parts, in parallel where they are independent. Use subagents if you have them: give each one the spec, the shared files, its part's id and the render command. Only you run `wait`.

For each part:

- `videospec building <id> "what you are doing"` so the human sees it in the tree.
- Write whatever makes the part, next to the spec.
- `videospec render <id> -- <command>`. The command must write a video to `{out}` and respect `{width}` `{height}` `{fps}`. `{quality}` is `preview` or `final`. Quote the placeholders in PowerShell.
- **Look at the contact sheet it prints.** Fix what is wrong before moving on. The human should be critiquing taste, not catching mistakes.

The command is kept. The full quality render runs the same command again at the size the human picks, without you. So:

- Animate by time, not by frame count, and seed anything random, so every size gives the same picture.
- Never hard-code a size. Spend more on samples and detail when `{quality}` is `final`, and keep `preview` fast.

Pick the level to render at yourself. One clip covers its part and everything inside it, and clips are joined with straight cuts in spec order, so anything that has to flow without a cut belongs in one clip. If a clip covers several smaller parts, say when each starts with `--mark child=seconds`, so the human can jump to them.

`videospec render all` runs every kept command again, for when a shared asset changed. `videospec use <id> <file>` takes a finished file instead of a command, for footage or a generator that cannot repeat itself. `videospec audio <file>` lays one soundtrack under the whole video.

Do not stop after one part to ask if it is good. Build the whole spec, then keep `wait` running.

## Tools

Use whatever suits the spec: Blender, three.js, raw shaders, SVG, Manim, ffmpeg, a video model. Check what is installed before choosing.

`capture.mjs`, beside this file, turns any web page into frame-exact video using the Chrome or Edge already installed. The page sets `window.duration` (seconds) and `window.renderAt = (t) => canvas`. Any extra flag reaches the page in its URL query, so one page can hold every part:

    videospec render <id> -- node "${CLAUDE_SKILL_DIR}/capture.mjs" scene.html --scene storm --out {out} --width {width} --height {height} --fps {fps} --quality {quality}

## Prompts

Each prompt says which part, or which exact frame, it is about. Frame prompts come with an image of what the human was looking at, with their box drawn on it if they made one. Open it.

- Do what was asked, there, and leave the rest alone. A prompt on a high level applies to everything inside it.
- Render, look, then `videospec done <prompt> "what you changed"`, in one plain sentence. The human reads it in the UI.
- Prompts that touch different parts can be done in parallel.

**The spec stays the human's.** Edit it only when a prompt clearly contradicts it or clearly adds something it should have said. Then change as few words as you can, in their style, *before* changing the video, and run `videospec sync <prompt>` so they see the edit beside their prompt. A fix, a tweak or a matter of taste ("slower", "that rock looks odd") does not belong in the spec. Never add detail only because you decided it.

When the human edits the spec themselves they send it from the UI, and `wait` prints the changed lines. Build those. Run `videospec sync` whenever you have read the current spec another way.

`videospec final 1080` is the same as the render button. Leave it to the human unless they ask.
