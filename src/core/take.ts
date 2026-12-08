// MIDI recordings (takes) and their conversion to text an AI (Claude / ChatGPT) can read.
// All times are ms from the start of the recording. Metronome clicks use the same clock (recorded in the same browser)
import { detectChords } from "./detect.ts";
import { L } from "./i18n.ts";
import { mod, nameWithOctave, simplestSpelling } from "./notes.ts";

export type TakeEvent =
  | { t: number; type: "on"; note: number; vel: number }
  | { t: number; type: "off"; note: number }
  | { t: number; type: "pedal"; value: number }; // raw CC64 value (0-127)

export interface Take {
  id: string; // 20261208-101530
  startedAt: string; // ISO
  length: number; // recorded length (ms)
  bpm: number | null; // metronome BPM at the start; null if it was off
  clicks: number[]; // times of metronome clicks
  events: TakeEvent[];
  devices: string[];
}

export const CHORD_WINDOW_MS = 60; // notes pressed within this window count as one chord

const noteName = (m: number) => nameWithOctave(simplestSpelling(mod(m, 12), true), m);
const sec = (ms: number) => `${(ms / 1000).toFixed(3)}s`;
const signed = (n: number) => `${n >= 0 ? "+" : ""}${Math.round(n)}`;

/** Time to beat position. The first click is 1; linear between clicks (follows tempo changes) */
export function beatAt(clicks: number[], bpm: number | null, t: number): { beat: number; beatMs: number } | null {
  if (!clicks.length) return null;
  const fallback = bpm ? 60000 / bpm : clicks.length > 1 ? clicks[1] - clicks[0] : null;
  if (!fallback) return null;
  if (clicks.length === 1 || t < clicks[0]) {
    const ms = clicks.length > 1 ? clicks[1] - clicks[0] : fallback;
    return { beat: 1 + (t - clicks[0]) / ms, beatMs: ms };
  }
  let i = clicks.length - 1;
  while (i > 0 && clicks[i] > t) i--;
  const ms = i + 1 < clicks.length ? clicks[i + 1] - clicks[i] : clicks[i] - clicks[i - 1];
  return { beat: i + 1 + (t - clicks[i]) / ms, beatMs: ms };
}

interface NoteSpan {
  note: number;
  vel: number;
  on: number;
  off: number | null; // null if never released
}

export function noteSpans(events: TakeEvent[]): NoteSpan[] {
  const open = new Map<number, NoteSpan>();
  const out: NoteSpan[] = [];
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    if (e.type === "on") {
      const prev = open.get(e.note);
      if (prev) prev.off = e.t;
      const s: NoteSpan = { note: e.note, vel: e.vel, on: e.t, off: null };
      open.set(e.note, s);
      out.push(s);
    } else if (e.type === "off") {
      const s = open.get(e.note);
      if (s) {
        s.off = e.t;
        open.delete(e.note);
      }
    }
  }
  return out;
}

/** Reduce CC64 values to down/up changes (64 or more = down) */
export function pedalChanges(events: TakeEvent[]): { t: number; down: boolean }[] {
  const out: { t: number; down: boolean }[] = [];
  let down = false;
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    if (e.type !== "pedal") continue;
    const d = e.value >= 64;
    if (d !== down) out.push({ t: e.t, down: d });
    down = d;
  }
  return out;
}

/** Group notes whose onsets are within CHORD_WINDOW_MS */
export function groupOnsets(spans: NoteSpan[]): NoteSpan[][] {
  const groups: NoteSpan[][] = [];
  for (const s of [...spans].sort((a, b) => a.on - b.on || a.note - b.note)) {
    const g = groups[groups.length - 1];
    if (g && s.on - g[0].on <= CHORD_WINDOW_MS) g.push(s);
    else groups.push([s]);
  }
  return groups;
}

