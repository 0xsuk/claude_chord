// ローカルサーバー。静的ファイル配信 + SSE でブラウザへコードを送る。
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { formatTake, sanitizeEvents, type Take } from "../core/take.ts";
import { type PlayPayload, type PlayRequest, type ProgressionRequest, parseBeats, resolvePlay, splitChordBeats } from "../core/request.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const PUBLIC = join(ROOT, "public");
const RECORDINGS = join(ROOT, "recordings");
export const PORT = Number(process.env.CLAUDE_CHORD_PORT ?? 5175);
const HOST = "127.0.0.1";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json",
  ".mp3": "audio/mpeg",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

interface ClientInfo {
  res: ServerResponse;
  audioReady: boolean;
  midiInputs: string[];
  midiEvents: number;
  lastSeen: number;
}

const clients = new Map<string, ClientInfo>();
let current: PlayPayload | null = null;
let nextId = 1;

// ---- 進行（コードごとに拍数を持ち、BPM に合わせて順に鳴らす） ----
// タイミングはサーバーが持つ。ブラウザのボタンやドラッグ、CLI はここへ命令を送るだけ
interface Progression {
  id: number;
  items: Omit<PlayPayload, "id">[];
  names: string[];
  lengths: number[]; // 各コードの拍数（1/4拍刻み）
  bpm: number;
  loop: boolean;
  index: number; // 今のコード
  playing: boolean;
  stepStartedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  quiz: boolean;
}
let prog: Progression | null = null;
let nextProgId = 1;

const BPM_MIN = 20;
const BPM_MAX = 300;
const secondsAt = (p: Progression, i: number) => (p.lengths[i] * 60) / p.bpm;

// クイズ（1コード）は答えを出すまで4拍ごとに鳴らし続ける
const QUIZ_BEATS = 4;
const QUIZ_BPM = 80;
let quizTimer: ReturnType<typeof setInterval> | null = null;

function stopQuizLoop() {
  if (quizTimer) clearInterval(quizTimer);
  quizTimer = null;
}

function startQuizLoop() {
  stopQuizLoop();
  const sec = (QUIZ_BEATS * 60) / QUIZ_BPM;
  if (current) current = { ...current, duration: sec };
  quizTimer = setInterval(() => {
    if (!current?.quiz || current.sequence) return stopQuizLoop();
    broadcast("chord", { ...current, replay: true });
  }, sec * 1000);
}

function stopProgression() {
  stopQuizLoop();
  if (prog?.timer) clearTimeout(prog.timer);
  prog = null;
}

function progressionInfo() {
  if (!prog) return null;
  return {
    chords: prog.names,
    lengths: prog.lengths,
    now: prog.index,
    bpm: prog.bpm,
    each: secondsAt(prog, prog.index),
    loop: prog.loop,
    playing: prog.playing,
    quiz: prog.quiz,
  };
}

