// Entry point for playing by curl, e.g. from ChatGPT Work (live voice chat).
// Listens on 127.0.0.1 and is reached from outside only through the ngrok tunnel.
// Started with `./chord remote start` (src/cli/remote.ts), which also starts ngrok and prints the URL.
// Only play / stop / status style operations and the WebUI are exposed; the app server's API is not exposed as is.
//
// Path: ChatGPT Work -> curl in its container -> https://<ngrok domain>/p/<token>/... -> this gateway -> app server (127.0.0.1:5175) -> SSE -> browser
//
//   GET /p/<token>/play?chord=Am7                          one chord (voicing= arp=1 also work)
//   GET /p/<token>/play?chords=Dm7,G7:4,CM7&bpm=90&loop=1  progression (:beats; commas inside parentheses don't split)
//   GET /p/<token>/play?notes=C4,D4,E4:2,C4+E4+G4&bpm=100  notes in order (+ or space makes a chord)
//   GET /p/<token>/quiz?level=2   random quiz    /reveal  show the answer
//   GET /p/<token>/pause /resume /toggle /jump?n=3 /bpm?v=120 /len?n=3&beats=1/2   progression controls
//   GET /p/<token>/check?chord=Am7   parse only (no sound)
//   GET /p/<token>/stop    GET /p/<token>/status
//   GET /p/<token>/metro?bpm=100   metronome (off=1 stops it)
//   GET /p/<token>/rec?sec=10&bpm=100   start a MIDI recording (returns at once)  /recstop  stop and return it
//   GET /p/<token>/take?id=...    a recording (latest by default; while recording, the time left)
//   GET /p/<token>/ui/      the WebUI itself (open in a browser on another device; /p/<token> redirects here)
//
// The token is in ~/.config/claude-chord/remote-token (chmod 600). Never in the repository.
import { L, tr, type Msg } from "../core/i18n.ts";
import { titleOf } from "../core/request.ts";
import { initNodeLang } from "../node/lang.ts";
import { chordStart } from "../node/proc.ts";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomQuizChord } from "../core/quiz.ts";
import { VOICINGS } from "../core/voicing.ts";

initNodeLang();
const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const APP = `http://127.0.0.1:${Number(process.env.CLAUDE_CHORD_PORT ?? 5175)}`;
const PORT = Number(process.env.CLAUDE_CHORD_REMOTE_PORT ?? 5190);
const TOKEN_FILE = process.env.CLAUDE_CHORD_REMOTE_TOKEN_FILE ?? join(homedir(), ".config/claude-chord/remote-token");
const LOG = join(ROOT, ".run/remote.jsonl");

const MAX_ITEMS = 64;
const MAX_PARAM = 1000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 60; // 60 per minute (so a runaway loop can't keep it playing)

function loadToken(): string {
  if (!existsSync(TOKEN_FILE)) {
    mkdirSync(dirname(TOKEN_FILE), { recursive: true });
    writeFileSync(TOKEN_FILE, randomBytes(16).toString("hex") + "\n", { mode: 0o600 });
  }
  chmodSync(TOKEN_FILE, 0o600);
  const t = readFileSync(TOKEN_FILE, "utf8").trim();
  if (!/^[A-Za-z0-9_-]{16,}$/.test(t)) throw new Error(L(`The token in ${TOKEN_FILE} is too short or has invalid characters`, `${TOKEN_FILE} のトークンが短いか、使えない文字がある`));
  return t;
}
const TOKEN = loadToken();

// ---------- App server ----------
async function appAlive(): Promise<boolean> {
  try {
    return (await fetch(`${APP}/api/status`, { signal: AbortSignal.timeout(800) })).ok;
  } catch {
    return false;
  }
}

async function ensureApp(): Promise<void> {
  if (await appAlive()) return;
  await chordStart();
}

