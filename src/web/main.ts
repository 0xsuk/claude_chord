// Browser side. Receives chords over SSE to show on the keyboard and play; guesses chords from Web MIDI.
import * as Tone from "tone";
import { detectChords, intervalName } from "../core/detect.ts";
import { parseChord } from "../core/chord.ts";
import { MIDI_MAX, MIDI_MIN, mod, nameOf, nameWithOctave, pcOf, simplestSpelling, solfegeOf, type Spelled } from "../core/notes.ts";
import { getLang, isLang, L, type Lang, setLangResolver, tr } from "../core/i18n.ts";
import { type PlayPayload, titleOf } from "../core/request.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- Language (English by default; the choice is kept in localStorage) ----------
const uiLang: Lang = (() => {
  try {
    const v = localStorage.getItem("lang");
    if (isLang(v)) return v;
  } catch {}
  return "en";
})();
setLangResolver(() => uiLang);

/** Put index.html text in the chosen language. English is in the HTML; Japanese is in data-ja (data-ja-title for titles) */
function applyStaticLang() {
  document.documentElement.lang = uiLang;
  if (uiLang !== "ja") return;
  for (const el of document.querySelectorAll<HTMLElement>("[data-ja]")) el.textContent = el.dataset.ja!;
  for (const el of document.querySelectorAll<HTMLElement>("[data-ja-aria]")) el.setAttribute("aria-label", el.dataset.jaAria!);
  for (const el of document.querySelectorAll<HTMLElement>("[data-ja-title]")) {
    el.title = el.dataset.jaTitle!;
    el.setAttribute("aria-label", el.dataset.jaTitle!);
  }
}

function initLangTabs() {
  for (const b of document.querySelectorAll<HTMLButtonElement>(".lang-tabs button")) {
    b.classList.toggle("on", b.dataset.lang === uiLang);
    b.setAttribute("aria-pressed", String(b.dataset.lang === uiLang));
    b.addEventListener("click", async () => {
      const lang = b.dataset.lang;
      if (!isLang(lang) || lang === uiLang) return;
      try {
        localStorage.setItem("lang", lang);
      } catch {}
      // Make CLI and remote replies use the same language
      await fetch("api/lang", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lang }) }).catch(() => {});
      location.reload();
    });
  }
}
const clientId = Math.random().toString(36).slice(2);

// ---------- Keyboard ----------
const keyboard = $("keyboard");
const keyEls = new Map<number, HTMLDivElement>();
const BLACK = new Set([1, 3, 6, 8, 10]);

function buildKeyboard() {
  const whites = [];
  for (let m = MIDI_MIN; m <= MIDI_MAX; m++) if (!BLACK.has(mod(m, 12))) whites.push(m);
  const w = 100 / whites.length;
  let wi = 0;
  for (let m = MIDI_MIN; m <= MIDI_MAX; m++) {
    const el = document.createElement("div");
    const black = BLACK.has(mod(m, 12));
    el.className = `key ${black ? "black" : "white"}`;
    if (black) {
      el.style.left = `calc(${wi * w}% - ${w * 0.3}%)`;
      el.style.width = `${w * 0.6}%`;
    } else {
      el.style.left = `${wi * w}%`;
      el.style.width = `calc(${w}% + 1px)`;
      // Label under each white key (solfège in Japanese, letter in English); C keys also get the octave
      const sol = noteLabel(nameOf(simplestSpelling(mod(m, 12), false)));
      el.classList.add("c-label");
      if (mod(m, 12) === 0) {
        const oct = `C${Math.floor(m / 12) - 1}`;
        el.classList.add("is-c");
        el.dataset.c = L(oct, `${sol}\n${oct}`);
        el.dataset.cFull = el.dataset.c;
        el.dataset.cSol = sol; // without the octave (quiz)
        el.dataset.cShort = sol; // narrow screens
      } else {
        el.dataset.c = sol;
      }
      wi++;
    }
    const lbl = document.createElement("span");
    lbl.className = "lbl";
    el.appendChild(lbl);
    el.dataset.midi = String(m);
    keyboard.appendChild(el);
    keyEls.set(m, el);
  }
}

let claudeNotes = new Map<number, { name: string; label: string }>();
let quizMode = false; // During a quiz, hide degrees and octaves on the keys; show only plain note labels (solfège / letters)
let midiHeld = new Set<number>();
let playHeld = new Set<number>(); // Notes held right now in MIDI playback

function paintKeys() {
  for (const [m, el] of keyEls) {
    const c = playerOn ? undefined : claudeNotes.get(m); // Don't show Claude's colors on the MIDI playback view
    el.classList.toggle("claude", !!c);
    el.classList.toggle("midi", midiHeld.has(m) || playHeld.has(m));
    const lbl = el.querySelector(".lbl") as HTMLSpanElement;
    // Also hide the octave on C keys (C4 etc.) during a quiz
    if (el.dataset.cFull) el.dataset.c = quizMode ? el.dataset.cSol : el.dataset.cFull;
    if (c) {
      const n = c.name.replace(/-?\d+$/, "");
      // White keys always show their label underneath, so only black keys get it here
      const black = el.classList.contains("black");
      if (quizMode) {
        lbl.innerHTML = black ? esc(noteLabel(n)) : "";
      } else {
        // In Japanese the letter and the solfège; in English the letter alone (the label would repeat it)
        const sol = black && getLang() === "ja" ? `<br>${solfegeOf(n)}` : "";
        lbl.innerHTML = `${esc(pretty(n))}${sol}${c.label ? `<br>${esc(pretty(c.label))}` : ""}`;
      }
    } else {
      lbl.innerHTML = "";
    }
  }
}

// ---------- Sound ----------
let sampler: Tone.Sampler | null = null;
let samplerLoaded = false;

async function sampleBase(): Promise<string> {
  try {
    const r = await fetch("samples/A4.mp3", { method: "HEAD" });
    if (r.ok) return "samples/";
  } catch {}
  return "https://tonejs.github.io/audio/salamander/";
}

async function initSampler() {
  const urls: Record<string, string> = { A0: "A0.mp3", C8: "C8.mp3" };
  for (let o = 1; o <= 7; o++) {
    urls[`C${o}`] = `C${o}.mp3`;
    urls[`D#${o}`] = `Ds${o}.mp3`;
    urls[`F#${o}`] = `Fs${o}.mp3`;
    urls[`A${o}`] = `A${o}.mp3`;
  }
  const baseUrl = await sampleBase();
  sampler = new Tone.Sampler({
    urls,
    baseUrl,
    release: 1.2,
    onload: () => {
      samplerLoaded = true;
      updateAudioUi();
    },
  }).toDestination();
}