function startProgression(req: ProgressionRequest): { ok: true; names: string[] } | { ok: false; error: string } {
  const raw = Array.isArray(req.chords) ? req.chords.map(String).filter((c) => c.trim()) : [];
  if (raw.length < 2) return { ok: false, error: "進行にはコードが2つ以上いる" };
  const defBeats = req.beats === undefined ? 2 : parseBeats(String(req.beats));
  if (defBeats === null) return { ok: false, error: `--beats が読めない: ${req.beats}（1/4拍刻み、0.25〜16）` };
  const items: Omit<PlayPayload, "id">[] = [];
  const lengths: number[] = [];
  let prevRight: number[] | undefined; // 前のコードの右手。ボイスリーディングに使う
  for (let i = 0; i < raw.length; i++) {
    const { chord, beats } = splitChordBeats(raw[i]);
    const len = beats === undefined ? defBeats : parseBeats(beats);
    if (len === null) return { ok: false, error: `${i + 1}個目の "${raw[i]}": 拍数は1/4拍刻みで 0.25〜16（例 :3 :1/2 :0.75）` };
    const r = resolvePlay({ input: chord, voicing: req.voicing, arp: req.arp, prevRight, asNotes: req.asNotes });
    if (!r.ok) return { ok: false, error: `${i + 1}個目の "${chord}": ${r.error}` };
    prevRight = r.payload.notes.filter((n) => n.hand === "R").map((n) => n.midi);
    items.push(r.payload);
    lengths.push(len);
  }
  let bpm = Number(req.bpm);
  if (!Number.isFinite(bpm) || bpm <= 0) {
    // --each（秒）は既定の拍数1コードぶんの秒数として BPM に直す。どちらもなければ BPM 80
    bpm = req.each ? (defBeats * 60) / Number(req.each) : 80;
  }
  bpm = Math.min(BPM_MAX, Math.max(BPM_MIN, bpm));
  stopProgression();
  prog = {
    id: nextProgId++,
    items,
    names: items.map((it) => it.title),
    lengths,
    bpm,
    loop: !!req.loop || !!req.quiz, // クイズはループ
    index: 0,
    playing: true,
    stepStartedAt: 0,
    timer: null,
    quiz: !!req.quiz,
  };
  playStep(true);
  return { ok: true, names: prog.names };
}

/** 今の index のコードを送る。sound=true なら鳴らす。再生中なら次のコードを予約する */
function playStep(sound: boolean) {
  const p = prog;
  if (!p) return;
  if (p.timer) clearTimeout(p.timer);
  p.timer = null;
  const each = secondsAt(p, p.index);
  current = {
    ...p.items[p.index],
    duration: each,
    id: nextId++,
    sequence: p.names,
    lengths: p.lengths,
    index: p.index,
    progId: p.id,
    each,
    loop: p.loop,
    playing: p.playing,
    bpm: p.bpm,
    quiz: p.quiz,
  };
  broadcast("chord", { ...current, replay: sound });
  p.stepStartedAt = Date.now();
  if (p.playing) scheduleNext(each * 1000);
}

function scheduleNext(ms: number) {
  const p = prog;
  if (!p) return;
  if (p.timer) clearTimeout(p.timer);
  p.timer = setTimeout(() => {
    if (prog !== p || !p.playing) return;
    const last = p.index === p.items.length - 1;
    if (last && !p.loop) {
      // 最後まで行ったら止まる。表示と四角はそのまま残す
      p.playing = false;
      playStep(false);
      return;
    }
    p.index = last ? 0 : p.index + 1;
    playStep(true);
  }, ms);
}

/** 今のコードの残り時間を、テンポや拍数の変更に合わせて計算し直す */
function rescheduleCurrent() {
  const p = prog;
  if (!p || !p.playing) return;
  const elapsed = Date.now() - p.stepStartedAt;
  scheduleNext(Math.max(0, secondsAt(p, p.index) * 1000 - elapsed));
}

type ProgControl =
  | { action: "pause" }
  | { action: "resume" }
  | { action: "toggle" }
  | { action: "jump"; index: number }
  | { action: "bpm"; bpm: number }
  | { action: "length"; index: number; beats: number | string };

