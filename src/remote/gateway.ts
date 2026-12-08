// ChatGPT Work（ライブ音声対話）などから curl で演奏を指示するための入口。
// 127.0.0.1 で待ち受け、cloudflared のトンネル経由でだけ外から届く。
// 外に出すのは「鳴らす・止める・状態を見る」だけ。WebUI や既存サーバーの API はそのまま出さない。
//
// 経路: ChatGPT Work → コンテナの curl → https://<トンネル>/p/<token>/... → この入口 → 既存サーバー（127.0.0.1:5175）→ SSE → ブラウザ
//
//   GET /p/<token>/play?chord=Am7                       コード1つ（voicing= arp=1 も可）
//   GET /p/<token>/play?chords=Dm7,G7:4,CM7&bpm=90&loop=1  進行（:拍数。括弧の中のカンマは区切りにしない）
//   GET /p/<token>/play?notes=C4,D4,E4:2,C4+E4+G4&bpm=100  音を順に（+ か空白で和音）
//   GET /p/<token>/quiz?level=2   ランダムなクイズ    /reveal  答えを出す
//   GET /p/<token>/pause /resume /toggle /jump?n=3 /bpm?v=120 /len?n=3&beats=1/2   進行の操作
//   GET /p/<token>/check?chord=Am7   解釈だけ（鳴らさない）
//   GET /p/<token>/stop    GET /p/<token>/status
//   GET /p/<token>/metro?bpm=100   メトロノーム（off=1 で止める）
//   GET /p/<token>/rec?sec=10&bpm=100   MIDI の録音を始める（すぐ返る）  /recstop  止めて中身を返す
//   GET /p/<token>/take?id=...    録音の中身（既定は最新。録音中なら残り秒数）
//   GET /p/<token>/ui/      WebUI そのもの（別の端末のブラウザで開く。/p/<token> を開いてもここに飛ぶ）
//
// トークンは ~/.config/claude-chord/remote-token（chmod 600）。リポジトリには置かない。
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomQuizChord } from "../core/quiz.ts";
import { VOICINGS } from "../core/voicing.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const APP = `http://127.0.0.1:${Number(process.env.CLAUDE_CHORD_PORT ?? 5175)}`;
const PORT = Number(process.env.CLAUDE_CHORD_REMOTE_PORT ?? 5190);
const TOKEN_FILE = process.env.CLAUDE_CHORD_REMOTE_TOKEN_FILE ?? join(homedir(), ".config/claude-chord/remote-token");
const LOG = join(ROOT, ".run/remote.jsonl");

const MAX_ITEMS = 64;
const MAX_PARAM = 1000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 60; // 1分に60回まで（暴走したループで鳴りっぱなしにしない）

function loadToken(): string {
  if (!existsSync(TOKEN_FILE)) {
    mkdirSync(dirname(TOKEN_FILE), { recursive: true });
    writeFileSync(TOKEN_FILE, randomBytes(16).toString("hex") + "\n", { mode: 0o600 });
  }
  chmodSync(TOKEN_FILE, 0o600);
  const t = readFileSync(TOKEN_FILE, "utf8").trim();
  if (!/^[A-Za-z0-9_-]{16,}$/.test(t)) throw new Error(`${TOKEN_FILE} のトークンが短いか、使えない文字がある`);
  return t;
}
const TOKEN = loadToken();

// ---------- 既存サーバー ----------
async function appAlive(): Promise<boolean> {
  try {
    return (await fetch(`${APP}/api/status`, { signal: AbortSignal.timeout(800) })).ok;
  } catch {
    return false;
  }
}