function audioReady() {
  return Tone.getContext().state === "running" && samplerLoaded;
}

async function unlockAudio() {
  try {
    await Tone.start();
  } catch {}
  updateAudioUi();
}

function updateAudioUi() {
  const btn = $<HTMLButtonElement>("audio-btn");
  if (audioReady()) {
    btn.textContent = L("Sound: ON", "音: ON");
    btn.classList.remove("need");
  } else if (!samplerLoaded) {
    btn.textContent = L("Loading piano samples…", "音源を読み込み中…");
    btn.classList.add("need");
  } else {
    btn.textContent = L("Enable sound", "音を出す");
    btn.classList.add("need");
  }
  reportStatus();
}

const freq = (m: number) => Tone.Frequency(m, "midi").toNote();

function playChord(p: PlayPayload) {
  if (!sampler || !audioReady()) return;
  sampler.releaseAll();
  const now = Tone.now() + 0.02;
  p.notes.forEach((n, i) => {
    const t = now + (p.arp ? i * 0.14 : i * 0.006);
    const vel = n.hand === "L" ? 0.75 : 0.65;
    sampler!.triggerAttackRelease(freq(n.midi), p.duration - (p.arp ? i * 0.14 : 0), t, vel);
  });
}

// ---------- Claude pane ----------
let current: PlayPayload | null = null;

function renderClaude() {
  const has = !!current;
  const quiz = !!current?.quiz;
  quizMode = quiz;
  $("reveal-btn").hidden = !quiz;
  $("claude-body").classList.toggle("quiz", quiz);
  $("claude-empty").hidden = has;
  $("claude-body").hidden = !has;
  claudeNotes = new Map();
  const progEl = $("claude-prog");
  const ctlEl = $("claude-prog-ctl");
  const replayBtn = $("replay-btn");
  const titleEl = $("claude-title");
  if (current) {
    const seq = current.sequence;
    if (seq && seq.length > 1) {
      // Progression: keep the boxes while it's the same progression; only recolor the current chord
      progEl.hidden = false; // show first, since drawing measures widths
      renderProgBoxes();
      renderProgCtl();
      ctlEl.hidden = false;
      titleEl.hidden = true;
      replayBtn.hidden = true;
    } else {
      progEl.hidden = true;
      ctlEl.hidden = true;
      replayBtn.hidden = false;
      titleEl.hidden = false;
      titleEl.textContent = quiz ? "?" : pretty(titleOf(current));
    }
    // During a quiz, hide anything that gives the chord away (tone degrees, warnings, degrees on keys). Played notes and key colors stay
    const ja = getLang() === "ja";
    $("claude-tones").innerHTML = current.source === "chord" && !quiz
      ? current.tones.map((t) => `<li><span class="n">${esc(pretty(t.name))}</span>${ja ? `<span class="s">${solfegeOf(t.name)}</span>` : ""}<span class="d">${esc(pretty(t.label))}</span></li>`).join("")
      : "";
    $("claude-voiced").textContent = current.notes
      .map((n) => (quiz ? noteLabel(n.name) : ja ? `${pretty(n.name)}(${solfegeOf(n.name)})` : pretty(n.name)))
      .join("  ");
    $("claude-warn").innerHTML = quiz ? "" : current.warnings.map((w) => `<li>${esc(tr(w))}</li>`).join("");
    for (const n of current.notes) claudeNotes.set(n.midi, { name: n.name, label: n.label === "bass" || quiz ? "" : n.label });
  }
  paintKeys();
}

// ---------- Progression controls (the server owns the timing; we only send commands) ----------
let bpmDragging = false;

