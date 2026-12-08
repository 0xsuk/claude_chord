# claude_chord

A web interface that Claude uses as its output when teaching piano chords.

## What it does

- When asked to "play X chord", color the keys on the on-screen keyboard and play the sound at the same time
- For several chords (a progression), show all of them as a row of boxes and fill the chord being played in blue. Each chord's length is kept in beats (quarter-beat steps), and the box width is proportional to the beats
- When MIDI keyboard input is detected, show candidates for the chord being held, with probabilities
- Play a metronome at a given BPM. Record MIDI (together with pedal and metronome click times) so Claude or ChatGPT can read it
- Let the user play just by talking to ChatGPT Work (live voice) on a phone. ChatGPT's container calls a URL through ngrok with curl. There is also an MCP server for ChatGPT, but it is unused because of permission limits

That's all.

## What it does not do

- Meter (bar lines, 3/4 or 4/4 settings). Length is expressed only as "how many beats each chord lasts"
- Triplet-type lengths (2/3 beat etc.). Quarter-beat steps only
- Rhythm inside a single chord (strumming, comping patterns)
- Passing live MIDI content (which notes are played) to Claude as it happens
    - Claude or ChatGPT reads MIDI content only from recordings (`./chord rec`). Use them when the user asks for a recording
    - For connection checks, device names and the received event count are visible in `./chord status`
    - Between screens (PC and phone etc.), the held notes are shared (see "Chord detection from MIDI input" below). This does not reach Claude
- Showing scores or melodies of songs

## Language

- Reply to the user in the user's language
- The app's default language is English; Japanese is the other choice. See "i18n" below for how it is set

## Steps when asked to "play X"

1. Run `./chord "<chord name>"`. If the server is not running, it starts in the background automatically
2. Read `Tones:` and `Plays:` in the output (`構成音:` / `鳴らす音:` in Japanese; `LH` = left hand) and check yourself that they are the intended notes. If not, replay with options or by naming the notes
3. If the output says `Browser: not connected` (`ブラウザ: 未接続`), open it with `./chord open` and play again
4. If it says `Audio: not enabled yet` (`音声: まだ有効になっていない`), the page is open in a normal browser tab. `./chord open` opens a dedicated Chrome/Edge window with autoplay allowed (`--app` and `--autoplay-policy=no-user-gesture-required`, profile in `.run/chrome-profile`), so sound works from the start. Ask the user to close the normal tab and reopen with `./chord open`, or to press "Enable sound" / click once in that tab (if both are open, the sound plays twice)
5. Even if only a note name is said, like "A" or "A flat", this is about chords, so play it as a chord (A major etc.). Play a single note only when asked for "the note A" / "single note" (in Japanese, e.g. 「ラの音」「単音で」)
6. If there is an error, do not guess and play a different chord. Read the error and fix the notation, or check with the user

### Phrase-to-command table