async function api(path: string, body?: unknown): Promise<any> {
  await ensureApp();
  const res = await fetch(APP + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return res.json();
}

// ---------- Reading input ----------
/** Split on commas, but not inside parentheses (G7(b9,13)) */
function splitList(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(" || ch === "（") depth++;
    else if (ch === ")" || ch === "）") depth = Math.max(0, depth - 1);
    if ((ch === "," || ch === "、") && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function num(v: string | null, lo: number, hi: number): number | undefined {
  if (v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(L(`Must be a number from ${lo} to ${hi}: ${v}`, `${lo}〜${hi} の数で指定する: ${v}`));
  return n;
}

const truthy = (v: string | null) => v !== null && /^(1|true|yes|on)$/i.test(v);

function browserNote(s: any): string {
  if (!s?.browsers) return L("Note: the WebUI is not open on the PC, so nothing was heard (run ./chord open on the PC)", "注意: PCでWebUIが開いていないので、音は鳴っていない（PCで ./chord open が要る）");
  if (!s.audioReady) return L("Note: the WebUI is open but audio is not enabled yet (click the WebUI on the PC once)", "注意: WebUIは開いているが音声が有効になっていない（PCのWebUIを一度クリックしてもらう）");
  return "";
}

type Reply = { code: number; text: string };

const err = (e: string): Reply => ({ code: 400, text: L(`Error: ${e}`, `エラー: ${e}`) });
const lines = (...xs: string[]) => xs.filter(Boolean).join("\n");
const names = (ns: any[]) => ns.map((n: any) => n.name).join(" ");

const beatsText = (n: number) => L(`${n} ${n === 1 ? "beat" : "beats"}`, `${n}拍`);
const tonesText = (p: any) => p.tones.map((t: any) => `${t.name}(${t.label})`).join(" ");
const warnText = (p: any) => (p.warnings?.length ? L("Note: ", "注意: ") + p.warnings.map((w: Msg) => tr(w)).join(" / ") : "");

/** Reply after playing one chord or notes. For a quiz, say nothing that hints at the answer. */
function playedText(r: any, quiz: boolean, quizTag = ""): string {
  const p = r.played;
  if (quiz)
    return lines(
      L(
        `Quiz is on (${quizTag ? `${quizTag}; ` : ""}${p.notes.length} notes; answer hidden; replays every 4 beats until reveal)`,
        `クイズを出した${quizTag ? `（${quizTag}）` : ""}（${p.notes.length}音。答えは伏せた。reveal で答えを出すまで4拍ごとに鳴らし続ける）`,
      ),
      browserNote(r),
    );
  const tones = p.source === "chord" ? L("Chord tones: ", "構成音: ") + tonesText(p) : "";
  return lines(L(`Played: ${titleOf(p)}`, `鳴らした: ${titleOf(p)}`), tones, L("Notes played: ", "鳴らした音: ") + names(p.notes), warnText(p), browserNote(r));
}

async function play(q: URLSearchParams): Promise<Reply> {
  const bpm = num(q.get("bpm"), 20, 300);
  const loop = truthy(q.get("loop"));
  const quiz = truthy(q.get("quiz"));
  const arp = truthy(q.get("arp"));
  const inversion = num(q.get("inv"), 1, 6);
  const duration = num(q.get("dur"), 0.2, 20);
  const beats = q.get("beats") || undefined;
  const voicing = q.get("voicing") || undefined;
  if (voicing && !(VOICINGS as readonly string[]).includes(voicing)) throw new Error(L(`voicing must be one of ${VOICINGS.join(" / ")}`, `voicing は ${VOICINGS.join(" / ")} のどれか`));

  const chord = q.get("chord");
  const chords = q.get("chords");
  const notes = q.get("notes");
  if ([chord, chords, notes].filter((x) => x !== null).length !== 1) throw new Error(L("Give exactly one of chord / chords / notes", "chord / chords / notes のどれか1つを付ける"));

  if (chord !== null) {
    const r = await api("/api/play", { input: chord, voicing, arp, inversion, duration, quiz });
    return r.ok ? { code: 200, text: playedText(r, quiz) } : err(r.error);
  }

  const items = splitList((chords ?? notes)!);
  if (items.length === 0) throw new Error(L("The list is empty", "中身が空"));
  if (items.length > MAX_ITEMS) throw new Error(L(`At most ${MAX_ITEMS} items`, `${MAX_ITEMS}個まで`));

  if (notes !== null && items.length === 1 && !items[0].includes(":")) {
    const r = await api("/api/play", { input: items[0].replace(/\+/g, " "), asNotes: true, arp, duration, quiz });
    return r.ok ? { code: 200, text: playedText(r, quiz) } : err(r.error);
  }
  if (chords !== null && items.length < 2) throw new Error(L("chords needs 2 or more; for one, use chord=", "chords は2つ以上。1つなら chord= を使う"));

  const r = await api("/api/progression", {
    chords: notes !== null ? items.map((x) => x.replace(/\+/g, " ")).map((x) => (x.includes(":") ? x : `${x}:1`)) : items,
    bpm: bpm ?? (notes !== null ? 100 : undefined),
    beats,
    loop,
    voicing,
    arp,
    quiz,
    asNotes: notes !== null,
  });
  if (!r.ok) return err(r.error);
  const pg = r.progression;
  if (quiz)
    return { code: 200, text: lines(L(`Quiz is on (a progression of ${pg.lengths.length}; answer hidden; loops until reveal)`, `クイズを出した（${pg.lengths.length}個の進行。答えは伏せた。reveal までループする）`), browserNote(r)) };
  const seq = r.started.map((n: string, i: number) => `${n}(${beatsText(pg.lengths[i])})`).join(" → ");
  const bpmLine = L(`BPM ${Math.round(pg.bpm)}, ${pg.loop ? "looping (stop to end)" : "once"}`, `BPM ${Math.round(pg.bpm)}、${pg.loop ? "ループ（stop で止まる）" : "1回"}`);
  return { code: 200, text: lines(L(`Started: ${seq}`, `鳴らし始めた: ${seq}`), bpmLine, browserNote(r)) };
}

async function quiz(q: URLSearchParams): Promise<Reply> {
  const level = num(q.get("level"), 1, 3) ?? 2;
  if (!Number.isInteger(level)) throw new Error(L("level must be 1, 2 or 3", "level は 1, 2, 3 のどれか"));
  const r = await api("/api/play", { input: randomQuizChord(level), quiz: true });
  return r.ok ? { code: 200, text: playedText(r, true, L(`level ${level}, random`, `レベル${level}、ランダム`)) } : err(r.error);
}

async function reveal(): Promise<Reply> {
  const s = await api("/api/reveal", {});
  if (s.progression) return { code: 200, text: L(`Answer: ${s.progression.chords.join(" → ")} (also shown on screen)`, `答え: ${s.progression.chords.join(" → ")}（画面にも出した）`) };
  if (s.current) return { code: 200, text: L(`Answer: ${s.current.title}  ${s.current.notes.join(" ")} (also shown on screen)`, `答え: ${s.current.title}  ${s.current.notes.join(" ")}（画面にも出した）`) };
  return { code: 200, text: L("No quiz is running", "出しているクイズがない") };
}

/** Progression controls. n counts from 1. */
async function control(action: string, q: URLSearchParams): Promise<Reply> {
  let body: Record<string, unknown> = { action };
  if (action === "jump" || action === "len") {
    const n = num(q.get("n"), 1, MAX_ITEMS);
    if (n === undefined || !Number.isInteger(n)) throw new Error(L("Give n, the chord number counting from 1", "n に 1 から数えた番号を付ける"));
    body.index = n - 1;
    if (action === "len") {
      if (!q.get("beats")) throw new Error(L("Give beats, the length in beats (e.g. 1/2, 1.5, 3)", "beats に拍数を付ける（例: 1/2、1.5、3）"));
      body = { action: "length", index: n - 1, beats: q.get("beats") };
    }
  }
  if (action === "bpm") {
    const v = num(q.get("v"), 20, 300);
    if (v === undefined) throw new Error(L("Give v, the tempo (20-300)", "v にテンポを付ける（20〜300）"));
    body.bpm = v;
  }
  const r = await api("/api/progression/control", body);
  return r.ok ? { code: 200, text: await statusText() } : err(r.error);
}

async function check(q: URLSearchParams): Promise<Reply> {
  const chord = q.get("chord");
  if (!chord) throw new Error(L("Give chord", "chord を付ける"));
  const r = await api("/api/parse", { input: chord, voicing: q.get("voicing") || undefined, inversion: num(q.get("inv"), 1, 6) });
  if (!r.ok) return err(r.error);
  const p = r.parsed;
  return {
    code: 200,
    text: lines(L(`Parsed (not played): ${titleOf(p)}`, `解釈（鳴らしていない）: ${titleOf(p)}`), L("Chord tones: ", "構成音: ") + tonesText(p), L("Notes to play: ", "鳴らす音: ") + names(p.notes), warnText(p)),
  };
}

async function statusText(): Promise<string> {
  const s = await api("/api/status");
  const pg = s.progression;
  const out = [
    L(`WebUI: ${s.browsers ? `open (audio ready: ${s.audioReady})` : "not open"}`, `WebUI: ${s.browsers ? `開いている（音声有効 ${s.audioReady}）` : "開いていない"}`),
    L(`Showing: ${s.current ? (s.current.quiz ? "? (quiz)" : s.current.title) : "nothing"}`, `表示中: ${s.current ? (s.current.quiz ? "?（クイズ中）" : s.current.title) : "なし"}`),
  ];
  if (pg) {
    const seq = pg.chords.map((c: string, i: number) => `${i === pg.now ? "[" : ""}${pg.quiz ? "?" : c}(${beatsText(pg.lengths[i])})${i === pg.now ? "]" : ""}`).join(" → ");
    out.push(
      L(
        `Progression: ${seq}, ${pg.playing ? "playing" : "paused"}, BPM ${Math.round(pg.bpm)}${pg.loop ? ", looping" : ""}`,
        `進行: ${seq}、${pg.playing ? "再生中" : "停止中"}、BPM ${Math.round(pg.bpm)}${pg.loop ? "、ループ" : ""}`,
      ),
    );
  }
  if (s.metro?.on) out.push(L(`Metronome: BPM ${s.metro.bpm}`, `メトロノーム: BPM ${s.metro.bpm}`));
  if (s.rec) out.push(L(`Recording: ${s.rec.elapsed}/${s.rec.sec} s`, `録音中: ${s.rec.elapsed}/${s.rec.sec}秒`));
  return out.join("\n");
}

// ---------- WebUI (/p/<token>/ui/ is relayed to the app server as is) ----------
// The app server only has static files and a fixed API (no shell access), and only that is relayed.
const UI_POST = new Set(["/api/lang", "/api/metro", "/api/rec/start", "/api/rec/stop", "/api/rec/upload", "/api/progression/control", "/api/progression", "/api/play", "/api/parse", "/api/reveal", "/api/clear", "/api/client-status", "/api/midi"]);

function proxyUi(req: IncomingMessage, res: ServerResponse, path: string, search: string) {
  const isGet = req.method === "GET" || req.method === "HEAD";
  if (!(isGet || (req.method === "POST" && UI_POST.has(path)))) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    return res.end("not found\n");
  }
  const up = request(
    APP + path + search,
    { method: req.method, headers: { "content-type": req.headers["content-type"] ?? "application/octet-stream", accept: req.headers.accept ?? "*/*" } },
    (r) => {
      const h: Record<string, string> = { "x-robots-tag": "noindex", "referrer-policy": "no-referrer" };
      for (const k of ["content-type", "cache-control", "content-length", "connection"]) {
        const v = r.headers[k];
        if (typeof v === "string") h[k] = v;
      }
      res.writeHead(r.statusCode ?? 502, h);
      r.pipe(res);
    },
  );
  up.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(L("The web app is not running\n", "Webアプリが動いていない\n"));
  });
  res.on("close", () => up.destroy());
  req.pipe(up);
}

// ---------- HTTP ----------
const hits: number[] = [];
function rateOk(): boolean {
  const now = Date.now();
  while (hits.length && now - hits[0] > RATE_WINDOW_MS) hits.shift();
  if (hits.length >= RATE_MAX) return false;
  hits.push(now);
  return true;
}

function log(rec: Record<string, unknown>) {
  try {
    mkdirSync(dirname(LOG), { recursive: true });
    appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), ...rec }) + "\n");
  } catch {}
}

createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url ?? "/", "http://x");
  const send = (r: Reply) => {
    res.writeHead(r.code, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" });
    res.end(r.text + "\n");
    // Never write the token to the log
    log({ ok: r.code === 200, code: r.code, method: req.method, path: url.pathname.replace(TOKEN, "<token>"), query: Object.fromEntries(url.searchParams), ua: req.headers["user-agent"], ip: req.headers["cf-connecting-ip"], ms: Date.now() - started });
  };

  if (url.pathname === "/healthz") return send({ code: 200, text: "ok" });
  // ChatGPT (via OpenAI's proxy) and Claude's URL fetching honor robots.txt. Some tunnels (Cloudflare quick tunnels)
  // prepend Disallow lines for ChatGPT-User / Claude-User, so allow those agents explicitly.
  // Everything is protected by the token, so there is nothing to hide with robots.txt.
  if (url.pathname === "/robots.txt")
    return send({ code: 200, text: ["ChatGPT-User", "Claude-User", "OAI-SearchBot", "*"].map((a) => `User-agent: ${a}\nAllow: /`).join("\n\n") });
  // WebUI: anyone with the link can open it from another device. Not rate-limited (loading the samples takes dozens of requests).
  const ui = /^\/p\/([^/]+)(\/ui(\/.*)?)?\/?$/.exec(url.pathname);
  if (ui && ui[1] === TOKEN) {
    if (ui[3] === undefined) {
      res.writeHead(302, { location: `/p/${TOKEN}/ui/`, "cache-control": "no-store" });
      return res.end();
    }
    if (ui[3] === "/") await ensureApp().catch(() => {});
    return proxyUi(req, res, ui[3], url.search);
  }
  const m = /^\/p\/([^/]+)\/([a-z]+)$/.exec(url.pathname);
  if (!m || m[1] !== TOKEN) return send({ code: 404, text: "not found" });
  if (req.method !== "GET" && req.method !== "POST") return send({ code: 405, text: L("Use GET or POST", "GET か POST") });
  if (!rateOk()) return send({ code: 429, text: L("Too many requests. Wait a minute", "回数が多すぎる。1分待つ") });

  try {
    const q = url.searchParams;
    for (const [k, v] of q) if (v.length > MAX_PARAM) throw new Error(L(`${k} is too long`, `${k} が長すぎる`));
    switch (m[2]) {
      case "play":
        return send(await play(q));
      case "quiz":
        return send(await quiz(q));
      case "reveal":
        return send(await reveal());
      case "check":
        return send(await check(q));
      case "stop":
        await api("/api/clear", {});
        return send({ code: 200, text: L("Stopped (screen cleared)", "止めた（画面も消した）") });
      case "pause":
      case "resume":
      case "toggle":
      case "jump":
      case "bpm":
      case "len":
        return send(await control(m[2], q));
      case "status":
        return send({ code: 200, text: await statusText() });
      case "metro": {
        const body = truthy(q.get("off")) ? { on: false } : { on: true, bpm: num(q.get("bpm"), 20, 300) };
        const r = await api("/api/metro", body);
        if (!r.ok) return send(err(r.error));
        return send({ code: 200, text: lines(r.metro.on ? L(`Metronome on (BPM ${r.metro.bpm})`, `メトロノームを鳴らした（BPM ${r.metro.bpm}）`) : L("Metronome off", "メトロノームを止めた"), browserNote(r)) });
      }
      case "rec": {
        const sec = num(q.get("sec"), 1, 300) ?? 30;
        const r = await api("/api/rec/start", { sec, bpm: num(q.get("bpm"), 20, 300) });
        if (!r.ok) return send(err(r.error));
        return send({ code: 200, text: L(
            `Recording started (stops after ${sec} s, ${r.bpm ? `metronome BPM ${r.bpm}` : "no metronome"}). When done, read it with take. To stop early, use recstop`,
            `録音を始めた（${sec}秒で止まる${r.bpm ? `、メトロノーム BPM ${r.bpm}` : "、メトロノームなし"}）。終わったら take で中身を読む。途中で止めるなら recstop`,
          ),
        });
      }
      case "recstop": {
        const r = await api("/api/rec/stop", {});
        if (!r.ok) return send(err(r.error));
        return send({ code: 200, text: r.text ?? L("No recording arrived (is the WebUI open?)", "録音が届かなかった（WebUI が開いていない？）") });
      }
      case "take": {
        const s = await api("/api/rec/list");
        if (s.recording && !q.get("id")) return send({ code: 200, text: L(`Still recording (${s.recording.elapsed}/${s.recording.sec} s). Call take again when it ends`, `録音中（${s.recording.elapsed}/${s.recording.sec}秒）。終わってからもう一度 take を叩く`) });
        const r = await api(`/api/rec/take${q.get("id") ? `?id=${encodeURIComponent(q.get("id")!)}` : ""}`);
        return send(r.ok ? { code: 200, text: r.text } : err(r.error));
      }
    }
    return send({ code: 404, text: L("Unknown command. Use one of: ", "次のどれか: ") + "play / quiz / reveal / check / stop / pause / resume / toggle / jump / bpm / len / status / metro / rec / recstop / take" });
  } catch (e) {
    return send({ code: 400, text: L(`Error: ${(e as Error).message}`, `エラー: ${(e as Error).message}`) });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`remote gateway: http://127.0.0.1:${PORT}/p/<token>/play (token: ${TOKEN_FILE})`));