function progControl(body: Record<string, unknown>) {
  return fetch("api/progression/control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {});
}

function renderProgCtl() {
  if (!current?.sequence) return;
  const playing = current.playing !== false;
  $("prog-toggle").textContent = playing ? L("■ Pause", "■ 一時停止") : L("▶ Play", "▶ 再生");
  const bpm = Math.round(current.bpm ?? 80);
  const range = $<HTMLInputElement>("bpm-range");
  if (!bpmDragging) range.value = String(bpm);
  $("bpm-val").textContent = bpmDragging ? range.value : String(bpm);
  const lengths = current.lengths ?? current.sequence.map(() => 2);
  const total = lengths.reduce((a, b) => a + b, 0);
  const n = current.sequence.length;
  $("prog-info").textContent = L(
    `${n} chords · ${fmtBeats(total)} beats total · ${current.loop ? "loop" : "once"} · ${playing ? "playing" : "paused"} · drag a right edge to change length`,
    `${n}コード・全部で${fmtBeats(total)}拍・${current.loop ? "ループ" : "1回"}・${playing ? "再生中" : "停止中"}・右端をドラッグで長さを変える`,
  );
}

/** Beats for display (0.5 → ½, 1.75 → 1¾) */
function fmtBeats(b: number): string {
  const whole = Math.floor(b);
  const q = Math.round((b - whole) * 4);
  const frac = ["", "¼", "½", "¾"][q];
  return whole === 0 ? frac : `${whole}${frac}`;
}

/** Beats with the unit ("2 beats" / "2拍") */
function beatsLabel(b: number): string {
  return L(`${fmtBeats(b)} ${b === 1 ? "beat" : "beats"}`, `${fmtBeats(b)}拍`);
}

/** Width of one beat in px, read from the CSS --beat-px */
function beatPx(): number {
  const v = parseFloat(getComputedStyle($("claude-prog")).getPropertyValue("--beat-px"));
  return Number.isFinite(v) && v > 0 ? v : 56;
}

let renderedProgKey = "";

/** Draw the progression boxes. Width is proportional to beats. Rebuilt only when the chords or lengths change */
function renderProgBoxes() {
  if (!current?.sequence) return;
  const progEl = $("claude-prog");
  const seq = current.sequence;
  const lengths = current.lengths ?? seq.map(() => 2);
  const quiz = !!current.quiz;
  const key = `${current.progId}|${seq.join(",")}|${lengths.join(",")}|${quiz}`;
  if (key !== renderedProgKey && !lengthDrag) {
    const px = beatPx();
    progEl.innerHTML = seq
      .map(
        (n, i) =>
          `<li data-i="${i}" data-beats="${lengths[i]}" style="width:${lengths[i] * px}px" title="${esc(boxTitle(quiz ? "?" : pretty(n), lengths[i]))}">` +
          `<span class="cn">${quiz ? "?" : esc(pretty(n))}</span><span class="len">${beatsLabel(lengths[i])}</span>` +
          `<span class="grip" title="${esc(L("Drag to change length", "ドラッグで長さを変える"))}"></span></li>`,
      )
      .join("");
    renderedProgKey = key;
    for (const li of progEl.children) fitChordName(li as HTMLElement);
  }
  [...progEl.children].forEach((li, i) => li.classList.toggle("now", i === current!.index));
}

function boxTitle(name: string, beats: number): string {
  return L(`${name} (${beatsLabel(beats)}) — click to go to this chord`, `${name}（${beatsLabel(beats)}）クリックでこのコードへ`);
}

/** Shrink the chord name to fit the box width; if it still doesn't fit, set it vertically */
function fitChordName(li: HTMLElement) {
  if (li.clientWidth === 0) {
    // Not shown yet. Measure again once it is
    requestAnimationFrame(() => li.isConnected && li.clientWidth > 0 && fitChordName(li));
    return;
  }
  const cn = li.querySelector(".cn") as HTMLElement;
  cn.classList.remove("vert");
  // Narrow boxes hide the beat count and thin the grip (the count is in the hover tooltip)
  li.classList.toggle("narrow", li.clientWidth < 44);
  // If the beat count with its unit doesn't fit, show just the number
  const len = li.querySelector(".len") as HTMLElement | null;
  if (len && li.dataset.beats) {
    const b = Number(li.dataset.beats);
    len.textContent = beatsLabel(b);
    if (len.scrollWidth > li.clientWidth - 18) len.textContent = fmtBeats(b);
  }
  const avail = li.clientWidth - 8;
  let size = 40;
  cn.style.fontSize = `${size}px`;
  while (cn.scrollWidth > avail && size > 12) {
    size -= 2;
    cn.style.fontSize = `${size}px`;
  }
  if (cn.scrollWidth > avail) {
    cn.classList.add("vert");
    cn.style.fontSize = "";
  }
}

// Drag the right edge to change the length
let lengthDrag: { li: HTMLElement; index: number; left: number; beats: number; moved: boolean } | null = null;
let suppressClick = false;

function initProgControls() {
  const progEl = $("claude-prog");
  progEl.addEventListener("pointerdown", (e) => {
    const grip = (e.target as HTMLElement).closest(".grip");
    if (!grip) return;
    e.preventDefault();
    e.stopPropagation();
    const li = grip.closest("li[data-i]") as HTMLElement;
    const index = Number(li.dataset.i);
    lengthDrag = { li, index, left: li.getBoundingClientRect().left, beats: current?.lengths?.[index] ?? 4, moved: false };
    li.classList.add("dragging");
    progEl.classList.add("resizing");
    (grip as HTMLElement).setPointerCapture(e.pointerId);
  });
  progEl.addEventListener("pointermove", (e) => {
    if (!lengthDrag) return;
    const px = beatPx();
    const raw = (e.clientX - lengthDrag.left) / px;
    const beats = Math.min(16, Math.max(0.25, Math.round(raw * 4) / 4));
    if (beats !== lengthDrag.beats) {
      lengthDrag.beats = beats;
      lengthDrag.moved = true;
      lengthDrag.li.style.width = `${beats * px}px`;
      lengthDrag.li.dataset.beats = String(beats);
      fitChordName(lengthDrag.li);
    }
  });
  const endDrag = () => {
    if (!lengthDrag) return;
    const d = lengthDrag;
    lengthDrag = null;
    d.li.classList.remove("dragging");
    progEl.classList.remove("resizing");
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    if (d.moved) void progControl({ action: "length", index: d.index, beats: d.beats });
  };
  progEl.addEventListener("pointerup", endDrag);
  progEl.addEventListener("pointercancel", endDrag);
  progEl.addEventListener("click", (e) => {
    if (suppressClick || (e.target as HTMLElement).closest(".grip")) return;
    const li = (e.target as HTMLElement).closest("li[data-i]") as HTMLElement | null;
    if (!li) return;
    void unlockAudio();
    void progControl({ action: "jump", index: Number(li.dataset.i) });
  });
  $("prog-toggle").addEventListener("click", () => {
    void unlockAudio();
    void progControl({ action: "toggle" });
  });
  const range = $<HTMLInputElement>("bpm-range");
  let t: ReturnType<typeof setTimeout> | null = null;
  range.addEventListener("pointerdown", () => (bpmDragging = true));
  window.addEventListener("pointerup", () => {
    if (bpmDragging) {
      bpmDragging = false;
      renderProgCtl();
    }
  });
  range.addEventListener("input", () => {
    $("bpm-val").textContent = range.value;
    if (t) clearTimeout(t);
    t = setTimeout(() => void progControl({ action: "bpm", bpm: Number(range.value) }), 120);
  });
}

/** Turn b / # into ♭ / ♯ for display. Safe because no chord-name word (dim, aug, sus, add, omit, M, m) contains a lowercase b */
function pretty(s: string) {
  return s.replace(/b/g, "♭").replace(/#/g, "♯");
}

/** Note label without octave: fixed-do solfège (ドレミ) in Japanese, letter name (C, F♯) in English */
function noteLabel(name: string): string {
  const n = name.replace(/-?\d+$/, "");
  return L(pretty(n), solfegeOf(n));
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** Stop what Claude played and clear the pane. Also clears it on the server, so other tabs and ./chord status follow */
function resetClaude() {
  sampler?.releaseAll();
  current = null;
  renderClaude();
  fetch("api/clear", { method: "POST" }).catch(() => {});
}

// ---------- Server connection ----------
function connect() {
  const es = new EventSource(`events?id=${clientId}`);
  const st = $("st-server");
  es.onopen = () => {
    // Connected is the normal state: show nothing, to keep the top bar on one line
    st.hidden = true;
    st.classList.remove("bad");
    reportStatus(true);
  };
  es.onerror = () => {
    st.hidden = false;
    st.textContent = L("Server: disconnected (reconnecting)", "サーバー: 切断（再接続中）");
    st.classList.add("bad");
  };
  es.addEventListener("chord", (ev) => {
    const data = JSON.parse((ev as MessageEvent).data) as PlayPayload & { replay: boolean };
    current = data;
    renderClaude();
    if (data.replay) playChord(data);
    else if (data.sequence && data.playing === false) sampler?.releaseAll();
  });
  es.addEventListener("progstate", (ev) => {
    const info = JSON.parse((ev as MessageEvent).data);
    if (!current?.sequence || !info) return;
    current = { ...current, bpm: info.bpm, each: info.each, playing: info.playing, lengths: info.lengths };
    renderProgBoxes();
    renderProgCtl();
  });
  es.addEventListener("midi", (ev) => onRemoteMidi(JSON.parse((ev as MessageEvent).data)));
  es.addEventListener("metro", (ev) => onMetro(JSON.parse((ev as MessageEvent).data)));
  es.addEventListener("rec", (ev) => onRec(JSON.parse((ev as MessageEvent).data)));
  es.addEventListener("clear", () => {
    current = null;
    sampler?.releaseAll();
    renderClaude();
  });
}

let lastReport = "";
let midiEvents = 0;
let midiInputNames: string[] = [];
function reportStatus(force = false) {
  const body = JSON.stringify({ id: clientId, audioReady: audioReady(), midiInputs: midiInputNames, midiEvents });
  if (!force && body === lastReport) return;
  lastReport = body;
  fetch("api/client-status", { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => {});
}

// ---------- MIDI ----------
const pressed = new Set<number>();
const sustained = new Set<number>();
let pedal = false;
let midiSound = false;
let renderQueued = false;

// Notes held on other devices' screens (relayed by the server). Not played; used only for display and detection
const remoteMidi = new Map<string, { seq: number; notes: number[]; pedal: boolean }>();

function localHeld(): Set<number> {
  return new Set([...pressed, ...sustained]);
}

function heldNotes(): Set<number> {
  const s = localHeld();
  for (const r of remoteMidi.values()) for (const n of r.notes) s.add(n);
  return s;
}

function anyPedal(): boolean {
  return pedal || [...remoteMidi.values()].some((r) => r.pedal);
}

// When our held notes change, send them to the other screens
let lastShared = "";
let shareSeq = 0;
function shareLocalMidi() {
  const notes = [...localHeld()].sort((a, b) => a - b);
  const key = notes.join(",") + (pedal ? "p" : "");
  if (key === lastShared) return;
  lastShared = key;
  const body = JSON.stringify({ id: clientId, seq: ++shareSeq, notes, pedal });
  fetch("api/midi", { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => {});
}

function onRemoteMidi(d: { from: string; seq: number; notes: number[]; pedal: boolean }) {
  const prev = remoteMidi.get(d.from);
  if (prev && d.seq < prev.seq) return; // drop an older state that arrived out of order
  if (d.notes.length || d.pedal) remoteMidi.set(d.from, { seq: d.seq, notes: d.notes, pedal: d.pedal });
  else remoteMidi.delete(d.from);
  queueMidiRender();
}

function queueMidiRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderMidi();
  });
}

function renderMidi() {
  shareLocalMidi();
  midiHeld = heldNotes();
  const notes = [...midiHeld].sort((a, b) => a - b);
  const has = notes.length > 0;
  $("midi-empty").hidden = has;
  $("midi-body").hidden = !has;
  $("midi-pedal").hidden = !anyPedal();
  if (has) {
    const cands = detectChords(notes);
    $("midi-cands").innerHTML = cands
      .map((c, i) => {
        const size = i === 0 ? "" : `font-size:${Math.round(16 + 40 * c.prob)}px`;
        return `<li><div class="row"><span class="name" style="${size}">${esc(pretty(c.name))}</span><span class="pct">${Math.round(c.prob * 100)}%</span></div><div class="barline" style="width:${Math.max(2, c.prob * 100)}%"></div></li>`;
      })
      .join("");
    // Spell notes to match the most likely chord (Eb, not D#, for Cm7)
    const spell = new Map<number, Spelled>();
    const top = cands[0] ? parseChord(cands[0].name) : null;
    if (top?.ok) {
      for (const t of top.chord.tones) spell.set(t.pc, t.note);
      if (top.chord.bass) spell.set(pcOf(top.chord.bass), top.chord.bass);
    }
    $("midi-held").textContent = notes
      .map((m) => {
        const sp = spell.get(mod(m, 12)) ?? simplestSpelling(mod(m, 12), true);
        const n = nameWithOctave(sp, m);
        return L(pretty(n), `${pretty(n)}(${solfegeOf(n)})`);
      })
      .join("  ");
    const iv = intervalName(notes);
    $("midi-interval-row").hidden = !iv;
    if (iv) $("midi-interval").textContent = iv;
  }
  paintKeys();
}

function noteOn(m: number, vel: number) {
  pressed.add(m);
  sustained.delete(m);
  if (midiSound && sampler && audioReady()) sampler.triggerAttack(freq(m), Tone.now(), Math.max(0.1, vel / 127));
  queueMidiRender();
}
function noteOff(m: number) {
  pressed.delete(m);
  if (pedal) sustained.add(m);
  else if (midiSound && sampler) sampler.triggerRelease(freq(m), Tone.now());
  queueMidiRender();
}
function setPedal(on: boolean) {
  pedal = on;
  if (!on) {
    if (midiSound && sampler) for (const m of sustained) if (!pressed.has(m)) sampler.triggerRelease(freq(m), Tone.now());
    sustained.clear();
  }
  queueMidiRender();
}

function onMidiMessage(e: MIDIMessageEvent) {
  const d = e.data;
  if (!d || d.length < 2) return;
  const type = d[0] & 0xf0;
  if (recCur) recordMidi(type, d, e.timeStamp || performance.now());
  if (type === 0x90 || type === 0x80 || type === 0xb0) midiEvents++;
  if (type === 0x90 && d[2] > 0) noteOn(d[1], d[2]);
  else if (type === 0x80 || (type === 0x90 && d[2] === 0)) noteOff(d[1]);
  else if (type === 0xb0 && d[1] === 64) setPedal(d[2] >= 64);
  else if (type === 0xb0 && (d[1] === 123 || d[1] === 120)) {
    pressed.clear();
    sustained.clear();
    queueMidiRender();
  }
}

async function initMidi() {
  const st = $("st-midi");
  if (!("requestMIDIAccess" in navigator)) {
    st.textContent = L("MIDI: not supported in this browser (use Chrome or Edge)", "MIDI: このブラウザは非対応（Chrome / Edge を使う）");
    st.classList.add("bad");
    return;
  }
  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    const bind = () => {
      const inputs = [...access.inputs.values()].filter((i) => !/Midi Through/i.test(i.name ?? ""));
      for (const i of access.inputs.values()) i.onmidimessage = onMidiMessage;
      midiInputNames = inputs.map((i) => i.name ?? "unknown");
      if (inputs.length) {
        st.textContent = `MIDI: ${midiInputNames.join(", ")}`;
        st.classList.remove("bad");
      } else {
        st.textContent = L("MIDI: no devices", "MIDI: デバイスなし");
        st.classList.remove("bad");
      }
      reportStatus();
    };
    access.onstatechange = bind;
    bind();
  } catch (e) {
    st.textContent = L("MIDI: blocked (allow MIDI in the site settings in the address bar)", "MIDI: 許可されなかった（アドレスバーのサイト設定で MIDI を許可）");
    st.classList.add("bad");
  }
}

// ---------- Metronome ----------
// Clicks are timed on the performance.now() clock and converted to AudioContext time for scheduling.
// MIDI timestamps use the same clock, so recordings keep their relation to the clicks. Ticks advance even when sound is off
let metroOn = false;
let metroBpm = 80;
let metroT0 = 0; // time of beat 0 (performance.now)
let metroK = 0; // next beat to schedule
let clickSynth: Tone.Synth | null = null;
const recentClicks: number[] = []; // scheduled clicks (so a recording that starts now picks up ones already scheduled)
const METRO_AHEAD_MS = 200;

function perfToCtx(perfT: number): number {
  const raw = Tone.getContext().rawContext as unknown as AudioContext;
  const ts = typeof raw.getOutputTimestamp === "function" ? raw.getOutputTimestamp() : null;
  if (ts && ts.contextTime && ts.performanceTime) return ts.contextTime + (perfT - ts.performanceTime) / 1000;
  return raw.currentTime + (perfT - performance.now()) / 1000;
}

function scheduleClick(t: number) {
  recentClicks.push(t);
  while (recentClicks.length && recentClicks[0] < t - 3000) recentClicks.shift();
  if (recCur && t >= recCur.t0) recCur.clicks.push(t - recCur.t0);
  if (Tone.getContext().state === "running") {
    if (!clickSynth) {
      clickSynth = new Tone.Synth({ oscillator: { type: "square" }, envelope: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.01 }, volume: -12 }).toDestination();
    }
    const at = Math.max(Tone.getContext().currentTime, perfToCtx(t));
    clickSynth.triggerAttackRelease(1760, 0.03, at);
  }
  const dot = $("metro-dot");
  setTimeout(() => {
    dot.classList.add("on");
    setTimeout(() => dot.classList.remove("on"), 90);
  }, Math.max(0, t - performance.now()));
}

