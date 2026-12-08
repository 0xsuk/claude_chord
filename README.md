# claude_chord

[日本語](README.ja.md)

**An on-screen piano keyboard that an AI plays for you.** Ask Claude Code (or, hands-free, ChatGPT's voice conversation) to "play Cmaj7", and the keys light up and you hear it.

![A chord played on the keyboard](docs/progression.png)

## What it does

- **Plays chords and progressions** you ask for, with voicings, inversions and loops
- **Names the chord you are playing** on a MIDI keyboard, with probabilities
- **Quizzes you**: plays a chord with the name hidden, you guess
- **Metronome** with tap tempo
- **Records your playing** so the AI can tell you where your timing or pedaling was off
- **Plays recordings back** as notes falling onto the keyboard

Everything runs on your computer. The AI only sends commands.

## Get started

**Easiest way:** open [Claude Code](https://claude.com/claude-code), paste `https://github.com/0xsuk/claude_chord`, and say "set this up for me". It does the steps below.

To do it yourself: you need [Node.js](https://nodejs.org/) 22+ and Google Chrome (or Microsoft Edge). Works on Linux, macOS and Windows.

```sh
git clone https://github.com/0xsuk/claude_chord
cd claude_chord
npm install
./chord open
```

On Windows, type `chord.cmd` instead of `./chord`.

A keyboard opens in its own window. Now open [Claude Code](https://claude.com/claude-code) in this folder and ask:

> play Cmaj7

That's it. A MIDI keyboard is optional: plug it in by USB and the screen shows what you play.

## Things to ask

| Say | What happens |
|---|---|
| play Cmaj7 | lights up and plays the chord |
| play Dm7 G7 Cmaj7 on a loop | plays a progression, one box per chord |
| play G7(b9,13) as drop 2 | same chord, different voicing |
| give me a quiz | plays a chord with the name hidden; answer and it tells you right or wrong |
| metronome at 90 | starts a click |
| record 10 seconds | records your MIDI keyboard |
| look at my recording. Where was I off? | reads the recording: timing against the beat, how evenly chords land, pedal changes |

You can also click on the screen: tap the **BPM** button on the beat to set the tempo, press **Record**, or press **→** on the right edge to open the playback view.

| Quiz | Playback |
|---|---|
| ![Quiz](docs/quiz.png) | ![Playback](docs/player.png) |

## Hands-free: talk to it while you play (ChatGPT)

When your hands are on the piano, you don't want to press a key every time you ask for something. Claude Code's voice input needs a key press per message, and Claude's real-time voice conversation can't call this app. ChatGPT Work's live voice conversation can: it listens continuously (no Enter), and it can run `curl` to call a URL.

ChatGPT runs in OpenAI's cloud, so it can't reach `localhost` on your computer. That is what [ngrok](https://ngrok.com/) (free) is for: it gives the app a public URL that ChatGPT can call. Only a small entry point is exposed, which accepts fixed playing commands and needs a secret token.

```
Claude Code ── ./chord ─────────────────────────┐
                                                ├─> app on your computer ──> keyboard and sound
ChatGPT (voice) ── curl ── ngrok ── entry point ┘
```

1. Install ngrok and log in once: `ngrok config add-authtoken <your token>`
2. Run `./chord remote start`
3. Run `./chord remote prompt`, and paste what it prints into ChatGPT
4. Start a live voice conversation and ask for chords. They play on your computer

The URL contains the secret token, so don't share it. The same URL with `/ui/` at the end also opens the screen in a browser on another device (a tablet next to the piano, for example).

`./chord remote stop` turns it off.

<details>
<summary>The prompt (printed by <code>./chord remote prompt</code> with your URL filled in)</summary>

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

</details>

## Language

English by default. Switch to Japanese with the **EN / 日本語** tabs next to the title, or `./chord lang ja`. The choice is remembered, and the terminal output follows it.

## Troubleshooting

- **No sound**: open the screen with `./chord open`. In a normal browser tab, click the page once first
- **MIDI keyboard not detected**: use Chrome or Edge, allow MIDI when asked, and reload the page after plugging the keyboard in. `./chord status` shows which devices the browser sees
- **Chrome not found**: set `CLAUDE_CHORD_CHROME` to the browser's path
- `./chord --help` lists every command

Tested daily on Linux. macOS and Windows pass CI, but haven't been tried on real hardware yet. Issues and pull requests welcome.

## How it works

```
Claude Code ── ./chord ──┐
                         ├─> local server (127.0.0.1:5175) ── SSE ──> browser (keyboard, sound, Web MIDI)
ChatGPT ── curl ── ngrok ── remote gateway (127.0.0.1:5190) ┘
```

- Everything listens on 127.0.0.1 only. The remote gateway accepts only fixed playing commands (no shell, no files) and needs the token
- Recordings stay in `recordings/` on your computer
- `CLAUDE.md` holds the rules Claude Code follows in this repo

## Credits

Piano samples: Salamander Grand Piano by Alexander Holm (CC BY 3.0), via [Tone.js](https://tonejs.github.io/). Fonts: IBM Plex.

## License

[MIT](LICENSE)