| What was said | Command |
|---|---|
| Play Cmaj7 | `./chord "Cmaj7"` |
| Dm7 first inversion | `./chord "Dm7" --inv 1` |
| G7(b9,13) as drop 2 | `./chord "G7(b9,13)" --voicing drop2` |
| Shell voicing | `--voicing shell` (root + 3rd + 7th) |
| Left hand root and 5th, right hand the rest | `--voicing spread` |
| Stack in one hand from the bottom | `--voicing onehand` |
| As an arpeggio | `--arp` |
| Longer | `--dur 6` |
| Specify the voicing note by note | `./chord "F3 A3 C4 E4"` (C4 = middle C) |
| Play a progression (any number of chords) | `./chord prog "AbM7" "G7" "Cm7" "Eb7"` (default BPM 80; chords without beats get 2 beats = 1.5 s) |
| Different length per chord | `./chord prog "CM7:3" "Bm7:2" "Bbm7:1" "Am7:1/2"` (beats after the colon: `3` `1/2` `0.75` `1.5` etc., quarter-beat steps, 0.25–16) |
| Loop a progression, set tempo | `./chord prog "Dm7" "G7" "CM7" --bpm 100 --loop` |
| Make chords without beats 4 beats | `--beats 4` |
| Make the 3rd one half a beat | `./chord len 3 1/2` |
| Pause / resume | `./chord pause` / `./chord resume` |
| Go to the 3rd chord | `./chord jump 3` (when stopped, plays only that chord; when playing, continues from there) |
| Change the tempo | `./chord bpm 120` |
| Give me a quiz (guess the chord) | `./chord quiz` (random. `--level 1` triads, `2` sevenths etc. (default), `3` mixes in tensions) |
| Quiz with a chord you chose | `./chord "Am7" --quiz`; for a progression `./chord prog "Dm7" "G7" "CM7" --quiz` (the chord name appears in the command, so the answer leaks if the user can see the terminal) |
| Show the answer | `./chord reveal` (prints the answer and shows it on screen; same as the "Show answer" button) |
| Clear / stop everything | `./chord clear` (also clears the progression; same as the reset button in the browser) |
| Metronome at 100 | `./chord metro 100` (stop with `./chord metro off`) |
| Record 10 seconds | `./chord rec 10` (waits until done and prints the content. `--bpm 100` also starts the metronome) |
| Start / stop recording | `./chord rec start [sec]` / `./chord rec stop` |
| Look at the last recording | `./chord rec show [ID]` (latest by default. `--json` for raw data, `./chord rec list` for the list) |
| Switch language | `./chord lang ja` / `./chord lang en` (`./chord lang` prints the current one) |
| Download the piano samples | `./chord samples` (same as `npm run samples`) |
| Start / manage the remote entry for ChatGPT | `./chord remote start` / `url` / `stop` / `log [n]` / `prompt` (see the ChatGPT Work section) |