function metroTick() {
  if (!metroOn) return;
  const beatMs = 60000 / metroBpm;
  const horizon = performance.now() + METRO_AHEAD_MS;
  while (metroT0 + metroK * beatMs < horizon) scheduleClick(metroT0 + metroK++ * beatMs);
}

function onMetro(m: { on: boolean; bpm: number }) {
  const was = metroOn;
  if (m.on && !was) {
    metroT0 = performance.now() + 100;
    metroK = 0;
  } else if (m.on && was && m.bpm !== metroBpm) {
    // New tempo starts from the beat after the last scheduled one
    const last = metroT0 + (metroK - 1) * (60000 / metroBpm);
    metroT0 = last + 60000 / m.bpm;
    metroK = 0;
  }
  metroOn = m.on;
  metroBpm = m.bpm;
  $("metro-btn").classList.toggle("on", metroOn);
  const inp = $<HTMLInputElement>("metro-bpm");
  if (document.activeElement !== inp) inp.value = String(metroBpm);
  metroTick();
}

function postJson(path: string, body: unknown) {
  return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

function initMetro() {
  $("metro-btn").addEventListener("click", () => {
    void unlockAudio();
    void postJson("api/metro", { on: !metroOn, bpm: Number($<HTMLInputElement>("metro-bpm").value) || metroBpm }).catch(() => {});
  });
  $("metro-bpm").addEventListener("change", () => {
    const v = Number($<HTMLInputElement>("metro-bpm").value);
    if (v >= 20 && v <= 300) void postJson("api/metro", { bpm: v }).catch(() => {});
  });
  // Tap tempo. Starts over after a gap of 2s or more. Uses the mean interval of the last 6 taps at most
  const taps: number[] = [];
  const tapBtn = $("metro-tap");
  tapBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 6) taps.shift();
    tapBtn.classList.add("on");
    setTimeout(() => tapBtn.classList.remove("on"), 90);
    if (taps.length < 2) {
      tapBtn.textContent = L("Tap…", "タップ…");
      return;
    }
    const bpm = Math.round(60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1)));
    if (bpm < 20 || bpm > 300) return;
    tapBtn.textContent = L(`BPM ×${taps.length}`, `BPM ×${taps.length}`);
    $<HTMLInputElement>("metro-bpm").value = String(bpm);
    void postJson("api/metro", { bpm }).catch(() => {});
  });
  setInterval(() => {
    if (taps.length && performance.now() - taps[taps.length - 1] > 2000) {
      taps.length = 0;
      tapBtn.textContent = "BPM";
    }
  }, 500);
  setInterval(metroTick, 25);
}