function controlProgression(c: ProgControl): { ok: true } | { ok: false; error: string } {
  const p = prog;
  if (!p) return { ok: false, error: "進行を再生していない" };
  let action = c.action;
  if (action === "toggle") action = p.playing ? "pause" : "resume";
  const checkIndex = (v: unknown) => {
    const i = Math.floor(Number(v));
    return i >= 0 && i < p.items.length ? i : null;
  };
  if (action === "pause") {
    if (!p.playing) return { ok: true };
    p.playing = false;
    playStep(false); // 音を止め、表示を「停止中」に
  } else if (action === "resume") {
    if (p.playing) return { ok: true };
    // 最後で止まっていたら頭から
    if (!p.loop && p.index === p.items.length - 1) p.index = 0;
    p.playing = true;
    playStep(true);
  } else if (action === "jump") {
    const i = checkIndex((c as { index: number }).index);
    if (i === null) return { ok: false, error: `番号は 1〜${p.items.length}（このコード進行は${p.items.length}コード）` };
    p.index = i;
    // 停止中ならそのコードだけ鳴らす。再生中ならそこから進行を続ける
    playStep(true);
  } else if (action === "bpm") {
    const bpm = Number((c as { bpm: number }).bpm);
    if (!Number.isFinite(bpm)) return { ok: false, error: "bpm が数字でない" };
    p.bpm = Math.min(BPM_MAX, Math.max(BPM_MIN, Math.round(bpm)));
    rescheduleCurrent();
    broadcast("progstate", progressionInfo());
  } else if (action === "length") {
    const cc = c as { index: number; beats: number | string };
    const i = checkIndex(cc.index);
    if (i === null) return { ok: false, error: `番号は 1〜${p.items.length}` };
    const len = parseBeats(String(cc.beats));
    if (len === null) return { ok: false, error: "拍数は1/4拍刻みで 0.25〜16（例 3, 1/2, 0.75）" };
    p.lengths = p.lengths.map((x, k) => (k === i ? len : x));
    if (i === p.index) rescheduleCurrent();
    broadcast("progstate", progressionInfo());
  } else {
    return { ok: false, error: `不明な操作: ${action}` };
  }
  return { ok: true };
}

