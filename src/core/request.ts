// Turn a "play this" request from Claude into the list of notes to sound.
import { L, type Msg, msg } from "./i18n.ts";
import { parseChord } from "./chord.ts";
import { detectChords } from "./detect.ts";
import { MIDI_MAX, MIDI_MIN, nameWithOctave, parseNoteWithOctave } from "./notes.ts";
import { type VoiceOptions, type Voiced, voiceChord } from "./voicing.ts";

export interface PlayRequest extends VoiceOptions {
  input: string;
  arp?: boolean;
  duration?: number; // seconds
  quiz?: boolean; // quiz: hide the chord name on screen
  /** If true, read the input as a note list, not a chord name (a single "C4" is fine; for MCP play_notes) */
  asNotes?: boolean;
}

export interface PlayPayload {
  id: number;
  input: string;
  title: string; // name shown large on screen
  source: "chord" | "notes";
  tones: { label: string; name: string }[]; // chord tones (degree order)
  notes: Voiced[]; // notes to sound
  arp: boolean;
  duration: number;
  warnings: Msg[];
  inversion?: number; // inversion (display adds "1st inversion"; see titleOf)
  /** While a progression plays: whole sequence, current index, progression ID, seconds per chord, loop */
  sequence?: string[];
  index?: number;
  progId?: number;
  each?: number;
  loop?: boolean;
  playing?: boolean;
  bpm?: number;
  lengths?: number[]; // beats of each chord in the progression
  quiz?: boolean; // quiz: hide chord name, tones and degrees (key colors and note names still shown)
}

export interface ProgressionRequest {
  chords: string[];
  bpm?: number; // default 80
  beats?: number | string; // beats for chords without an explicit length (default 2)
  each?: number; // seconds per chord (used when bpm is not given)
  loop?: boolean;
  voicing?: PlayRequest["voicing"];
  arp?: boolean;
  quiz?: boolean;
  /** If true, read each entry as a note list ("C4" or "C4 E4 G4"). For melodies */
  asNotes?: boolean;
}

/** Read a beat count ("3" "0.5" "1/2" "1.75" "3/4"). Quarter-beat steps, 0.25-16. Triplet-like values give null */
export function parseBeats(text: string): number | null {
  const t = text.normalize("NFKC").trim();
  let v: number;
  const frac = /^(\d+)\/(\d+)$/.exec(t);
  if (frac) v = Number(frac[1]) / Number(frac[2]);
  else if (/^\d+(\.\d+)?$/.test(t)) v = Number(t);
  else return null;
  if (!Number.isFinite(v) || v < 0.25 || v > 16) return null;
  if (Math.abs(v * 4 - Math.round(v * 4)) > 1e-9) return null;
  return Math.round(v * 4) / 4;
}

/** "CM7:3" -> { chord: "CM7", beats: "3" }. Without a colon, beats is undefined */
export function splitChordBeats(entry: string): { chord: string; beats?: string } {
  const t = entry.trim();
  const k = t.search(/[:：]/);
  // chord names never contain a colon, so anything after one is the beat count (parseBeats returns null if unreadable)
  return k < 0 ? { chord: t } : { chord: t.slice(0, k).trim(), beats: t.slice(k + 1).trim() };
}

export type ResolveResult = { ok: true; payload: Omit<PlayPayload, "id"> } | { ok: false; error: string };

const NOTE_TOKEN = /^[A-Ga-g](##|bb|x|#|b|♯|♭)?(-?\d)?$/;

export function isNoteList(input: string): boolean {
  const toks = input.normalize("NFKC").trim().split(/[\s,]+/).filter(Boolean);
  return toks.length >= 2 && toks.every((t) => NOTE_TOKEN.test(t));
}

export function resolvePlay(req: PlayRequest): ResolveResult {
  const input = (req.input ?? "").trim();
  if (!input) return { ok: false, error: L("empty input", "入力が空") };
  const duration = clamp(req.duration ?? 3, 0.2, 20);
  const arp = !!req.arp;

  if (req.asNotes || isNoteList(input)) {
    const toks = input.normalize("NFKC").replace(/♯/g, "#").replace(/♭/g, "b").trim().split(/[\s,]+/).filter(Boolean);
    const notes: Voiced[] = [];
    let prev = 59; // without octaves, stack upward from around C4
    for (const t of toks) {
      const p = parseNoteWithOctave(t);
      if (!p) return { ok: false, error: L(`cannot read the note name: "${t}"`, `音名が読めない: "${t}"`) };
      let midi = p.midi;
      if (midi === null) {
        const pc = ((p.note.acc + [0, 2, 4, 5, 7, 9, 11][p.note.letter]) % 12 + 12) % 12;
        midi = prev + 1 + ((pc - (prev + 1)) % 12 + 12) % 12;
      }
      if (midi < MIDI_MIN || midi > MIDI_MAX) return { ok: false, error: L(`outside the keyboard (A0-C8): "${t}"`, `鍵盤の範囲外（A0〜C8）: "${t}"`) };
      prev = midi;
      notes.push({ midi, name: nameWithOctave(p.note, midi), label: "", hand: "R" });
    }
    notes.sort((a, b) => a.midi - b.midi);
    // a single note or octaves only: no chord detection; name it as spelled (don't turn Ab into G#)
    const pcs = new Set(notes.map((n) => n.midi % 12));
    if (pcs.size === 1) {
      const single = notes[0].name.replace(/-?\d+$/, "");
      return {
        ok: true,
        payload: { input, title: single, source: "notes", tones: notes.map((n) => ({ label: "", name: n.name })), notes, arp, duration, warnings: [] },
      };
    }
    const guess = detectChords(notes.map((n) => n.midi), 3);
    const warnings = guess.length
      ? [((list: string) => msg(`likely chord: ${list}`, `推定コード: ${list}`))(guess.map((g) => `${g.name} ${Math.round(g.prob * 100)}%`).join(", "))]
      : [];
    return {
      ok: true,
      payload: {
        input,
        title: guess[0]?.name ?? notes.map((n) => n.name).join(" "),
        source: "notes",
        tones: notes.map((n) => ({ label: "", name: n.name })),
        notes,
        arp,
        duration,
        warnings,
      },
    };
  }

  const r = parseChord(input);
  if (!r.ok) return r;
  const v = voiceChord(r.chord, { voicing: req.voicing, inversion: req.inversion, prevRight: req.prevRight });
  if (!v.ok) return v;
  const c = r.chord;
  const title = c.name;
  return {
    ok: true,
    payload: {
      input,
      title,
      source: "chord",
      tones: c.tones.map((t) => ({ label: t.label, name: t.name })),
      notes: v.notes,
      arp,
      duration,
      warnings: [...c.notes, ...v.warnings],
      ...(req.inversion ? { inversion: req.inversion } : {}),
    },
  };
}

const ORD = ["", "1st", "2nd", "3rd", "4th", "5th", "6th"];
/** Name for the screen and output (with an inversion: "Dm7 (1st inversion)" / "Dm7（第1転回形）") */
export function titleOf(p: Pick<PlayPayload, "title" | "inversion">): string {
  if (!p.inversion) return p.title;
  return L(`${p.title} (${ORD[p.inversion] ?? `${p.inversion}th`} inversion)`, `${p.title}（第${p.inversion}転回形）`);
}

function clamp(x: number, lo: number, hi: number) {
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : lo;
}