// ---------- MIDI recording ----------
// Start and stop come from the server. The take is uploaded in one go when it stops (Claude / ChatGPT read it)
type RecEvent = { t: number; type: "on"; note: number; vel: number } | { t: number; type: "off"; note: number } | { t: number; type: "pedal"; value: number };
let recCur: { id: string; t0: number; sec: number; events: RecEvent[]; clicks: number[] } | null = null;
let recTimer: ReturnType<typeof setInterval> | null = null;

function recordMidi(type: number, d: Uint8Array, at: number) {
  const r = recCur!;
  const t = Math.round((at - r.t0) * 10) / 10;
  if (type === 0x90 && d[2] > 0) r.events.push({ t, type: "on", note: d[1], vel: d[2] });
  else if (type === 0x80 || (type === 0x90 && d[2] === 0)) r.events.push({ t, type: "off", note: d[1] });
  else if (type === 0xb0 && d[1] === 64) r.events.push({ t, type: "pedal", value: d[2] });
}

function renderRec(text?: string) {
  const btn = $("rec-btn");
  const st = $("rec-st");
  btn.classList.toggle("rec", !!recCur);
  btn.textContent = recCur ? L("Stop recording", "録音を止める") : L("Record", "録音");
  if (recCur) {
    const sec = Math.floor((performance.now() - recCur.t0) / 1000);
    st.textContent = L(`Recording ${sec}/${recCur.sec}s`, `録音中 ${sec}/${recCur.sec}秒`);
  }
  else if (text !== undefined) st.textContent = text;
}