function send(c: ClientInfo, event: string, data: unknown) {
  c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function broadcast(event: string, data: unknown, except?: string) {
  for (const [id, c] of clients) if (id !== except) send(c, event, data);
}

// 押さえている MIDI の音を、ほかのブラウザ（別の端末で開いた画面）に流す。
// 画面どうしで共有するだけ。status や CLI、ChatGPT 用の入口には出さない（MIDI の中身は Claude に渡さない）
type MidiShare = { from: string; seq: number; notes: number[]; pedal: boolean };
const midiShares = new Map<string, MidiShare>();
function shareMidi(m: MidiShare) {
  if (m.notes.length || m.pedal) midiShares.set(m.from, m);
  else midiShares.delete(m.from);
  broadcast("midi", m, m.from);
}

// ---- メトロノーム ----
// 鳴らすのは各ブラウザ。サーバーは「BPM いくつで鳴らしているか」だけ持って配る
type Metro = { on: boolean; bpm: number };
let metro: Metro = { on: false, bpm: 80 };
function setMetro(m: Partial<Metro>): Metro {
  const bpm = m.bpm === undefined ? metro.bpm : Number(m.bpm);
  if (!Number.isFinite(bpm)) throw new Error("bpm が数字でない");
  metro = { on: m.on ?? metro.on, bpm: Math.min(BPM_MAX, Math.max(BPM_MIN, Math.round(bpm))) };
  broadcast("metro", metro);
  return metro;
}

// ---- MIDI の録音 ----
// 録るのは各ブラウザ（Web MIDI の時刻とメトロノームのクリックを同じ時計で記録できるため）。
// サーバーは開始と終了を配り、届いた録音のうち音が一番多いものを recordings/<id>.json に保存する。
// 録音は Claude や ChatGPT に読ませるためのもの（ユーザーが頼んだとき）。リアルタイムの共有とは別
const REC_MAX_SEC = 300;
interface Recording {
  id: string;
  startedAt: number;
  sec: number;
  bpm: number | null;
  timer: ReturnType<typeof setTimeout>;
  waiting: Set<string>; // まだ録音を送ってきていないブラウザ
  uploads: Take[];
  stopping: boolean;
  done: Promise<Take | null>;
  finish: (t: Take | null) => void;
}
let rec: Recording | null = null;
let lastTake: Take | null = null;

function recId(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function recInfo() {
  if (!rec) return null;
  const elapsed = (Date.now() - rec.startedAt) / 1000;
  return { id: rec.id, sec: rec.sec, elapsed: Math.round(elapsed * 10) / 10, bpm: rec.bpm };
}

function startRec(sec: number, bpm?: number): { ok: true; id: string; sec: number; bpm: number | null } | { ok: false; error: string } {
  if (rec) return { ok: false, error: `録音中（${rec.id}）。先に止める` };
  if (!clients.size) return { ok: false, error: "ブラウザが開いていない（MIDI はブラウザで受けるので、./chord open が要る）" };
  if (!Number.isFinite(sec) || sec < 1 || sec > REC_MAX_SEC) return { ok: false, error: `秒数は 1〜${REC_MAX_SEC}` };
  if (bpm !== undefined) setMetro({ on: true, bpm });
  let finish!: (t: Take | null) => void;
  const done = new Promise<Take | null>((r) => (finish = r));
  const id = recId();
  rec = {
    id,
    startedAt: Date.now(),
    sec,
    bpm: metro.on ? metro.bpm : null,
    timer: setTimeout(() => void stopRec(), sec * 1000),
    waiting: new Set(clients.keys()),
    uploads: [],
    stopping: false,
    done,
    finish,
  };
  broadcast("rec", { action: "start", id, sec });
  return { ok: true, id, sec, bpm: rec.bpm };
}

/** 録音を止め、ブラウザからの録音が届くのを待って（最大4秒）保存する */
async function stopRec(): Promise<Take | null> {
  const r = rec;
  if (!r) return null;
  clearTimeout(r.timer);
  if (r.stopping) return r.done;
  r.stopping = true;
  broadcast("rec", { action: "stop", id: r.id });
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && [...r.waiting].some((id) => clients.has(id))) await new Promise((ok) => setTimeout(ok, 50));
  const notes = (t: Take) => t.events.filter((e) => e.type === "on").length;
  const best = [...r.uploads].sort((a, b) => notes(b) - notes(a) || b.devices.length - a.devices.length || b.events.length - a.events.length)[0] ?? null;
  if (best) {
    await mkdir(RECORDINGS, { recursive: true });
    await writeFile(join(RECORDINGS, `${best.id}.json`), JSON.stringify(best) + "\n");
    lastTake = best;
  }
  rec = null;
  r.finish(best);
  broadcast("rec", { action: "saved", id: r.id, notes: best ? notes(best) : 0 });
  return best;
}

function acceptUpload(b: any): string | null {
  const r = rec;
  if (!r || b.recId !== r.id) return "録音中ではない（もう保存した）";
  const from = String(b.id ?? "");
  if (!r.waiting.has(from)) return "このブラウザの録音はもう届いている";
  r.waiting.delete(from);
  const length = Math.min(REC_MAX_SEC * 1000 + 5000, Math.max(0, Number(b.length) || 0));
  const clicks = (Array.isArray(b.clicks) ? b.clicks : [])
    .map(Number)
    .filter((t: number) => Number.isFinite(t) && t >= -1000 && t <= length)
    .slice(0, 5000)
    .map((t: number) => Math.round(t * 10) / 10);
  r.uploads.push({
    id: r.id,
    startedAt: new Date(r.startedAt).toISOString(),
    length,
    bpm: clicks.length ? (Number(b.bpm) || r.bpm) : null,
    clicks,
    events: sanitizeEvents(b.events, length),
    devices: Array.isArray(b.devices) ? b.devices.map(String).slice(0, 8) : [],
  });
  return null;
}

async function loadTake(id?: string): Promise<Take | null> {
  if (!id) {
    if (lastTake) return lastTake;
    const list = await listTakes();
    if (!list.length) return null;
    id = list[list.length - 1];
  }
  if (!/^[0-9]{8}-[0-9]{6}$/.test(id)) return null;
  try {
    return JSON.parse(await readFile(join(RECORDINGS, `${id}.json`), "utf8")) as Take;
  } catch {
    return null;
  }
}

async function listTakes(): Promise<string[]> {
  try {
    return (await readdir(RECORDINGS)).filter((f) => /^[0-9]{8}-[0-9]{6}\.json$/.test(f)).map((f) => f.slice(0, -5)).sort();
  } catch {
    return [];
  }
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const ch of req) {
    size += (ch as Buffer).length;
    if (size > 4_000_000) throw new Error("送られたデータが大きすぎる");
    chunks.push(ch as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function status() {
  const list = [...clients.values()];
  return {
    ok: true,
    browsers: list.length,
    audioReady: list.filter((c) => c.audioReady).length,
    midiInputs: [...new Set(list.flatMap((c) => c.midiInputs))],
    midiEvents: list.reduce((a, c) => a + c.midiEvents, 0),
    current: current ? { title: current.title, notes: current.notes.map((n) => n.name), quiz: !!current.quiz } : null,
    progression: progressionInfo(),
    metro,
    rec: recInfo(),
  };
}

async function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  let p = decodeURIComponent(url.pathname);
  if (p === "/") p = "/index.html";
  const file = normalize(join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) return json(res, 403, { error: "forbidden" });
  try {
    const st = await stat(file);
    if (!st.isFile()) throw new Error();
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": p.startsWith("/samples/") ? "max-age=86400" : "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    json(res, 404, { error: "not found" });
  }
}

export async function buildClient() {
  await build({
    entryPoints: [join(ROOT, "src/web/main.ts")],
    bundle: true,
    format: "esm",
    target: "es2022",
    outfile: join(PUBLIC, "app.js"),
    sourcemap: true,
    logLevel: "warning",
  });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (req.method === "GET" && url.pathname === "/events") {
      const id = url.searchParams.get("id") ?? String(Math.random());
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      const info: ClientInfo = { res, audioReady: false, midiInputs: [], midiEvents: 0, lastSeen: Date.now() };
      clients.set(id, info);
      if (current) send(info, "chord", { ...current, replay: false });
      send(info, "metro", metro);
      for (const m of midiShares.values()) if (m.from !== id) send(info, "midi", m);
      req.on("close", () => {
        clients.delete(id);
        if (midiShares.has(id)) shareMidi({ from: id, seq: Number.MAX_SAFE_INTEGER, notes: [], pedal: false });
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/progression/control") {
      const r = controlProgression((await readJson(req)) as ProgControl);
      return json(res, r.ok ? 200 : 400, r.ok ? status() : r);
    }
    if (req.method === "POST" && url.pathname === "/api/progression") {
      const r = startProgression((await readJson(req)) as ProgressionRequest);
      if (!r.ok) return json(res, 400, r);
      return json(res, 200, { ...status(), started: r.names });
    }
    if (req.method === "POST" && url.pathname === "/api/play") {
      const body = (await readJson(req)) as PlayRequest;
      const r = resolvePlay(body);
      if (!r.ok) return json(res, 400, { ok: false, error: r.error });
      stopProgression();
      current = { ...r.payload, id: nextId++, quiz: !!body.quiz };
      if (current.quiz) startQuizLoop();
      broadcast("chord", { ...current, replay: true });
      return json(res, 200, { ...status(), played: current });
    }
    if (req.method === "POST" && url.pathname === "/api/parse") {
      const r = resolvePlay((await readJson(req)) as PlayRequest);
      return json(res, r.ok ? 200 : 400, r.ok ? { ok: true, parsed: r.payload } : r);
    }
    if (req.method === "POST" && url.pathname === "/api/reveal") {
      // クイズの答えを出す。音は鳴らし直さない
      stopQuizLoop();
      if (prog) prog.quiz = false;
      if (current) {
        current = { ...current, quiz: false };
        broadcast("chord", { ...current, replay: false });
      }
      return json(res, 200, status());
    }
    if (req.method === "POST" && url.pathname === "/api/clear") {
      stopProgression();
      current = null;
      broadcast("clear", {});
      return json(res, 200, status());
    }
    if (req.method === "POST" && url.pathname === "/api/midi") {
      const b = await readJson(req);
      const from = String(b.id ?? "");
      if (!clients.has(from)) return json(res, 400, { error: "unknown client" });
      const notes = (Array.isArray(b.notes) ? b.notes : [])
        .map(Number)
        .filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 127)
        .slice(0, 32);
      shareMidi({ from, seq: Number(b.seq) || 0, notes, pedal: !!b.pedal });
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/metro") {
      const b = await readJson(req);
      setMetro({ on: b.on === undefined ? undefined : !!b.on, bpm: b.bpm === undefined ? undefined : Number(b.bpm) });
      return json(res, 200, status());
    }
    if (req.method === "POST" && url.pathname === "/api/rec/start") {
      const b = await readJson(req);
      const r = startRec(b.sec === undefined ? 30 : Number(b.sec), b.bpm === undefined ? undefined : Number(b.bpm));
      return json(res, r.ok ? 200 : 400, r);
    }
    if (req.method === "POST" && url.pathname === "/api/rec/stop") {
      if (!rec) return json(res, 400, { ok: false, error: "録音していない" });
      const t = await stopRec();
      return json(res, 200, { ok: true, take: t, text: t ? formatTake(t) : null });
    }
    if (req.method === "POST" && url.pathname === "/api/rec/wait") {
      // 録音が終わって保存されるまで待つ（CLI の ./chord rec <秒> 用）
      if (!rec) return json(res, 400, { ok: false, error: "録音していない" });
      const t = await rec.done;
      return json(res, 200, { ok: true, take: t, text: t ? formatTake(t) : null });
    }
    if (req.method === "POST" && url.pathname === "/api/rec/upload") {
      const e = acceptUpload(await readJson(req));
      return json(res, e ? 400 : 200, e ? { ok: false, error: e } : { ok: true });
    }
    if (req.method === "GET" && url.pathname === "/api/rec/take") {
      const t = await loadTake(url.searchParams.get("id") || undefined);
      if (!t) return json(res, 404, { ok: false, error: "録音がない" });
      return json(res, 200, { ok: true, take: t, text: formatTake(t), recording: recInfo() });
    }
    if (req.method === "GET" && url.pathname === "/api/rec/list") {
      const takes = await listTakes();
      const items = [];
      // 画面の一覧用に、長さと音の数も付ける（新しい順）
      for (const id of [...takes].reverse()) {
        const t = await loadTake(id);
        if (t) items.push({ id, length: t.length, notes: t.events.filter((e) => e.type === "on").length, bpm: t.bpm });
      }
      return json(res, 200, { ok: true, takes, items, recording: recInfo() });
    }
    if (req.method === "POST" && url.pathname === "/api/client-status") {
      const b = await readJson(req);
      const c = clients.get(String(b.id));
      if (c) {
        c.audioReady = !!b.audioReady;
        c.midiInputs = Array.isArray(b.midiInputs) ? b.midiInputs.map(String).slice(0, 16) : [];
        c.midiEvents = Number(b.midiEvents) || 0;
        c.lastSeen = Date.now();
      }
      return json(res, 200, { ok: true });
    }
    if (req.method === "GET" && url.pathname === "/api/status") return json(res, 200, status());
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res);
    json(res, 405, { error: "method not allowed" });
  } catch (e) {
    json(res, 500, { ok: false, error: String((e as Error)?.message ?? e) });
  }
}

// SSE の接続維持
setInterval(() => {
  for (const c of clients.values()) c.res.write(": ping\n\n");
}, 15000).unref();

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildClient();
  createServer(handle).listen(PORT, HOST, () => {
    console.log(`claude_chord: http://localhost:${PORT}`);
  });
}
