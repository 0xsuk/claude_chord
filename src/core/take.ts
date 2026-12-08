// MIDI の録音（テイク）と、それを AI（Claude / ChatGPT）が読むための文字への変換。
// 時刻はすべて録音開始からの ms。メトロノームのクリック時刻も同じ時計で持つ（同じブラウザで記録するため）
import { detectChords } from "./detect.ts";
import { mod, nameWithOctave, simplestSpelling } from "./notes.ts";

export type TakeEvent =
  | { t: number; type: "on"; note: number; vel: number }
  | { t: number; type: "off"; note: number }
  | { t: number; type: "pedal"; value: number }; // CC64 の生の値（0〜127）

export interface Take {
  id: string; // 20261208-101530
  startedAt: string; // ISO
  length: number; // 録音した長さ（ms）
  bpm: number | null; // 録音開始時のメトロノーム。止まっていれば null
  clicks: number[]; // メトロノームが鳴った時刻
  events: TakeEvent[];
  devices: string[];
}

export const CHORD_WINDOW_MS = 60; // これ以内に押された音は1つの和音として扱う

const noteName = (m: number) => nameWithOctave(simplestSpelling(mod(m, 12), true), m);
const sec = (ms: number) => `${(ms / 1000).toFixed(3)}s`;
const signed = (n: number) => `${n >= 0 ? "+" : ""}${Math.round(n)}`;

/** 時刻を拍の位置に直す。最初のクリックが 1。クリックの間は線形に補う（途中でテンポが変わっても合う） */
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
  off: number | null; // 離していなければ null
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

/** CC64 の値の列を、踏む・離すの切り替わりだけにする（64 以上が踏んでいる） */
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

/** 押した時刻が CHORD_WINDOW_MS 以内の音をまとめる */
export function groupOnsets(spans: NoteSpan[]): NoteSpan[][] {
  const groups: NoteSpan[][] = [];
  for (const s of [...spans].sort((a, b) => a.on - b.on || a.note - b.note)) {
    const g = groups[groups.length - 1];
    if (g && s.on - g[0].on <= CHORD_WINDOW_MS) g.push(s);
    else groups.push([s]);
  }
  return groups;
}

/** AI が読むための文字。時刻・拍・ずれ・音・強さ・長さ・ペダルを1行ずつ */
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
    `録音 ${take.id}（${(take.length / 1000).toFixed(1)}秒、MIDI: ${take.devices.length ? take.devices.join(", ") : "不明"}）`,
    hasBeat
      ? `メトロノーム: BPM ${take.bpm ?? "?"}、クリック ${take.clicks.length}回（最初 ${sec(take.clicks[0])}）。拍は最初のクリックを 1.00 として数える（2.50 = 2拍目の裏）`
      : "メトロノーム: なし（拍とずれは出せない。時刻だけ）",
    hasBeat ? "ずれ = 一番近い 1/4 拍からの差（+ は遅れ、- は早い）。長さ = 鍵盤を押していた長さ（拍、+ は録音の終わりまで押していた）" : "長さ = 鍵盤を押していた秒数（+ は録音の終わりまで押していた）",
    `和音 = ${CHORD_WINDOW_MS}ms 以内に押された音。各音の数字は和音の最初の音からの遅れ（ms）`,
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
      what = `単音 ${noteName(ns[0].note)}  強さ ${ns[0].vel}  長さ ${lenOf(ns[0])}`;
    } else {
      const top = detectChords(ns.map((s) => s.note))[0];
      const offs = ns.map((s) => signed(s.on - g[0].on)).join("/");
      what =
        `和音 ${ns.map((s) => noteName(s.note)).join(" ")}${top ? `（${top.name}）` : ""}` +
        `  各音 ${offs}ms  強さ ${ns.map((s) => s.vel).join("/")}  長さ ${ns.map(lenOf).join("/")}`;
    }
    rows.push({ t: g[0].on, text: `${sec(g[0].on).padEnd(9)}${p.beat.padEnd(8)}${p.dev.padEnd(8)}${what}` });
  }
  for (const c of pedals) {
    const p = pos(c.t);
    rows.push({ t: c.t, text: `${sec(c.t).padEnd(9)}${p.beat.padEnd(8)}${p.dev.padEnd(8)}ペダル ${c.down ? "踏む" : "離す"}` });
  }
  rows.sort((a, b) => a.t - b.t);

  const body = rows.length ? [`${"時刻".padEnd(7)}${"拍".padEnd(7)}${"ずれ".padEnd(6)}内容`, ...rows.map((r) => r.text)] : ["（音もペダルも入っていない）"];
  const chordsN = groups.filter((g) => g.length > 1).length;
  const tail = [
    "",
    `まとめ: 音 ${spans.length}個（和音 ${chordsN}、単音 ${groups.length - chordsN}）、ペダル 踏む ${pedals.filter((p) => p.down).length}回` +
      (devs.length ? `、ずれ 平均 ${signed(devs.reduce((a, b) => a + b, 0) / devs.length)}ms（絶対値の平均 ${Math.round(devs.reduce((a, b) => a + Math.abs(b), 0) / devs.length)}ms）` : ""),
  ];
  return [...head, ...body, ...tail].join("\n");
}

/** ブラウザから届いた録音を検めて、Take の形に揃える */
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