function onRec(m: { action: string; id: string; sec?: number; notes?: number }) {
  if (m.action === "start") {
    const t0 = performance.now();
    recCur = { id: m.id, t0, sec: m.sec ?? 0, events: [], clicks: recentClicks.filter((t) => t >= t0).map((t) => t - t0) };
    if (recTimer) clearInterval(recTimer);
    recTimer = setInterval(() => renderRec(), 500);
    renderRec();
  } else if (m.action === "stop") {
    const r = recCur;
    if (!r || r.id !== m.id) return;
    recCur = null;
    if (recTimer) clearInterval(recTimer);
    const length = Math.round(performance.now() - r.t0);
    void postJson("api/rec/upload", {
      id: clientId,
      recId: r.id,
      length,
      bpm: metroOn ? metroBpm : null,
      clicks: r.clicks.filter((t) => t <= length),
      events: r.events,
      devices: midiInputNames,
    }).catch(() => {});
    renderRec(L("Saving…", "保存中…"));
  } else if (m.action === "saved") {
    renderRec(m.notes ? L(`Saved (${m.notes} notes)`, `保存した（音 ${m.notes}個）`) : L("Saved (no notes)", "保存した（音なし）"));
    if (playerOn && !pl) void loadRecList();
  }
}

function initRec() {
  $("rec-btn").addEventListener("click", () => {
    if (recCur) void postJson("api/rec/stop", {}).catch(() => {});
    else void postJson("api/rec/start", { sec: 300 }).catch(() => {});
  });
}

// ---------- MIDI playback (shows a recording as falling notes and plays it) ----------
type Span = { note: number; vel: number; on: number; off: number; offPedal: number }; // offPedal: end including the pedal sustain
let showPedalLength = false; // the "Pedal" button: draw lengths including the pedal (sound is the same)
interface PlayerState {
  take: { id: string; length: number; bpm: number | null; clicks: number[]; events: RecEvent[] };
  spans: Span[];
  pedals: { on: number; off: number }[];
  pos: number; // time within the recording (ms)
  playing: boolean;
  speed: number;
  evIdx: number; // next event to process
  pedal: boolean;
  sustained: Set<number>;
  sounding: Set<number>;
}
let pl: PlayerState | null = null;
let playerOn = false;
let lastFrame = 0;
const FALL_MS = 3000; // how many ms of the recording fit between the top of the view and the keyboard
const SEEK_MS = 2000;

function buildSpans(events: RecEvent[], length: number) {
  const open = new Map<number, Span>();
  const spans: Span[] = [];
  const pedals: { on: number; off: number }[] = [];
  let pedalOn: number | null = null;
  for (const e of events) {
    if (e.type === "on") {
      const prev = open.get(e.note);
      if (prev) prev.off = e.t;
      const sp = { note: e.note, vel: e.vel, on: e.t, off: length, offPedal: length };
      open.set(e.note, sp);
      spans.push(sp);
    } else if (e.type === "off") {
      const sp = open.get(e.note);
      if (sp) sp.off = e.t;
      open.delete(e.note);
    } else {
      const down = e.value >= 64;
      if (down && pedalOn === null) pedalOn = e.t;
      if (!down && pedalOn !== null) {
        pedals.push({ on: pedalOn, off: e.t });
        pedalOn = null;
      }
    }
  }
  if (pedalOn !== null) pedals.push({ on: pedalOn, off: length });
  // If the pedal is down at release, the note sounds until the pedal lifts or the same note is played again
  const nextOn = new Map<Span, number>();
  const last = new Map<number, Span>();
  for (const sp of spans) {
    const prev = last.get(sp.note);
    if (prev) nextOn.set(prev, sp.on);
    last.set(sp.note, sp);
  }
  for (const sp of spans) {
    const p = pedals.find((x) => x.on <= sp.off && sp.off < x.off);
    sp.offPedal = p ? Math.min(p.off, nextOn.get(sp) ?? Infinity) : sp.off;
  }
  return { spans, pedals };
}

const fmtTime = (ms: number) => {
  const s = Math.max(0, ms) / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};
const fmtSec = (ms: number) => L(`${(ms / 1000).toFixed(1)}s`, `${(ms / 1000).toFixed(1)}秒`);
const fmtNoteCount = (n: number) => L(`${n} ${n === 1 ? "note" : "notes"}`, `音 ${n}`);
const fmtRecId = (id: string) => `${id.slice(4, 6)}/${id.slice(6, 8)} ${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}`;

async function loadRecList() {
  const list = $("pl-list");
  try {
    const r = await (await fetch("api/rec/list")).json();
    const items: { id: string; length: number; notes: number; bpm: number | null }[] = r.items ?? [];
    list.innerHTML = items.length
      ? items
          .map(
            (it) =>
              `<li><button type="button" data-id="${esc(it.id)}"><span class="d">${esc(fmtRecId(it.id))}</span><span class="m">${fmtSec(it.length)}</span><span class="m">${fmtNoteCount(it.notes)}</span><span class="m">${it.bpm ? `BPM ${it.bpm}` : L("No metronome", "メトロノームなし")}</span></button></li>`,
          )
          .join("")
      : `<li class="empty">${esc(L("No recordings yet. Use “Record” at the top.", "録音はまだない。上の「録音」で録れる"))}</li>`;
  } catch {
    list.innerHTML = `<li class="empty">${esc(L("Couldn't load the list", "一覧を読めなかった"))}</li>`;
  }
}

function showPlayerList() {
  plPause();
  pl = null;
  setPlayHeld(new Set());
  $("pl-list").hidden = false;
  $("pl-roll").hidden = true;
  $("pl-ctl").hidden = true;
  $("pl-pick").hidden = true;
  $("pl-title").textContent = "";
  void loadRecList();
}