/** Text for an AI to read: time, beat, offset, notes, velocity, length and pedal, one event per line */
export function formatTake(take: Take): string {
  const spans = noteSpans(take.events);
  const groups = groupOnsets(spans);
  const pedals = pedalChanges(take.events);
  const hasBeat = take.clicks.length > 0;
  const lenOf = (s: NoteSpan) => {
    const end = s.off ?? take.length;
    if (hasBeat) {
      const a = beatAt(take.clicks, take.bpm, s.on)!;
      const b = beatAt(take.clicks, take.bpm, end)!;
      return `${(b.beat - a.beat).toFixed(2)}${s.off === null ? "+" : ""}`;
    }
    return `${((end - s.on) / 1000).toFixed(2)}${s.off === null ? "+" : ""}`;
  };
  const pos = (t: number) => {
    const b = beatAt(take.clicks, take.bpm, t);
    if (!b) return { beat: "-", dev: "-", devMs: null as number | null };
    const q = Math.round(b.beat * 4) / 4;
    const devMs = (b.beat - q) * b.beatMs;
    return { beat: b.beat.toFixed(2), dev: `${signed(devMs)}ms`, devMs };
  };

  const head = [
    L(
      `Recording ${take.id} (${(take.length / 1000).toFixed(1)} s, MIDI: ${take.devices.length ? take.devices.join(", ") : "unknown"})`,
      `録音 ${take.id}（${(take.length / 1000).toFixed(1)}秒、MIDI: ${take.devices.length ? take.devices.join(", ") : "不明"}）`,
    ),
    hasBeat
      ? L(
          `Metronome: BPM ${take.bpm ?? "?"}, ${take.clicks.length} clicks (first at ${sec(take.clicks[0])}). Beats count from the first click as 1.00 (2.50 = the "and" of beat 2)`,
          `メトロノーム: BPM ${take.bpm ?? "?"}、クリック ${take.clicks.length}回（最初 ${sec(take.clicks[0])}）。拍は最初のクリックを 1.00 として数える（2.50 = 2拍目の裏）`,
        )
      : L("Metronome: off (no beats or timing offsets, only times)", "メトロノーム: なし（拍とずれは出せない。時刻だけ）"),
    hasBeat
      ? L(
          "Off = difference from the nearest 1/4 beat (+ late, - early). Len = how long the key was held (beats; + means still held at the end)",
          "ずれ = 一番近い 1/4 拍からの差（+ は遅れ、- は早い）。長さ = 鍵盤を押していた長さ（拍、+ は録音の終わりまで押していた）",
        )
      : L("Len = how long the key was held (seconds; + means still held at the end)", "長さ = 鍵盤を押していた秒数（+ は録音の終わりまで押していた）"),
    L(
      `Chord = notes pressed within ${CHORD_WINDOW_MS} ms. The per-note numbers are delays from the first note of the chord (ms)`,
      `和音 = ${CHORD_WINDOW_MS}ms 以内に押された音。各音の数字は和音の最初の音からの遅れ（ms）`,
    ),
    "",
  ];

  type Row = { t: number; text: string };
  const rows: Row[] = [];
  const devs: number[] = [];
  for (const g of groups) {
    const p = pos(g[0].on);
    if (p.devMs !== null) devs.push(p.devMs);
    const ns = [...g].sort((a, b) => a.note - b.note);
    let what: string;
    if (ns.length === 1) {
      what = L(`note ${noteName(ns[0].note)}  vel ${ns[0].vel}  len ${lenOf(ns[0])}`, `単音 ${noteName(ns[0].note)}  強さ ${ns[0].vel}  長さ ${lenOf(ns[0])}`);
    } else {
      const top = detectChords(ns.map((s) => s.note))[0];
      const offs = ns.map((s) => signed(s.on - g[0].on)).join("/");
      const names = ns.map((s) => noteName(s.note)).join(" ");
      const vels = ns.map((s) => s.vel).join("/");
      const lens = ns.map(lenOf).join("/");
      what = L(
        `chord ${names}${top ? ` (${top.name})` : ""}  per note ${offs}ms  vel ${vels}  len ${lens}`,
        `和音 ${names}${top ? `（${top.name}）` : ""}  各音 ${offs}ms  強さ ${vels}  長さ ${lens}`,
      );
    }
    rows.push({ t: g[0].on, text: `${sec(g[0].on).padEnd(9)}${p.beat.padEnd(8)}${p.dev.padEnd(8)}${what}` });
  }
  for (const c of pedals) {
    const p = pos(c.t);
    rows.push({ t: c.t, text: `${sec(c.t).padEnd(9)}${p.beat.padEnd(8)}${p.dev.padEnd(8)}${c.down ? L("pedal down", "ペダル 踏む") : L("pedal up", "ペダル 離す")}` });
  }
  rows.sort((a, b) => a.t - b.t);

  const header = L(`${"time".padEnd(9)}${"beat".padEnd(8)}${"off".padEnd(8)}event`, `${"時刻".padEnd(7)}${"拍".padEnd(7)}${"ずれ".padEnd(6)}内容`);
  const body = rows.length ? [header, ...rows.map((r) => r.text)] : [L("(no notes or pedal)", "（音もペダルも入っていない）")];
  const chordsN = groups.filter((g) => g.length > 1).length;
  const tail = [
    "",
    (() => {
      const downs = pedals.filter((p) => p.down).length;
      const avg = devs.length ? signed(devs.reduce((a, b) => a + b, 0) / devs.length) : "";
      const abs = devs.length ? Math.round(devs.reduce((a, b) => a + Math.abs(b), 0) / devs.length) : 0;
      return L(
        `Summary: ${spans.length} notes (${chordsN} chords, ${groups.length - chordsN} single notes), pedal down ${downs} times` +
          (devs.length ? `, offset mean ${avg}ms (mean absolute ${abs}ms)` : ""),
        `まとめ: 音 ${spans.length}個（和音 ${chordsN}、単音 ${groups.length - chordsN}）、ペダル 踏む ${downs}回` +
          (devs.length ? `、ずれ 平均 ${avg}ms（絶対値の平均 ${abs}ms）` : ""),
      );
    })(),
  ];
  return [...head, ...body, ...tail].join("\n");
}

/** Validate a recording sent by the browser and normalize it to Take events */
export function sanitizeEvents(raw: unknown, maxT: number): TakeEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: TakeEvent[] = [];
  const int7 = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 127;
  for (const e of raw.slice(0, 20000)) {
    const t = Number(e?.t);
    if (!Number.isFinite(t) || t < -1000 || t > maxT + 1000) continue;
    const tt = Math.round(t * 10) / 10;
    if (e.type === "on" && int7(e.note) && int7(e.vel)) out.push({ t: tt, type: "on", note: e.note, vel: e.vel });
    else if (e.type === "off" && int7(e.note)) out.push({ t: tt, type: "off", note: e.note });
    else if (e.type === "pedal" && int7(e.value)) out.push({ t: tt, type: "pedal", value: e.value });
  }
  return out.sort((a, b) => a.t - b.t);
}