- Entry point: `./chord` on Linux and macOS, `chord.cmd` on Windows, `npm run chord -- <args>` anywhere. The examples here use `./chord`
- The progression state is visible in the `Progression:` line of `./chord status` (current chord in `[ ]`)
- Browser-side controls: click a box to go to that chord (when stopped, only that chord; when playing, continues from there), drag a box's right edge to change its length (snaps to quarter beats), the pause/play button and Space toggle, BPM slider (shown only for progressions)
- Boxes are laid out at 56px per beat (36px at phone width), wrapping to the next row when they don't fit the panel. The panel fits about 11 beats in total
- Basically 4 chords per row. When the beats are free (not bound by a song's beats), play with beats that fit 4 chords in one row. The default 2 beats per chord gives 8 beats for 4 chords, which fits
    - Do not use 4 beats per chord. That makes 16 beats for 4 chords, and from the 3rd chord they drop to the 2nd row
    - When beats have meaning, as with a song's chords, the song's beats take priority. Long progressions (a whole chorus etc.) may wrap
- Box text shrinks to fit the width, and becomes vertical if it still doesn't fit. Narrow boxes hide the beat count (shown on hover)
- Box borders are drawn inside with box-shadow (with border or negative margins, each box shifts by 1.5px and the edges leave the beat grid). While dragging, a quarter-beat grid is shown and the right edge snaps to it
- Progression timing is held by the server (`setTimeout`). The browser and CLI only send commands

- Quiz (`--quiz`)
    - On screen, the chord name becomes "?", and chord tones, degrees, warnings are not shown. Key colors and the key note names are shown (in Japanese mode, only ドレミ — English letter names (ABC) are hidden; "notes played" also shows only ドレミ). People who want to guess by ear alone can just not look at the screen
    - The CLI output also hides the answer (because the user can see the terminal). `./chord status` also shows "?"
    - Claude is the quizmaster. Claude chooses what to ask deliberately and knows the answer when asking. Do not pick by shuffling and end up "not knowing either"
    - If the chord name appears as-is in the command, the answer is visible, so pass it hidden with base64 (e.g. `./chord "$(echo RWI3 | base64 -d)" --quiz`). Same for progressions
    - Use `./chord quiz` (random) only when the user says random is fine
    - Claude does not write the chord name in its reply. Something like "Here it is. Tell me when you know." is enough
    - When the user answers, say only whether it is correct or not and stop. Explanations, comparison of chord tones, the role in a song, "want another question?" etc. only when asked
        - If correct, say "Correct." (in the user's language) and run `./chord reveal`
        - If wrong, say only "Wrong." Do not say the answer and do not run `./chord reveal`. Keep the quiz playing and let them answer again
        - Say the answer only when the user asks, e.g. "what is it?" / "I give up"
    - While "?" is shown it loops. A single chord is replayed every 4 beats (3 s at BPM 80), and a progression loops even without `--loop`. Revealing the answer stops it. The server does the playing
    - The quiz ends when the next `./chord` plays a new chord (add `--quiz` for the next question)

- To see only the interpretation (without playing): `./chord --dry "<chord name>"`
- Enharmonics are spelled as input. Pass spellings that fit the key (in Eb, `Eb`, not `D#`)
- Supported notation: `M7 maj7 △7 ^`, `m min mi -`, `dim o °`, `m7b5 m7-5 ø`, `aug + #5`, `sus sus2 sus4`, `6 m6 6/9 69`, `add9 add2 add11`, `9 11 13`, `b9 #9 #11 b13` (`-9 +9` also OK), parenthesized tensions `7(b9,13)`, `alt`, `omit3 no5`, `mM7 m(maj7)`, slash chords `C/E` `ConE`, full-width characters and `♯♭` also OK
- Customary omissions are applied. Dominant 11th omits the 3rd; dominant/major 13th omits the 11th. These appear as `Note:` lines in the output (`注意:` in Japanese), so mention them when explaining to a student

## Structure

```
chord                     CLI that Claude calls on Linux/macOS (runs src/cli/chord.ts with tsx)
chord.cmd                 The same entry point for Windows
src/cli/chord.ts          CLI main (commands, HELP text)
src/cli/remote.ts         `chord remote start|url|stop|log|prompt` (remote gateway + ngrok)
src/cli/samples.ts        `chord samples` (download piano samples into public/samples)
src/node/proc.ts          Cross-platform process handling (spawn, kill tree, find Chrome/Edge, open URL). No shell
src/node/lang.ts          Language for Node processes (env > settings.json > English)
src/core/i18n.ts          L(en, ja), msg / tr, language resolver (shared by Node and browser)
src/core/notes.ts         Note names, spelling, MIDI numbers
src/core/chord.ts         Chord name parser (chord name → chord tones with degrees)
src/core/voicing.ts       Voicing (chord tones → notes on the keyboard)
src/core/detect.ts        Chord detection from MIDI input (used in the browser)
src/core/request.ts       "Play" handling shared by CLI and server
src/core/take.ts          Turns a MIDI recording into text the AI reads
src/server/server.ts      Local server (127.0.0.1:5175, sends to browsers over SSE)
src/web/main.ts           Browser side (keyboard, playback with Tone.js, Web MIDI)
public/                   index.html, style.css, samples/ (piano samples)
src/mcp/server.ts         MCP server for ChatGPT (127.0.0.1:5180/mcp, just calls the existing server's REST API)
src/remote/gateway.ts     Entry for playing via curl from ChatGPT Work (127.0.0.1:5190, through the tunnel)
scripts/midi-check.sh     MIDI keyboard connection check (Linux only, ALSA)
scripts/tunnel.sh         Starts the MCP server and tunnel-client (install / setup / run / mcp)
.github/workflows/ci.yml  CI: typecheck, tests, and a server start on ubuntu / macos / windows
test/                     Tests
```

- The browser bundle `public/app.js` is built automatically with esbuild when the server starts
- After changing code, `./chord stop`, then the next `./chord ...` restarts it (and rebuilds). Reload the browser
- The port can be changed with `CLAUDE_CHORD_PORT`
- Piano samples are downloaded into `public/samples/` with `./chord samples` (`npm run samples`). Without them, they load directly from the web
- Process handling goes through `src/node/proc.ts` so it works on Linux, macOS and Windows. Do not add bash-only steps to the normal flow; start fixed programs with fixed arguments, no shell

## Platforms

- Linux, macOS, Windows (without WSL). Needs Node.js 22+ and Chrome or Edge (Web MIDI and autoplay)
- `./chord open` finds Chrome / Chromium / Edge in the usual places for each OS. `CLAUDE_CHORD_CHROME` overrides the browser path
- Developed and used on Linux (Ubuntu). macOS and Windows are not yet tested on real hardware; CI (`.github/workflows/ci.yml`) runs typecheck, tests and a server start on all three. Do not claim they are confirmed working
- `scripts/midi-check.sh` is Linux-only (ALSA). On macOS/Windows, check MIDI with `./chord status`
- `scripts/tunnel.sh` (MCP path) is bash

## i18n

- English is the default; Japanese is the other choice
- The language is set by: the EN / 日本語 tabs next to the title (remembered in the browser via localStorage, and also saved through the server to `~/.config/claude-chord/settings.json`), `./chord lang ja|en`, or env `CLAUDE_CHORD_LANG` (overrides the settings file). One switch changes the screen, the CLI output and the remote replies together
- Every user-visible string goes through `L(en, ja)` from `src/core/i18n.ts`. Text made in one process and shown in another (e.g. chord warnings made on the server and shown in each browser) is carried as a `Msg` (`msg(en, ja)`) and picked with `tr()`
- When adding a string, add both English and Japanese. Keep existing Japanese text verbatim
- Static text in `public/index.html` is English with the Japanese in a `data-ja` attribute
- In English the keys show letter names (C D E); in Japanese, fixed-do solfège (ドレミ)
- The ChatGPT prompt exists in both READMEs: `README.md` (English) and `README.ja.md` (Japanese). `./chord remote prompt` picks one by the current language

## Operation from ChatGPT (MCP + Secure MCP Tunnel)

Path: ChatGPT → OpenAI Secure MCP Tunnel → tunnel-client (this PC, outbound HTTPS only) → `src/mcp/server.ts` (127.0.0.1:5180/mcp) → REST API of the existing server (127.0.0.1:5175) → SSE → browser

- The MCP server is stateless Streamable HTTP (`enableJsonResponse`). Uses the official SDK `@modelcontextprotocol/sdk`
- Tools are only `play_chord` `play_progression` `play_notes` `stop` `get_status`. No shell execution or file operations are exposed. When adding, add only fixed operations needed for playing
- Playing timing is held by the existing server. From ChatGPT, send the note sequence and tempo together in one call (`play_notes` takes a list of note names; `asNotes: true` reads even a single "C4" as a note)
- Listens only on 127.0.0.1. No ports are opened. If the Origin header is not localhost, 403 (against DNS rebinding through a browser). tunnel-client sends no Origin
- Secrets (`CONTROL_PLANE_API_KEY` = Runtime API key, `CONTROL_PLANE_TUNNEL_ID`) go in `~/.config/claude-chord/tunnel.env` (chmod 600). Never in the repository, the `.run/` profile, or the frontend. The profile holds only the reference `env:CONTROL_PLANE_API_KEY`
- tunnel-client is installed into `.run/bin/` from the official GitHub release (`scripts/tunnel.sh install`, SHA256 verified). Version is `TUNNEL_CLIENT_VERSION` (default v0.0.21)
- Start: `scripts/tunnel.sh run` (starts the web app and MCP server in the background, runs tunnel-client in the foreground). Keep it running while using it from ChatGPT
- Check: locally, JSON-RPC to `/mcp` with `curl` (initialize → tools/list → tools/call). The tunnel at `http://127.0.0.1:5181/readyz` and `/ui`
- After changing MCP server code, stop the process in `.run/mcp.pid` and rerun `scripts/tunnel.sh run`. On the ChatGPT side the tool list is fixed at approval time, so changing tools requires updating (rescanning) the plugin
- Unconfirmed: whether custom MCP is available on the user's ChatGPT plan/workspace, and whether Live voice mode can call custom MCP tools. Don't assume; have the user try on a real device

## Operation from ChatGPT Work (live voice) (curl + ngrok)

Path: talk to the phone → ChatGPT Work → curl in the container → `https://<ngrok fixed domain>/p/<token>/...` → `src/remote/gateway.ts` (127.0.0.1:5190) → existing server → SSE → browser

- Start with `./chord remote start`. It prints the URL to call (`REMOTE_PLAY_URL`) and the screen link. ngrok uses the free account's fixed domain, so the URL doesn't change across restarts. Other subcommands: `./chord remote url`, `./chord remote stop` (stops the gateway and ngrok; the app keeps running), `./chord remote log [n]`, `./chord remote prompt`
- ngrok must be installed and logged in (`ngrok config add-authtoken ...`)
- Exposed are only `play` `quiz` `reveal` `check` `stop` `pause` `resume` `toggle` `jump` `bpm` `len` `status` `metro` `rec` `recstop` `take` (the same operations as the CLI), and the WebUI (`/p/<token>/ui/`)
    - `rec` returns immediately (so ChatGPT's curl isn't kept waiting). Read it with `take` when done
- The WebUI can be opened in a browser on another device by anyone with the link (PC stays on). `/p/<token>/ui/*` is relayed as-is to the existing server. Only the fixed `/api/*` POSTs the WebUI uses are allowed. Opening `/p/<token>` redirects to `ui/`
    - So it works under the relay, paths in `index.html` and `main.ts` are relative (`style.css`, `api/...`, `events`, `samples/`). Do not change them back to start with `/`
    - ngrok's free plan shows a warning page (ERR_NGROK_6024) the first time it's opened in a browser. Pressing "Visit Site" stops it from appearing again
    - The device that opened it also plays sound (each browser plays on its own)
- Replies during a quiz and `status` hide the answer. Only `reveal` gives the answer
- `play` takes exactly one of `chord=Am7`, `chords=Dm7,G7:4,CM7` (commas inside parentheses don't split), `notes=C4,D4,C4+E4+G4:2` (`+` for chords). `bpm` `beats` `loop=1` `voicing` `arp=1` `inv` `dur` `quiz=1` can be added. They contain `#`, so send with `curl -sG ... --data-urlencode`
- The token is in `~/.config/claude-chord/remote-token` (chmod 600, generated on first start). Never in the repository. The log (`.run/remote.jsonl`) masks the token
- Up to 60 requests per minute
- The prompt to paste into ChatGPT Work is between `<!-- prompt:start -->` and `<!-- prompt:end -->` in the README, inside a ```` fenced block (the URL goes on the `BASE=` line). English in `README.md`, Japanese in `README.ja.md`. `./chord remote prompt` fills it in and prints it. Keep the markers and the `BASE=` line in both files. When operations or rules change, update both prompts
- ChatGPT's container routes all outbound traffic through OpenAI's proxy (envoy). `trycloudflare.com` gets "Your request was blocked." (403) there (only robots.txt passes). ngrok, Dev Tunnels and zrok domains passed (as of 2026-11)
- Cloudflare quick tunnels add lines to robots.txt that Disallow Claude-User / ChatGPT-User, so Claude's URL-opening feature is also blocked

## Chord name notation (unified across the screen)

- However the input is written, display a unified notation rebuilt from the chord tones. Both the Claude side and the MIDI side go through `formatChordName` in `src/core/name.ts`
- The rules follow the common style of Japanese chord charts
    - `M7` `M9` `M13`, `m` `m7` `m9`, `mM7`, `m7(b5)`, `dim` `dim7`, `aug` `aug7` `augM7`
    - `sus4` `sus2` `7sus4`, `6` `m6` `6(9)`, `add9` `madd9`
    - Natural 9/11/13 with a 7th are absorbed into the number (`9` `11` `13`); the rest go in parentheses (`7(b9,13)` `M7(#11)`)
    - Omissions are `(omit3)` `(omit5)`; slash chords are `/E`
- On screen, `b` `#` are shown as `♭` `♯` (`pretty()`). CLI output stays ASCII
- The unified notation passes straight through the parser (round-trip is checked in tests). If you change the notation rules, pass `npm test`
- Server-side code changes don't take effect until restarted with `./chord stop` (`npm run build` is only the browser side)

## Chord playback spec

- Only one chord is handled at a time. Playing again clears the previous chord
- Default (close) voicing
    - The slash-chord bass, or otherwise the root, goes in the left hand in E2–D#3
    - The right hand stacks all chord tones from the root in degree order (1, 3, 5, 7, 9...). No inversion. Even with 4+ notes, keep the root in the right hand (so that adding a 7th or tensions to a triad is visible as is)
    - A single chord and the first chord of a progression are placed so that the right hand's center is around E4–F#4
- From the 2nd chord of a progression (`./chord prog`), the right hand's height is the octave with the smallest movement of each note from the previous chord's right hand (stacking unchanged, no inversion). A penalty applies when the average leaves G3–D5, so the range doesn't drift up or down (`stackNearest` in `voicing.ts`. Setting `allowInversion` to true also tries inversions, but it is not used now). Close voicing only
- Inversion `--inv n` stacks in one hand. Cannot be combined with a slash chord
- Chord names that can't be parsed are errors, returning where parsing failed

## Chord detection from MIDI input

- Received via the browser's Web MIDI API (Chrome/Edge). Chrome asks for MIDI permission the first time
- While the sustain pedal (CC64) is down, released keys count as held. All Notes Off (CC123/120) clears everything
- Pressing on-screen keys with mouse or touch is detected the same way
- Held notes (and pedal) are streamed to other screens too, so MIDI keyboard input on the PC can be seen on a screen opened on another device
    - The browser sends `POST /api/midi` (`{id, seq, notes, pedal}`) on every change, and the server forwards it to everyone except the sender as an SSE `midi` event. If they arrive out of order, the older `seq` is dropped
    - The server keeps only the current state in memory (to send to newly connected screens; cleared on disconnect). Not exposed in `status`, the CLI, or the ChatGPT entry
    - Receivers only display and detect. They don't play sound (it would lag through ngrok)
- How detection works
    - Candidates come from 12 roots × about 50 chord templates. Templates are `TEMPLATE_DEFS` in `src/core/detect.ts`. Chord tones come from the parser, so notation is defined in one place
    - Costs for missing notes (root 1.3, 5th 0.45, others 2.0), extra notes (2.3), lowest note not the root (inversion 0.35, bass outside the chord 0.9), number of chord tones, and rarity
    - Costs go through softmax (temperature 0.45) to become probabilities. Below 2% is not shown
- Higher probability is shown larger, bolder, with a longer bar. No gray shades
- If you change detection weights, always pass the detect tests in `npm test`

## Metronome and recording

- Metronome
    - Each browser plays it (every screen with audio enabled plays). The server holds only on/off and BPM and distributes them via the SSE `metro` event. Also controllable with the on-screen button and BPM field. The "BPM" button is tap tempo (from the 2nd tap, average of the last 6 intervals; resets after a 2-second gap)
    - Ticks are timed on the `performance.now()` clock and converted to AudioContext time to schedule (`scheduleClick` in `main.ts`). Ticks advance even when there is no sound
    - No accent (stronger beat 1). No meter (see "What it does not do")
- Recording
    - Each browser records. Web MIDI timestamps (`e.timeStamp`) and click times use the same clock, so offsets can be measured directly. The server distributes start and end via the SSE `rec` event
    - At the end each browser sends `POST /api/rec/upload`, and the server saves the one with the most notes to `recordings/<YYYYMMDD-HHMMSS>.json` (`recordings/` is git-ignored)
    - Recorded: note on/off (with velocity) and raw CC64 values. On-screen keys pressed with the mouse are not included
    - Max 300 seconds. While recording, the on-screen "record" button turns orange-red
- Reading (`formatTake` in `src/core/take.ts`)
    - Time, beat position (the first click is 1.00; linearly interpolated between clicks so it fits even if the tempo changes), offset in ms from the nearest quarter beat, note, velocity, held length, pedal down/up
    - Notes pressed within 60ms are grouped as one chord, with each note's delay and a guessed chord name
    - When telling the user, don't just list numbers; say what is early or late. The beat interpretation (where beat 1 is) is a guess, so say so

- MIDI playback (screen)
    - The tall → button on the right edge of the main screen slides horizontally to the playback screen (header and keyboard don't move). ← or Esc goes back
    - Choosing a recording from the list shows the player. Play/pause (Space), back/forward 2 seconds (← →), seek bar, speed 0.5 / 0.75 / 1
    - Notes fall from the top, and when they hit the top edge of the keyboard the key turns orange-red and sounds (pedal is reproduced too). Drawn on a canvas; x positions are matched by measuring the actual key elements (`measureKeys`)
    - The "Pedal" button at top right only toggles the display. When on, note length includes what the pedal sustained (if the pedal is down at release, until the pedal is released or the same note is played again). When off, the length the key was held. The sound is the same either way
    - Vertical lines are C positions, dotted lines are metronome clicks, the black band at the left edge is while the pedal is down. Notes are labeled with note names (ドレミ in Japanese). No chord names
    - Colors follow the rules: orange-red on white. No dark backgrounds or gradients from reference images
    - Claude's blue is not shown on the keyboard in the playback screen
    - Playback is only in that browser. Not streamed to other screens

## MIDI keyboard connection check

When told a MIDI keyboard has been plugged in, Claude checks it itself and fixes what it can.

- On Linux (ALSA)
    - USB MIDI is not something you mount. When plugged in, the kernel's `snd_usb_audio` recognizes it and it appears as an ALSA port
    - Order of checks
        1. `scripts/midi-check.sh` checks USB recognition, driver, ALSA ports, permissions
        2. If all OK, run `scripts/midi-check.sh --listen 10` and meanwhile have the user touch keys and pedal. Check that Note on and CC64 arrive
        3. Once the OS side is OK, check the browser side (below)
    - When something is wrong
        - Not on USB: suspect the cable (many are charge-only), hub, the device's power or USB mode setting. Also look at the tail of `dmesg`
        - Driver not loaded: `sudo modprobe snd-usb-audio`
        - No permission: `sudo usermod -aG audio $USER`, then log in again
- On macOS / Windows, `scripts/midi-check.sh` does not apply. Go straight to the browser check
- Browser side (all OSes): in `./chord status`, the device name appears under `MIDI inputs (seen by the browser)`, and `MIDI events received` increases when the user plays (updated every 3 seconds)
    - Not visible in the browser: is it Chrome/Edge, is it opened on `localhost`, is MIDI permission granted for the site. If plugged in after the browser was opened, reload
    - The device name appears in the browser but the event count doesn't increase: first check whether events arrive at the OS level (`--listen` on Linux). If they do, fully quit Chrome and reopen
- Claude does not run commands needing sudo on its own. Write what will be run and why, and have the user type `! sudo ...`
- After fixing, confirm again with `scripts/midi-check.sh --listen` (Linux) and `./chord status` before finishing

## Design

- Black text on a white background. Keep it simple
- Colors are white and black, with only two accent colors
    - Keys played by Claude: blue `#0038ff`
    - Keys held on MIDI: orange-red `#ff3d00`
    - When both: top half blue, bottom half orange-red
- Avoid the overuse of in-between colors Claude tends toward. No gray scales, pale pastels, or purple gradients
- Also avoid shadows, rounded corners, gradients, and emoji icons. Rules are black 1.5px
- Fonts are IBM Plex Sans JP and IBM Plex Mono
- Reference: Anthropic's `frontend-design` skill (for avoiding an AI-looking design)
    - https://claude.com/resources/articles/improving-frontend-design-through-skills
    - However, that skill also recommends putting gradients or patterns in the background. That is not adopted. White-based simplicity comes first

## Checks after changes

- Pass `npm test` (parser, voicing, detection; 100+ cases) and `npm run typecheck`
- If you change the screen, look at it in a real browser. When taking screenshots with headless Chrome, use `waitUntil: "load"` because SSE keeps the connection open
- To allow Web MIDI in headless Chrome, grant both `midi` and `midi-sysex`
- In this environment's Chrome, ALSA virtual MIDI ports appeared in the list but no events arrived. To test MIDI receive handling, feed raw bytes with `window.__feedMidi([0x90, 60, 100])` on the page. For real-device checks, have the user play
- If you add user-visible text, add both languages (see "i18n") and check the screen in both

## Rules Claude follows

- Reply to the user in the user's language
- Do not output melodies, lyrics, or signature accompaniment phrases of copyrighted songs. Chord progressions and theory explanations are fine
- When answering a song's chord progression from memory, say that the memory is vague. Do not write unverified information as if it were certain
- If a source could not be read, say it could not be read. If you inferred from fragments, say it is an inference
- When a song's chords are not settled (they differ between transcription sites, there are easy and closer-to-original versions, etc.), do not pick one and play it on your own. List multiple candidates with each source and the differences, and consult the user on which to play before playing