async function openTake(id: string) {
  const r = await (await fetch(`api/rec/take?id=${encodeURIComponent(id)}`)).json();
  if (!r.ok) return;
  const take = r.take;
  const { spans, pedals } = buildSpans(take.events, take.length);
  const first = spans.length ? spans[0].on : 0;
  pl = { take, spans, pedals, pos: 0, playing: false, speed: Number($<HTMLSelectElement>("pl-speed").value) || 1, evIdx: 0, pedal: false, sustained: new Set(), sounding: new Set() };
  $("pl-list").hidden = true;
  $("pl-roll").hidden = false;
  $("pl-ctl").hidden = false;
  $("pl-pick").hidden = false;
  $("pl-title").textContent = `${fmtRecId(take.id)}  ${fmtSec(take.length)}  ${fmtNoteCount(spans.length)}${take.bpm ? `  BPM ${take.bpm}` : ""}`;
  plSeek(Math.max(0, first - 1500)); // start a little before the first note
  renderPlayerUi();
}

function releaseSounding() {
  if (!pl) return;
  for (const m of pl.sounding) sampler?.triggerRelease(freq(m), Tone.immediate());
  pl.sounding.clear();
  pl.sustained.clear();
}

function setPlayHeld(next: Set<number>) {
  const same = next.size === playHeld.size && [...next].every((m) => playHeld.has(m));
  if (same) return;
  playHeld = next;
  paintKeys();
}

/** Move the position. Stops sound; only syncs the pedal state and the event index */
function plSeek(ms: number) {
  if (!pl) return;
  releaseSounding();
  pl.pos = Math.min(pl.take.length, Math.max(0, ms));
  const ev = pl.take.events;
  let i = 0;
  let pedal = false;
  while (i < ev.length && ev[i].t <= pl.pos) {
    const e = ev[i];
    if (e.type === "pedal") pedal = e.value >= 64;
    i++;
  }
  pl.evIdx = i;
  pl.pedal = pedal;
  renderPlayerUi();
}

function plPlay() {
  if (!pl) return;
  void unlockAudio();
  if (pl.pos >= pl.take.length) plSeek(0);
  pl.playing = true;
  lastFrame = performance.now();
  renderPlayerUi();
}

function plPause() {
  if (!pl) return;
  pl.playing = false;
  releaseSounding();
  renderPlayerUi();
}

/** Play the events between the previous frame and now */
function plAdvance(to: number) {
  const p = pl!;
  const ev = p.take.events;
  const canSound = !!sampler && audioReady();
  while (p.evIdx < ev.length && ev[p.evIdx].t <= to) {
    const e = ev[p.evIdx++];
    if (e.type === "on") {
      if (canSound) sampler!.triggerAttack(freq(e.note), Tone.immediate(), Math.max(0.1, e.vel / 127));
      p.sounding.add(e.note);
      p.sustained.delete(e.note);
    } else if (e.type === "off") {
      if (p.pedal) p.sustained.add(e.note);
      else {
        sampler?.triggerRelease(freq(e.note), Tone.immediate());
        p.sounding.delete(e.note);
      }
    } else {
      const down = e.value >= 64;
      if (p.pedal && !down) {
        for (const m of p.sustained) {
          sampler?.triggerRelease(freq(m), Tone.immediate());
          p.sounding.delete(m);
        }
        p.sustained.clear();
      }
      p.pedal = down;
    }
  }
  p.pos = to;
}

function renderPlayerUi() {
  if (!pl) return;
  const btn = $("pl-play");
  btn.textContent = pl.playing ? L("Pause", "一時停止") : L("Play", "再生");
  btn.classList.toggle("on", pl.playing);
  const seek = $<HTMLInputElement>("pl-seek");
  if (!seekDragging) seek.value = String(Math.round((pl.pos / Math.max(1, pl.take.length)) * 1000));
  $("pl-time").textContent = `${fmtTime(pl.pos)} / ${fmtTime(pl.take.length)}`;
}

// Key positions (canvas coordinates). Measured again on every resize
let keyGeom: Map<number, { x: number; w: number; black: boolean }> | null = null;
function measureKeys(canvas: HTMLCanvasElement) {
  const cr = canvas.getBoundingClientRect();
  keyGeom = new Map();
  for (const [m, el] of keyEls) {
    const r = el.getBoundingClientRect();
    keyGeom.set(m, { x: r.left - cr.left, w: r.width, black: el.classList.contains("black") });
  }
}