async function ensureApp(): Promise<void> {
  if (await appAlive()) return;
  await new Promise<void>((ok, ng) =>
    execFile(join(ROOT, "chord"), ["start"], { cwd: ROOT, timeout: 30_000 }, (err) => (err ? ng(err) : ok())),
  );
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

// ---------- 入力の読み取り ----------
/** カンマで区切る。ただし括弧の中（G7(b9,13)）は区切らない */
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
  if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${lo}〜${hi} の数で指定する: ${v}`);
  return n;
}

const truthy = (v: string | null) => v !== null && /^(1|true|yes|on)$/i.test(v);

function browserNote(s: any): string {
  if (!s?.browsers) return "注意: PCでWebUIが開いていないので、音は鳴っていない（PCで ./chord open が要る）";
  if (!s.audioReady) return "注意: WebUIは開いているが音声が有効になっていない（PCのWebUIを一度クリックしてもらう）";
  return "";
}

type Reply = { code: number; text: string };

const err = (e: string): Reply => ({ code: 400, text: `エラー: ${e}` });
const lines = (...xs: string[]) => xs.filter(Boolean).join("\n");
const names = (ns: any[]) => ns.map((n: any) => n.name).join(" ");

/** 1コードや単音を鳴らしたあとの返事。クイズのときは答えにつながることを書かない */
function playedText(r: any, quiz: boolean): string {
  const p = r.played;
  if (quiz) return lines(`クイズを出した（${p.notes.length}音。答えは伏せた。reveal で答えを出すまで4拍ごとに鳴らし続ける）`, browserNote(r));
  const tones = p.source === "chord" ? `構成音: ${p.tones.map((t: any) => `${t.name}(${t.label})`).join(" ")}` : "";
  const warn = p.warnings?.length ? `注意: ${p.warnings.join(" / ")}` : "";
  return lines(`鳴らした: ${p.title}`, tones, `鳴らした音: ${names(p.notes)}`, warn, browserNote(r));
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
  if (voicing && !(VOICINGS as readonly string[]).includes(voicing)) throw new Error(`voicing は ${VOICINGS.join(" / ")} のどれか`);

  const chord = q.get("chord");
  const chords = q.get("chords");
  const notes = q.get("notes");
  if ([chord, chords, notes].filter((x) => x !== null).length !== 1) throw new Error("chord / chords / notes のどれか1つを付ける");

  if (chord !== null) {
    const r = await api("/api/play", { input: chord, voicing, arp, inversion, duration, quiz });
    return r.ok ? { code: 200, text: playedText(r, quiz) } : err(r.error);
  }

  const items = splitList((chords ?? notes)!);
  if (items.length === 0) throw new Error("中身が空");
  if (items.length > MAX_ITEMS) throw new Error(`${MAX_ITEMS}個まで`);

  if (notes !== null && items.length === 1 && !items[0].includes(":")) {
    const r = await api("/api/play", { input: items[0].replace(/\+/g, " "), asNotes: true, arp, duration, quiz });
    return r.ok ? { code: 200, text: playedText(r, quiz) } : err(r.error);
  }
  if (chords !== null && items.length < 2) throw new Error("chords は2つ以上。1つなら chord= を使う");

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
  if (quiz) return { code: 200, text: lines(`クイズを出した（${pg.lengths.length}個の進行。答えは伏せた。reveal までループする）`, browserNote(r)) };
  const seq = r.started.map((n: string, i: number) => `${n}(${pg.lengths[i]}拍)`).join(" → ");
  return { code: 200, text: lines(`鳴らし始めた: ${seq}`, `BPM ${Math.round(pg.bpm)}、${pg.loop ? "ループ（stop で止まる）" : "1回"}`, browserNote(r)) };
}

async function quiz(q: URLSearchParams): Promise<Reply> {
  const level = num(q.get("level"), 1, 3) ?? 2;
  if (!Number.isInteger(level)) throw new Error("level は 1, 2, 3 のどれか");
  const r = await api("/api/play", { input: randomQuizChord(level), quiz: true });
  return r.ok ? { code: 200, text: playedText(r, true).replace("クイズを出した", `クイズを出した（レベル${level}、ランダム）`) } : err(r.error);
}

async function reveal(): Promise<Reply> {
  const s = await api("/api/reveal", {});
  if (s.progression) return { code: 200, text: `答え: ${s.progression.chords.join(" → ")}（画面にも出した）` };
  if (s.current) return { code: 200, text: `答え: ${s.current.title}  ${s.current.notes.join(" ")}（画面にも出した）` };
  return { code: 200, text: "出しているクイズがない" };
}

/** 進行の操作。n は 1 から数える */
async function control(action: string, q: URLSearchParams): Promise<Reply> {
  let body: Record<string, unknown> = { action };
  if (action === "jump" || action === "len") {
    const n = num(q.get("n"), 1, MAX_ITEMS);
    if (n === undefined || !Number.isInteger(n)) throw new Error("n に 1 から数えた番号を付ける");
    body.index = n - 1;
    if (action === "len") {
      if (!q.get("beats")) throw new Error("beats に拍数を付ける（例: 1/2、1.5、3）");
      body = { action: "length", index: n - 1, beats: q.get("beats") };
    }
  }
  if (action === "bpm") {
    const v = num(q.get("v"), 20, 300);
    if (v === undefined) throw new Error("v にテンポを付ける（20〜300）");
    body.bpm = v;
  }
  const r = await api("/api/progression/control", body);
  return r.ok ? { code: 200, text: await statusText() } : err(r.error);
}

async function check(q: URLSearchParams): Promise<Reply> {
  const chord = q.get("chord");
  if (!chord) throw new Error("chord を付ける");
  const r = await api("/api/parse", { input: chord, voicing: q.get("voicing") || undefined, inversion: num(q.get("inv"), 1, 6) });
  if (!r.ok) return err(r.error);
  const p = r.parsed;
  return { code: 200, text: lines(`解釈（鳴らしていない）: ${p.title}`, `構成音: ${p.tones.map((t: any) => `${t.name}(${t.label})`).join(" ")}`, `鳴らす音: ${names(p.notes)}`, p.warnings.length ? `注意: ${p.warnings.join(" / ")}` : "") };
}

async function statusText(): Promise<string> {
  const s = await api("/api/status");
  const pg = s.progression;
  const out = [
    `WebUI: ${s.browsers ? `開いている（音声有効 ${s.audioReady}）` : "開いていない"}`,
    `表示中: ${s.current ? (s.current.quiz ? "?（クイズ中）" : s.current.title) : "なし"}`,
  ];
  if (pg) {
    const seq = pg.chords.map((c: string, i: number) => `${i === pg.now ? "[" : ""}${pg.quiz ? "?" : c}(${pg.lengths[i]}拍)${i === pg.now ? "]" : ""}`).join(" → ");
    out.push(`進行: ${seq}、${pg.playing ? "再生中" : "停止中"}、BPM ${Math.round(pg.bpm)}${pg.loop ? "、ループ" : ""}`);
  }
  if (s.metro?.on) out.push(`メトロノーム: BPM ${s.metro.bpm}`);
  if (s.rec) out.push(`録音中: ${s.rec.elapsed}/${s.rec.sec}秒`);
  return out.join("\n");
}


// ---------- WebUI（/p/<token>/ui/ を既存サーバーにそのまま中継する） ----------
// 既存サーバーにあるのは静的ファイルと決まった API だけ（シェル実行などはない）。中継するのもその範囲
const UI_POST = new Set(["/api/metro", "/api/rec/start", "/api/rec/stop", "/api/rec/upload", "/api/progression/control", "/api/progression", "/api/play", "/api/parse", "/api/reveal", "/api/clear", "/api/client-status", "/api/midi"]);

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
    res.end("Webアプリが動いていない\n");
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
    // ログにトークンは残さない
    log({ ok: r.code === 200, code: r.code, method: req.method, path: url.pathname.replace(TOKEN, "<token>"), query: Object.fromEntries(url.searchParams), ua: req.headers["user-agent"], ip: req.headers["cf-connecting-ip"], ms: Date.now() - started });
  };

  if (url.pathname === "/healthz") return send({ code: 200, text: "ok" });
  // ChatGPT（OpenAI のプロキシ）や Claude の「URL を開く」は robots.txt を守る。Cloudflare の quick tunnel は
  // ChatGPT-User / Claude-User を Disallow する行を前に足してくるので、同じ名前で Allow を書いて上書きを狙う。
  // 中身はトークンで守っているので、robots.txt で隠す必要はない
  if (url.pathname === "/robots.txt")
    return send({ code: 200, text: ["ChatGPT-User", "Claude-User", "OAI-SearchBot", "*"].map((a) => `User-agent: ${a}\nAllow: /`).join("\n\n") });
  // WebUI。リンクを知っていれば別の端末のブラウザから開ける。回数制限はかけない（音源の読み込みで数十回叩く）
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
  if (req.method !== "GET" && req.method !== "POST") return send({ code: 405, text: "GET か POST" });
  if (!rateOk()) return send({ code: 429, text: "回数が多すぎる。1分待つ" });

  try {
    const q = url.searchParams;
    for (const [k, v] of q) if (v.length > MAX_PARAM) throw new Error(`${k} が長すぎる`);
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
        return send({ code: 200, text: "止めた（画面も消した）" });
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
        return send({ code: 200, text: lines(r.metro.on ? `メトロノームを鳴らした（BPM ${r.metro.bpm}）` : "メトロノームを止めた", browserNote(r)) });
      }
      case "rec": {
        const sec = num(q.get("sec"), 1, 300) ?? 30;
        const r = await api("/api/rec/start", { sec, bpm: num(q.get("bpm"), 20, 300) });
        if (!r.ok) return send(err(r.error));
        return send({ code: 200, text: `録音を始めた（${sec}秒で止まる${r.bpm ? `、メトロノーム BPM ${r.bpm}` : "、メトロノームなし"}）。終わったら take で中身を読む。途中で止めるなら recstop` });
      }
      case "recstop": {
        const r = await api("/api/rec/stop", {});
        if (!r.ok) return send(err(r.error));
        return send({ code: 200, text: r.text ?? "録音が届かなかった（WebUI が開いていない？）" });
      }
      case "take": {
        const s = await api("/api/rec/list");
        if (s.recording && !q.get("id")) return send({ code: 200, text: `録音中（${s.recording.elapsed}/${s.recording.sec}秒）。終わってからもう一度 take を叩く` });
        const r = await api(`/api/rec/take${q.get("id") ? `?id=${encodeURIComponent(q.get("id")!)}` : ""}`);
        return send(r.ok ? { code: 200, text: r.text } : err(r.error));
      }
    }
    return send({ code: 404, text: "play / quiz / reveal / check / stop / pause / resume / toggle / jump / bpm / len / status / metro / rec / recstop / take のどれか" });
  } catch (e) {
    return send({ code: 400, text: `エラー: ${(e as Error).message}` });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`remote gateway: http://127.0.0.1:${PORT}/p/<token>/play （token: ${TOKEN_FILE}）`));
