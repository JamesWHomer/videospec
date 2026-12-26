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
4. **Sort it, before anything else.** `videospec status` lists the ids. Specs come in any shape, and often some of it is not filmed but says something about the video: an overview, a style, a setting, sound. Mark those sections: `videospec direction <id> <id>...`, or `videospec direction none` if all of it is filmed. Until you do, the human sees no timeline. Direction applies to the part it sits in and everything inside that. Do this again when a spec edit adds sections. If the human says you sorted something wrong, `direction off <id>`.
5. If parts are already built, only build what is missing or out of date.

If you cannot run things in the background, open the server in another terminal and run `wait` whenever you have nothing left to build.

## Build

Decide the look, the shared assets and the tools first, quickly. Then build parts, in parallel where they are independent. Use subagents if you have them: give each one the spec, the shared files, its part's id and the render command. Only you run `wait`.

For each part:

- `videospec building <id> "what you are doing"` so the human sees it in the UI.
- Write whatever makes the part, next to the spec.
- `videospec render <id> -- <command>`. The command must write a video to `{out}` and respect `{width}` `{height}` `{fps}`. `{quality}` is `preview` or `final`. Make it able to do one frame alone and pass it `{frame}`: that is `all`, or a frame number counted from 0, and then `{out}` is a `.png`. Without it, the human waits for the whole part to see one frame at full quality. If one frame takes more than a few seconds, show it as it sharpens: each time it prints a line `look <image>` (.jpg or .png), the UI shows that picture until the next one or the finished frame. Quote the placeholders in PowerShell.
- **Look at the contact sheet it prints.** Even a rough one shows framing, timing and what is broken. Fix what is wrong before moving on. The human should be critiquing taste, not catching mistakes.

A part that takes a while comes back rough first, small and with few frames a second, so there is soon something to watch. From there videospec renders it again and again by itself, each time better, whenever nothing more urgent waits: the part the human is looking at first, then the roughest. So do not make quality levels of your own, and do not wait for the best one. Go on with the next part. Changing a part starts it at rough again.

