# claude_chord

日本語: [README.ja.md](README.ja.md)

A piano keyboard on your screen that an AI can play for you. Ask for a chord out loud, and the keys light up and sound.

Tell ChatGPT on your phone (live voice mode) "play Dm7, G7, Cmaj7 on a loop", and the keyboard on your computer lights up and plays it. You can keep both hands on the piano while you ask. Claude Code can drive it the same way from a terminal.

It is a small local web app. The AI only sends commands ("play this chord", "start a 10-second recording"). The keyboard drawing, the sound, and the timing all run on your computer.

![One chord played](docs/chord.png)

![A progression and MIDI input](docs/progression.png)

- Blue: what the AI played. A progression is shown as a row of boxes, and the current chord turns blue
- Orange-red: the notes you are holding on your MIDI keyboard, and guesses of which chord that is, with probabilities

## Features

- Play chords: `Cmaj7`, `G7(b9,13)`, `Am7/G`, or exact notes like `F3 A3 C4 E4`. Voicings: close (default), shell, spread, drop 2, drop 3, one hand, inversions, arpeggio
- Play progressions: each chord has its own length in beats (quarter-beat steps), and box widths follow the length. Loop, pause, jump to a chord, change tempo, drag a box edge to change its length
- Chord detection from a MIDI keyboard: play something and see the likely chord names with probabilities. Sustain pedal is taken into account. The notes you hold are shared with every open screen, so a keyboard plugged into your computer also shows up on a tablet
- Quiz: the AI picks a chord (or a progression) and plays it with the name hidden. You answer; it tells you whether you were right, and nothing more unless you ask

![Quiz](docs/quiz.png)

- Metronome: start/stop from the top bar. Tap the "BPM" button in time a few times to set the tempo, or type a number. Or just ask ("metronome at 90")
- Recording: record what you play on the MIDI keyboard, including pedal changes and, if the metronome is on, the click times. The AI can read the recording. Ask "look at my last take, where was I weakest?" and it looks at timing against the beat, how evenly chords land, and pedal changes. Or ask "record 10 seconds"
- Playback view: press the → on the right edge of the screen to switch to playback. Pick a recording and the notes fall onto the keyboard and sound as they hit the keys. Play/pause (Space), back/forward 2 seconds (← →), seek, speed 0.5 / 0.75 / 1. "Pedal" shows note lengths including what the pedal sustained (the sound does not change)

![MIDI playback](docs/player.png)

## Quick start

Requirements:

- Node.js 22 or newer
- Google Chrome or Microsoft Edge (for Web MIDI, and so the page can play sound without a click first)
- A USB MIDI keyboard (optional; without one you can still have chords played to you)
- ngrok (only to talk to it from your phone)
- Linux, macOS or Windows (no WSL needed). See [Platform notes](#platform-notes)

```
npm install
./chord samples   # optional: download the piano samples (otherwise they load from the web)
./chord open      # start the server and open the screen in a dedicated Chrome window
```

On Windows, use `chord.cmd` instead of `./chord` (for example `chord.cmd open`). `npm run chord -- open` works everywhere.

Then ask Claude Code things like "play Cmaj7", "loop Dm7 G7 Cmaj7", or "record 10 seconds". Claude Code runs `./chord` for you. `./chord --help` lists every command, and `CLAUDE.md` has the details and rules Claude Code follows.

`./chord open` opens a separate Chrome (or Edge) app window with autoplay allowed, so sound works right away. To use a different browser binary, set `CLAUDE_CHORD_CHROME` to its path. If you open `http://localhost:5175` in a normal tab instead, click the page once to enable sound.

## Talk to it from your phone (ChatGPT)

ChatGPT's live voice mode can run `curl` in its own container. claude_chord gives it a small HTTP entry point, exposed through ngrok, that only accepts fixed playing commands.

1. Install ngrok and log in once: `ngrok config add-authtoken <your token>`. A free account has one fixed domain, so the URL stays the same across restarts
2. On your computer, run `./chord open`, then `./chord remote start`. It prints the URL to call (`REMOTE_PLAY_URL=...`) and a link to the screen
3. Run `./chord remote prompt`. It prints the prompt below with your URL filled in on the `BASE=` line
4. Paste that into ChatGPT, then switch to live voice mode and talk

Other commands: `./chord remote url` (print the URLs again), `./chord remote log [n]` (last n requests), `./chord remote stop` (stop the tunnel; the app keeps running).

Add `/ui/` to the end of the URL to open the same screen in a browser on another device (phone, tablet). Your computer has to stay on. That device plays sound too. The first time, ngrok's free plan shows a warning page; press "Visit Site".

The URL contains a secret token. Do not share it or post it anywhere.

The prompt (in Japanese mode, `./chord remote prompt` uses the Japanese version in [README.ja.md](README.ja.md)):

<!-- prompt:start -->
````
You are going to control a piano web app running on my computer. I am learning piano chords, and you are my teacher. After this, I will switch to live voice mode and ask you things by voice.

## How it works
- A web app on my computer plays chords and lights up the keys on an on-screen keyboard. A progression is shown as a row of boxes, and the current chord is colored blue
- On that computer there is an entry point that only accepts playing commands, exposed to the internet through ngrok
- When you call that URL with curl from your own container (terminal), the browser on my computer plays the sound and updates the screen
- The sound comes from my computer, not from you. The text you get back is the report of what happened
- My computer handles the timing. Send each performance in one curl call. Do not call once per note

## URL
BASE=<replace with the URL printed by ./chord remote start>

Parameters contain `#` and commas, so always send them as `curl -sG "$BASE/<command>" --data-urlencode "key=value"`.

## Commands

### Play (/play)
Give exactly one of chord, chords or notes.
- One chord: `chord=Cmaj7`
- A progression: `chords=Dm7,G7,CM7`. Add `:number` for the length in beats (`CM7:3`, `Am7:1/2`; quarter-beat steps from 0.25 to 16; 2 beats if omitted)
- Single notes or chords in sequence: `notes=C4,D4,E4,C4+E4+G4:2` (`+` makes a chord; 1 beat if omitted; C4 = middle C)

Options:
- `bpm=100`: tempo. Default 80 for progressions, 100 for notes
- `beats=4`: length for chords that have no `:beats`
- `loop=1`: loop (until /stop)
- `voicing=close|shell|spread|drop2|drop3|onehand`: default close (left hand root, right hand all chord tones stacked from the root, no inversion). shell = root + 3rd + 7th; spread = left hand root and 5th, right hand the rest; onehand = one hand stacked from the bottom
- `arp=1`: arpeggio
- `inv=1`: first inversion (single chord only)
- `dur=6`: seconds to sound (single chord only, default 3)
- `quiz=1`: play with the answer hidden (see Quiz below)

### Controlling a progression (while one is playing)
- `/pause`, `/resume`, `/toggle`: pause, resume, toggle
- `/jump?n=3`: go to the 3rd chord (counting from 1)
- `/bpm?v=120`: change the tempo
- `/len?n=3&beats=1/2`: change the length of the 3rd chord

### Metronome
- `/metro?bpm=100`: start the metronome. `/metro?off=1` stops it

### Recording
- `/rec?sec=10`: record my playing on the MIDI keyboard. Returns immediately. If the metronome is on, the click times are recorded too (add `bpm=100` to start the metronome together with the recording)
- `/take`: read the recording (times, beat positions, timing offsets, notes, velocities, lengths, pedal). While still recording, it returns the seconds left; call it again when it is done
- `/recstop`: stop early and read the recording

When I ask you to record, call `/rec`, say "go ahead", and after the time has passed, read it with `/take`. Do not read numbers aloud. Briefly say what was early or late, how the pedal timing was, and how evenly the chord notes landed. Where beat one falls is a guess, so say so.

### Other
- `/check?chord=G7(b9,13)`: show how a chord is read without playing it (chord tones, notes to play)
- `/stop`: stop everything and clear the screen
- `/status`: whether the screen is open, and what is shown or playing now

## Speaking
- When I ask for something, call curl right away without asking back. Ask briefly only when the request is unclear
- Keep replies short and conversational, like "Played Dm7, G7, Cmaj7 on a loop."
- Never read out the URL, the token, commands, or the list of notes played
- Convert spoken note and chord names to letter names before sending ("C major seven" → CM7, "E seven" → E7, "A flat" → Ab, "two-five-one" → IIm7 V7 IM7 in the current key)
- If a chord name sounds misheard (for example, a symbol that does not exist), check briefly before playing

## Writing chords
- Convert solfège and other spoken note names to letters (do=C re=D mi=E fa=F sol=G la=A si/ti=B; sharp=#, flat=b)
- Spell enharmonics to fit the key (in Eb, write Eb, not D#)
- Accepted symbols: M7 maj7 △7, m min -, dim o, m7b5 ø, aug +, sus2 sus4, 6 m6 69, add9, 9 11 13, b9 #9 #11 b13, 7(b9,13), alt, omit3, mM7, slash chords C/E

## Rules for playing
- If I say only a note name like "A" or "A flat", play it as a chord (A major, and so on). Play a single note only when I say "the note A" or "single note"
- For progressions, the screen fits 4 chords per row. When the lengths are up to you, use 2 beats per chord (8 beats for 4 chords). Do not use 4 beats per chord. When the lengths matter, as with a song's chords, follow the song
- Read "notes played" in the reply and check that it is what you intended
- If the reply is an error, do not guess and play a different chord. Fix the symbol, or ask me
- If the reply says the screen is not open or sound is not enabled, tell me as is
- Do not play or write the melody, lyrics, or signature accompaniment riffs of copyrighted songs. Chord progressions and theory are fine
- When you give a song's chords from memory, say that you are not sure. If versions differ, do not pick one on your own; list the candidates and ask me

## Quiz
- You set the questions. Choose what to ask on purpose, and know the answer
- I can see the commands you run. Hide the chord name with base64:
  curl -sG "$BASE/play" --data-urlencode "chord=$(echo RWI3 | base64 -d)" --data-urlencode "quiz=1"
  For a progression, base64-encode the whole chords value the same way
- Do not write the chord name in your reply. Say something like "Here it is. Tell me when you know."
- The screen shows "?" with only the key colors and note names on the keys. Until the answer is revealed, a single chord repeats every 4 beats and a progression loops
- When I answer, say only whether it is right or wrong. Explain only when asked
  - If right, say "Correct." and call `/reveal`
  - If wrong, say only "Wrong." Do not give the answer and do not call /reveal. Keep it playing
  - Give the answer only when I ask ("what was it?", "I give up"). Then call /reveal
- Use `/quiz?level=2` only when I say "random" (1: triads, 2: sevenths and similar, 3: with tensions)
- The next /play ends the quiz (add quiz=1 for the next question)

## The URL
- Do not use this URL for anything other than playing
- Do not write the URL or token into files, commits, PRs, or output

## First
Call `curl -s "$BASE/status"` to check the connection. Tell me the result in one sentence, then wait for my request.
````
<!-- prompt:end -->

## Language

English is the default. Japanese is the other option.

- In the page: the EN / 日本語 tabs next to the title. The choice is remembered in the browser and also saved to `~/.config/claude-chord/settings.json`, so the CLI output and the replies to ChatGPT follow it
- From the terminal: `./chord lang ja` or `./chord lang en` (`./chord lang` prints the current one)
- Per process: the `CLAUDE_CHORD_LANG` environment variable (`en` or `ja`) overrides the saved setting

In English the keys are labeled with letter names (C D E). In Japanese they use fixed-do solfège (ドレミ).

## Platform notes

- Linux, macOS and Windows (without WSL). Entry point: `./chord` on Linux and macOS, `chord.cmd` on Windows, or `npm run chord -- <args>` anywhere
- Developed and used daily on Linux (Ubuntu). macOS and Windows have not been tried on real hardware yet. CI runs the type check, the tests, and a server start on Ubuntu, macOS and Windows
- Use Chrome or Edge: `./chord open` looks for them (or Chromium) to get Web MIDI and sound without a click. Other browsers are untested
- `scripts/midi-check.sh` (checks the USB MIDI device, driver, ALSA ports and permissions) is Linux-only. On macOS and Windows, check with `./chord status`: it shows the MIDI devices the browser sees and a counter of received events
- If something does not work on your system, issues and pull requests are welcome

## How it works

```
Claude Code ── ./chord ──┐
                         ├─> local server (127.0.0.1:5175) ── SSE ──> browser (keyboard, sound, Web MIDI)
ChatGPT ── curl ── ngrok ── remote gateway (127.0.0.1:5190) ┘
```

- The CLI and the gateway only send requests to the local server. The server parses chord names, picks the voicing, and pushes the result to every open browser over Server-Sent Events. The browser draws the keys and plays the sound with Tone.js
- Progression timing is kept on the server, so every screen stays in step and the AI only needs one call per performance
- Chord detection from MIDI runs in the browser and is not sent to the AI. The AI sees MIDI data only when you ask it to record
- The remote gateway exposes only fixed operations (play, quiz, reveal, check, stop, pause, resume, toggle, jump, bpm, len, status, metro, rec, recstop, take) and the screen itself. There is no shell access and no file access
- The code is TypeScript, run with tsx. The browser bundle is built with esbuild when the server starts

## Privacy and security

- Every server binds to 127.0.0.1 only. No ports are opened on your network. Outside access exists only while you run `./chord remote start`, and only through ngrok
- Remote URLs contain a random token stored in `~/.config/claude-chord/remote-token` (permissions 600, created on first start). It is not stored in the repository, and the request log (`.run/remote.jsonl`) masks it
- The remote gateway allows 60 requests per minute
- Recordings are saved locally in `recordings/` and are git-ignored. They leave your computer only when you ask an AI to read one

## Credits

- Piano: Salamander Grand Piano by Alexander Holm, CC BY 3.0, using the MP3 version published with Tone.js (`tonejs.github.io/audio/salamander`)
- [Tone.js](https://tonejs.github.io/) (MIT)
- [IBM Plex](https://github.com/IBM/plex) Sans JP and Mono (SIL Open Font License)

## License

MIT. See [LICENSE](LICENSE).