function drawRoll() {
  const canvas = $<HTMLCanvasElement>("pl-canvas");
  if (!pl || $("pl-roll").hidden) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    keyGeom = null;
  }
  if (!keyGeom) measureKeys(canvas);
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const now = pl.pos;
  const yOf = (t: number) => h - ((t - now) / FALL_MS) * h;

  // Octave (C) lines
  g.fillStyle = "#000";
  for (const [m, k] of keyGeom!) if (m % 12 === 0) g.fillRect(Math.round(k.x), 0, 1, h);
  // Metronome beats (dotted)
  g.save();
  g.strokeStyle = "#000";
  g.lineWidth = 1;
  g.setLineDash([2, 6]);
  for (const c of pl.take.clicks) {
    if (c < now || c > now + FALL_MS) continue;
    const y = Math.round(yOf(c)) + 0.5;
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
  g.restore();
  // Pedal (strip at the left edge)
  g.fillStyle = "#000";
  for (const p of pl.pedals) {
    if (p.off < now || p.on > now + FALL_MS) continue;
    const y1 = Math.max(0, yOf(p.off));
    const y2 = Math.min(h, yOf(p.on));
    g.fillRect(0, y1, 6, y2 - y1);
  }
  // Notes. White-key notes first, black-key notes on top
  const held = new Set<number>();
  g.font = `600 11px "IBM Plex Sans JP", sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "bottom";
  for (const pass of [false, true]) {
    for (const sp of pl.spans) {
      const off = showPedalLength ? sp.offPedal : sp.off;
      if (off < now || sp.on > now + FALL_MS) continue;
      const k = keyGeom!.get(sp.note);
      if (!k || k.black !== pass) continue;
      if (sp.on <= now && now < off) held.add(sp.note);
      const top = Math.min(Math.max(-2, yOf(off)) + 2, yOf(sp.on) - 2); // 2px gap at the top so repeated notes don't merge
      const bottom = Math.min(h, yOf(sp.on));
      const x = k.x + 1.5;
      const ww = Math.max(2, k.w - 3);
      g.fillStyle = "#ff3d00";
      g.fillRect(x, top, ww, bottom - top);
      if (pass && ww >= 10) {
        g.strokeStyle = "#000";
        g.lineWidth = 1.5;
        g.strokeRect(x + 0.75, top + 0.75, ww - 1.5, bottom - top - 1.5);
      }
      if (bottom - top >= 18 && ww >= 12 && bottom > 14) {
        g.fillStyle = "#fff";
        g.fillText(noteLabel(nameOf(simplestSpelling(mod(sp.note, 12), true))), x + ww / 2, bottom - 3);
      }
    }
  }
  setPlayHeld(held);
}

let seekDragging = false;
function playerFrame(t: number) {
  if (playerOn) requestAnimationFrame(playerFrame);
  if (!pl) return;
  if (pl.playing) {
    const to = Math.min(pl.take.length, pl.pos + (t - lastFrame) * pl.speed);
    plAdvance(to);
    if (to >= pl.take.length) plPause();
  }
  lastFrame = t;
  drawRoll();
  renderPlayerUi();
}

function setPlayerView(on: boolean) {
  if (on === playerOn) return;
  playerOn = on;
  document.body.classList.toggle("player-on", on);
  paintKeys();
  if (on) {
    if (!pl) showPlayerList();
    lastFrame = performance.now();
    requestAnimationFrame(playerFrame);
  } else {
    plPause();
    setPlayHeld(new Set());
  }
}

function initPlayer() {
  $("to-player").addEventListener("click", () => setPlayerView(true));
  $("to-main").addEventListener("click", () => setPlayerView(false));
  $("pl-pick").addEventListener("click", showPlayerList);
  $("pl-list").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button[data-id]") as HTMLElement | null;
    if (b) void openTake(b.dataset.id!);
  });
  $("pl-play").addEventListener("click", () => (pl?.playing ? plPause() : plPlay()));
  $("pl-back").addEventListener("click", () => pl && plSeek(pl.pos - SEEK_MS));
  $("pl-fwd").addEventListener("click", () => pl && plSeek(pl.pos + SEEK_MS));
  const seek = $<HTMLInputElement>("pl-seek");
  seek.addEventListener("pointerdown", () => (seekDragging = true));
  window.addEventListener("pointerup", () => (seekDragging = false));
  seek.addEventListener("input", () => pl && plSeek((Number(seek.value) / 1000) * pl.take.length));
  const pedalBtn = $("pl-pedal");
  pedalBtn.addEventListener("click", () => {
    showPedalLength = !showPedalLength;
    pedalBtn.classList.toggle("on", showPedalLength);
    pedalBtn.setAttribute("aria-pressed", String(showPedalLength));
  });
  $("pl-speed").addEventListener("change", () => {
    if (pl) pl.speed = Number($<HTMLSelectElement>("pl-speed").value) || 1;
  });
  window.addEventListener("resize", () => (keyGeom = null));
  // Re-measure the keys when the slide finishes
  $("track").addEventListener("transitionend", () => (keyGeom = null));
  $("keyboard").parentElement!.addEventListener("transitionend", () => (keyGeom = null));
}

// ---------- Pressing keys with mouse / touch ----------
function initPointer() {
  const down = new Map<number, number>();
  keyboard.addEventListener("pointerdown", (e) => {
    const el = (e.target as HTMLElement).closest(".key") as HTMLElement | null;
    if (!el) return;
    const m = Number(el.dataset.midi);
    down.set(e.pointerId, m);
    pressed.add(m);
    queueMidiRender();
    void unlockAudio().then(() => {
      if (sampler && audioReady() && pressed.has(m)) sampler.triggerAttack(freq(m), Tone.now(), 0.6);
    });
  });
  const up = (e: PointerEvent) => {
    const m = down.get(e.pointerId);
    if (m === undefined) return;
    down.delete(e.pointerId);
    pressed.delete(m);
    sampler?.triggerRelease(freq(m), Tone.now());
    queueMidiRender();
  };
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

// ---------- Startup ----------
function init() {
  applyStaticLang();
  initLangTabs();
  buildKeyboard();
  initPointer();
  initProgControls();
  initMetro();
  initRec();
  initPlayer();
  const refit = () => {
    renderedProgKey = "";
    renderProgBoxes();
  };
  window.addEventListener("resize", refit);
  // Web fonts change text widths when they load, so measure again
  void document.fonts?.ready.then(refit);
  renderClaude();
  renderMidi();

  const ms = $<HTMLInputElement>("midi-sound");
  try {
    midiSound = localStorage.getItem("midiSound") === "1";
  } catch {}
  ms.checked = midiSound;
  ms.addEventListener("change", () => {
    midiSound = ms.checked;
    try {
      localStorage.setItem("midiSound", midiSound ? "1" : "0");
    } catch {}
  });

  $("audio-btn").addEventListener("click", unlockAudio);
  $("replay-btn").addEventListener("click", async () => {
    await unlockAudio();
    if (current) playChord(current);
  });
  $("reset-btn").addEventListener("click", resetClaude);
  $("reveal-btn").addEventListener("click", () => {
    void fetch("api/reveal", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
  });
  window.addEventListener("keydown", async (e) => {
    // On the MIDI playback view: Space plays/pauses, ← → move 2s
    if (playerOn && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
      if (e.code === "Space" && pl) {
        e.preventDefault();
        if (pl.playing) plPause();
        else plPlay();
        return;
      }
      if ((e.code === "ArrowLeft" || e.code === "ArrowRight") && pl) {
        e.preventDefault();
        plSeek(pl.pos + (e.code === "ArrowLeft" ? -SEEK_MS : SEEK_MS));
        return;
      }
      if (e.code === "Escape") {
        setPlayerView(false);
        return;
      }
    }
    if (e.code === "Escape" && current) {
      resetClaude();
      return;
    }
    if (e.code === "Space" && current?.sequence && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      void unlockAudio();
      void progControl({ action: "toggle" });
      return;
    }
    if (e.code === "Space" && current && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      await unlockAudio();
      playChord(current);
    }
  });
  // Enable audio on the first interaction.
  // If autoplay is allowed (the dedicated ./chord open window), sound works from the start.
  // In a normal tab without that permission, the first click or key press enables it
  void unlockAudio();
  window.addEventListener("pointerdown", unlockAudio, { once: true });
  window.addEventListener("keydown", unlockAudio, { once: true });
  Tone.getContext().on("statechange", updateAudioUi);

  void initSampler();
  updateAudioUi();
  connect();
  void initMidi();
  // For tests: feed raw MIDI bytes through the same path as Web MIDI
  (window as any).__feedMidi = (bytes: number[]) => onMidiMessage({ data: new Uint8Array(bytes) } as MIDIMessageEvent);
  setInterval(() => reportStatus(), 3000);
}

init();