- `{width}`, `{height}` and `{fps}` already differ per pass. If samples or effects are what makes it slow, ask for `{pass}` too and spend less early on: 1 is rough (seconds, not minutes, for the whole part), 2 and 3 are drafts, 4 has to have the full look.
- For 3D scenes, `{live}` makes the review page quick. The human can pause and fly through the picture, see any area they box large and sharp, and watch the frame they paused on get as good as a finished one. It is `0` for a normal render. Otherwise it is a port on 127.0.0.1: connect to it, read the scene once, and draw what the lines of JSON you get ask for, until it hangs up. Send each picture as a line of JSON with `"width"`, `"height"` and `"bytes"`, then RGBA from the top row down.
  - First line `{"crop": [x, y, width, height]}`: show frame `{frame}` at `{width}` by `{height}`. `crop` is the part of the shot to fill the picture with, from 0 to 1 and the top left. Add samples up and send a picture every quarter second or so, up to `"samples"` a pixel if the line has it. Later lines `{"camera": [16 numbers]}` say where the camera went: camera to world, column by column, looking along -z. `{"frame": n}` asks for another moment, from its own camera. With each picture also send `"frame"`, `"samples"`, `"of"` (how many it goes up to), the `"camera"` it was drawn from, `"lens"` (its focal length divided by the width of the picture), `"up"` (the world's up) and `"depth": {"width", "height"}`, and after the RGBA the distance along the view as 16 bit floats. The page shows every picture from where its camera is by then, so on the move draw about 1.2 times as wide a view, with `lens` to match. Aim for 15 pictures a second or more.
  - First line `{"play": "rough"}` or `{"play": "good"}`, when the command also has `{pass}`: this takes the place of passes 1 to 3. Answer `{"frames": how many, "sound": file or null, "width": 0, "height": 0, "bytes": 0}`. Then `{"draw": [frames]}` lists what to draw, the most wanted first, and a later list replaces it because the human moved on. Send each as `{"frame", "width", "height", "bytes"}` at `{width}` by `{height}`. `rough` is for timing and framing: leave out what a game would, draw it smaller and enlarge it, and aim for three pictures a second or more. `good` has the right light and shapes, without motion blur or anything else slow. Keep one render open and move time on in it: starting a render for each frame is often most of the time.
- The human drags a box over the picture to see that area large. If one frame takes more than a few seconds and the command has no `{live}`, ask for `{box}` too: `all`, or `x0,y0,x1,y1` from 0 to 1 and the top left. Then draw only that area of `{frame}`, to fill `{width}` by `{height}`. Without it they wait for the whole frame, and see a piece of it enlarged. It is their click, so it goes before everything else, and all other renders stand still for it.
- The human may want to see a frame at full quality without motion blur, focus blur, smoke or the colour grade. If the command can leave such things out, say so with `videospec render <id> --can-hide "motion=Motion blur,focus=Focus blur" -- <command>` (the same with `use`) and ask for `{off}`: the names they switched off, like `motion,focus`, or `none`. They get a button for each. Only single pictures are drawn without; a video always gets `none`. They can also ask for a grid of up to 80 neighbouring frames, which are drawn one after another, so a command that already has a finished frame should hand that over at once.
- If a command draws frame by frame and that is slow, let it keep its frames in a folder named after what it draws, the pass and the size. A render that was stopped then goes on where it was.
- Print `settings Samples: 16` and the like, one line for each thing that decides how good it looks or that is switched off in early passes. The human presses I to see them for the frame on screen.
- Print progress, `12/96` or `40%`. The UI makes the time left from it, and calls a render stuck when it says nothing for minutes.
- Videospec decides what may render when. Do not start heavy work beside it, a test picture for example: `videospec run -- <command>` puts it in the same queue. What must run outside it, on another machine or for hours, belongs in the human's list too: call `videospec outside <key> --title "Full HD render" --done 895 --of 2952 --left 7300` every few seconds (`help` has the rest, two minutes of silence drop it). It prints `hold` while the human waits for something: let go of the graphics card until it prints `go`, and say `--state paused` meanwhile. If the human wants the computer for something else, such as a game, `videospec limit 50` keeps rendering to that share of the graphics card (100 is all of it) and `videospec pause` holds it. They can do both in the UI too. Only undo what they set when they say so.

The command is kept. The full quality render runs the same command again at the size and frame rate the human picks, without you. So:

- Animate by time, not by frame count, and seed anything random, so every size and frame rate gives the same motion.
- Never hard-code a size or a frame rate. Spend more on samples and detail when `{quality}` is `final`, and keep `preview` fast.

Pick the level to render at yourself. One clip covers its part and everything inside it, and clips are joined with straight cuts in spec order, so anything that has to flow without a cut belongs in one clip. If a clip covers several smaller parts, say when each starts with `--mark child=seconds`, so the human can jump to them.

`videospec render all` runs every kept command again, for when a shared asset changed. `videospec use <id> <file>` takes a finished file instead of a command, for footage or a generator that cannot repeat itself. `videospec use <id> <file> -- <command>` plays the file and draws single frames, enlarged areas and the full quality video with the command. So give the command whenever there is one: without it, what the human enlarges is only as good as the file. Add `--rough` when the file is not the final look yet, and the app says so.

A clip goes out of date when its words change, or the direction above it does. Render again what the change really affects, and `videospec ok <id>...` what is still right as it is.

The human can pause all rendering. If a render seems stuck, look at `status` before you stop it.

Do not stop after one part to ask if it is good. Build the whole spec, then keep `wait` running.

## Sound

If the spec asks for sound, or the video is clearly poorer without it, make it. Order matters:

1. **Voice first.** Make the lines, then time the picture to them.
2. **Effects with the picture.** You animated it, so you know the moment everything happens. Put them in the clip's own sound.
3. **Music and ambience last**, once the cut has settled, at the length of the part they play under. If the spec wants the picture cut to the music, make the music first.

`videospec audio <id> <file>` lays a sound under a part, at any level, across the cuts inside it (`audio <file>` is the whole video). On a line of direction such as "Music: slow piano" it plays under whatever that line applies to, and the human can then prompt on that line. One sound per part: mix layers into one file yourself. When a later change to the cut makes a sound the wrong length, `status` says it is out of date.

You cannot hear it. Read the loudness, the length and the waveform picture that `audio` and `render` print, and check that effects land where they should. Keep music well under voice and effects. Taste is the human's: for music, make two or three real alternatives and pass them all, `audio <id> a.wav b.wav c.wav`. They pick in the UI, and `status` says which.

Simple sounds can be code. For the rest use a generator. They change fast, so look up what is best now instead of trusting memory. Read its licence, and tell the human about any limit on how they can use the result.

## Tools

Use whatever you decide fits the spec best. You are not limited to what is installed: with the human's permission you can install any software. Say what it is, why it fits best and how big it is, and wait for their yes before installing. Build what does not depend on the answer meanwhile.

`capture.mjs`, beside this file, turns any web page into frame-exact video using the Chrome or Edge already installed. The page sets `window.duration` (seconds) and `window.renderAt = (t) => canvas`. For sound on the same clock, it can also set `window.renderSound = (audio) => {}` and build it on that `OfflineAudioContext`, from oscillators or from samples it fetches and decodes. Any extra flag reaches the page in its URL query, so one page can hold every part:

    videospec render <id> -- node "${CLAUDE_SKILL_DIR}/capture.mjs" scene.html --scene storm --out {out} --width {width} --height {height} --fps {fps} --quality {quality} --frame {frame}

## Prompts

Each prompt says which part, exact frame or stretch of time it is about. Frames and stretches come with an image of what the human was looking at, with their box drawn on it if they made one. Open it.

- Do what was asked, there, and leave the rest alone. A prompt on a high level applies to everything inside it.
- The human sees where each prompt stands: ○ pending, 👀 read, a yellow ? while you ask something, 🛠️ being worked on, 🎬 rendering, ✅ done. Keep that true. `wait` handing it over changes nothing: once you have read them, run `videospec read <prompt>...`. Run `videospec on <prompt>` only at the moment you or a subagent really begins on it. From then on a `videospec render` of its part shows as rendering by itself. If something outside of the app draws it, say `videospec rendering <prompt>`, or give `outside` the `--part` it is at. If the result needs more work, `on` again.
- Render, look, then `videospec done <prompt> "what you changed"`, in one plain sentence. That ticks it off, and the human reads it in the UI.
- Prompts that touch different parts can be done in parallel.
- **Ask only when something is really unclear and the wrong guess would cost much**, such as an hour of rendering. Otherwise decide yourself, and say in `done` what you chose. `videospec ask <prompt> "Which lamp do you mean?" --choices "The floor lamp|The one on the table"` puts the question on the prompt, where the human answers it. One short question in plain words, with choices if you can name them. It stops nothing: go on with everything else, and never wait for the answer. It comes through `wait` with the prompt, your question and their words, and then the prompt goes through read, on and done as usual. Ask again if it is still unclear. `status` lists what is not answered or not read yet. Subagents may ask too, but the answers come to you, so pass them on.

**The spec stays the human's.** Edit it only when a prompt clearly contradicts it or clearly adds something it should have said. Then change as few words as you can, in their style, *before* changing the video, and run `videospec sync <prompt>` so they see the edit with their prompt. A fix, a tweak or a matter of taste ("slower", "that rock looks odd") does not belong in the spec. Never add detail only because you decided it.

When the human edits the spec themselves they send it from the UI, and `wait` prints the changed lines, with an id for each part they touched (e1, e2...). Build those, and use `read`, `ask`, `on` and `done` on these ids like on a prompt. `status` also shows what they are still typing: leave that until they send it. Run `videospec sync` whenever you have read the current spec another way.

`videospec final 1080` is the same as the render button, and `help` lists its options. Leave it to the human unless they ask.
