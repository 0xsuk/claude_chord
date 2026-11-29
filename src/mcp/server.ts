// ChatGPT などの MCP クライアントから演奏を指示するための MCP サーバー（Streamable HTTP）。
// 既存のサーバー（127.0.0.1:5175）の REST API を呼ぶだけ。演奏のタイミングは既存サーバーが持つ。
// 公開するのは演奏まわりの決まった操作だけ。シェルやファイルには触らない。
//
// 経路: ChatGPT → OpenAI Secure MCP Tunnel → tunnel-client（ローカル）→ この MCP サーバー → 既存サーバー → SSE → ブラウザ
import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { VOICINGS } from "../core/voicing.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const APP_PORT = Number(process.env.CLAUDE_CHORD_PORT ?? 5175);
const APP = `http://127.0.0.1:${APP_PORT}`;
const MCP_PORT = Number(process.env.CLAUDE_CHORD_MCP_PORT ?? 5180);
const HOST = "127.0.0.1"; // 外には開けない。tunnel-client が同じマシンから呼ぶ

const MAX_ITEMS = 64;

// ---------- 既存サーバーの呼び出し ----------
async function appAlive(): Promise<boolean> {
  try {
    return (await fetch(`${APP}/api/status`, { signal: AbortSignal.timeout(800) })).ok;
  } catch {
    return false;
  }
}

/** 既存サーバーが止まっていたら `./chord start` で裏で起動する（引数は固定。シェルは通さない） */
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

function text(s: string, isError = false) {
  return { content: [{ type: "text" as const, text: s }], isError };
}

/** ブラウザが開いていない・音が出せないときは、そのことを結果に書く（ChatGPT がユーザーに伝えられるように） */
function browserNote(s: any): string {
  if (!s?.browsers) return "注意: ローカルPCでWebUIが開いていないので、音は鳴っていない。PCで `./chord open` を実行してもらう。";
  if (!s.audioReady) return "注意: WebUIは開いているが音声が有効になっていない。PCのWebUIを一度クリックしてもらう。";
  return "";
}

// ---------- ツール ----------
function buildServer(): McpServer {
  const server = new McpServer({ name: "claude-chord", version: "0.1.0" });
  const effect = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

  server.registerTool(
    "play_chord",
    {
      title: "コードを弾く",
      description:
        "ローカルPCのピアノWebUIでコードを1つ鳴らし、鍵盤に色をつける。chord はコード名（例: C, Am7, Cmaj7, G7(b9,13), Am7/G, F#m7b5）。" +
        "日本語の音名（ド＝C, レ＝D, ミ＝E, ファ＝F, ソ＝G, ラ＝A, シ＝B、♯＝#, ♭＝b）は英語表記に直して渡す。" +
        "単音や旋律には play_notes を使う。",
      inputSchema: {
        chord: z.string().min(1).max(40).describe("コード名。例: Cmaj7, Dm7, G7, Am7/G"),
        voicing: z.enum(VOICINGS).optional().describe("ボイシング。省略時は close（左手ルート + 右手で構成音）"),
        arpeggio: z.boolean().optional().describe("true なら下から順に分散して鳴らす"),
      },
      annotations: effect,
    },
    async ({ chord, voicing, arpeggio }) => {
      const r = await api("/api/play", { input: chord, voicing, arp: arpeggio });
      if (!r.ok) return text(`エラー: ${r.error}`, true);
      const p = r.played;
      const tones = p.source === "chord" ? `構成音: ${p.tones.map((t: any) => `${t.name}(${t.label})`).join(" ")}\n` : "";
      return text(`${p.title} を鳴らした。\n${tones}鳴らした音: ${p.notes.map((n: any) => n.name).join(" ")}\n${browserNote(r)}`.trim());
    },
  );

  server.registerTool(
    "play_progression",
    {
      title: "コード進行を弾く",
      description:
        "コード進行を順に鳴らす。各コードの長さは拍数（0.25〜16、1/4拍刻み）、テンポは BPM。演奏のタイミングはローカル側が持つので、一度呼べば最後まで（loop なら止めるまで）鳴る。" +
        "コード名の書き方は play_chord と同じ。",
      inputSchema: {
        chords: z
          .array(
            z.object({
              chord: z.string().min(1).max(40),
              beats: z.number().min(0.25).max(16).optional().describe("拍数。省略時は2"),
            }),
          )
          .min(2)
          .max(MAX_ITEMS),
        bpm: z.number().min(20).max(300).optional().describe("テンポ。省略時は80"),
        loop: z.boolean().optional().describe("true ならループする（stop で止まる）"),
      },
      annotations: effect,
    },
    async ({ chords, bpm, loop }) => {
      const r = await api("/api/progression", {
        chords: chords.map((c) => (c.beats === undefined ? c.chord : `${c.chord}:${c.beats}`)),
        bpm,
        loop,
      });
      if (!r.ok) return text(`エラー: ${r.error}`, true);
      const pg = r.progression;
      return text(
        `進行を鳴らし始めた: ${r.started.map((n: string, i: number) => `${n}(${pg.lengths[i]}拍)`).join(" → ")}（BPM ${Math.round(pg.bpm)}、${pg.loop ? "ループ" : "1回"}）\n${browserNote(r)}`.trim(),
      );
    },
  );

  server.registerTool(
    "play_notes",
    {
      title: "音を順に弾く",
      description:
        "音（単音か和音）を順に鳴らす。音階や練習フレーズ用。各要素の notes はオクターブ付きの音名をスペース区切りで（例: 'C4' や 'C4 E4 G4'。C4 = 中央のド）。" +
        "例: ドレミ = [{notes:'C4'},{notes:'D4'},{notes:'E4'}]。著作権のある曲のメロディは弾かない。",
      inputSchema: {
        notes: z
          .array(
            z.object({
              notes: z.string().min(1).max(60).describe("オクターブ付き音名。例: 'C4'、'E4 G4'"),
              beats: z.number().min(0.25).max(16).optional().describe("拍数。省略時は1"),
            }),
          )
          .min(1)
          .max(MAX_ITEMS),
        bpm: z.number().min(20).max(300).optional().describe("テンポ。省略時は100"),
        loop: z.boolean().optional(),
      },
      annotations: effect,
    },
    async ({ notes, bpm, loop }) => {
      if (notes.length === 1) {
        const r = await api("/api/play", { input: notes[0].notes, asNotes: true });
        if (!r.ok) return text(`エラー: ${r.error}`, true);
        return text(`${r.played.notes.map((n: any) => n.name).join(" ")} を鳴らした。\n${browserNote(r)}`.trim());
      }
      const r = await api("/api/progression", {
        chords: notes.map((n) => `${n.notes}:${n.beats ?? 1}`),
        bpm: bpm ?? 100,
        loop,
        asNotes: true,
      });
      if (!r.ok) return text(`エラー: ${r.error}`, true);
      return text(`${notes.length}個の音を順に鳴らし始めた（BPM ${Math.round(r.progression.bpm)}）。\n${browserNote(r)}`.trim());
    },
  );

  server.registerTool(
    "stop",
    {
      title: "止める",
      description: "鳴っている音と進行を止めて、WebUIの表示を消す。",
      inputSchema: {},
      annotations: { ...effect, idempotentHint: true },
    },
    async () => {
      await api("/api/clear", {});
      return text("止めた。");
    },
  );

  server.registerTool(
    "get_status",
    {
      title: "状態を見る",
      description: "WebUIが開いているか、音が出せるか、今何を表示・再生しているかを返す。",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const s = await api("/api/status");
      const pg = s.progression;
      const lines = [
        `WebUI: ${s.browsers ? `開いている（音声有効 ${s.audioReady}）` : "開いていない"}`,
        `表示中: ${s.current ? (s.current.quiz ? "?（クイズ中）" : s.current.title) : "なし"}`,
      ];
      if (pg) lines.push(`進行: ${pg.quiz ? `${pg.chords.length}コード（クイズ中）` : pg.chords.join(" → ")}、${pg.playing ? "再生中" : "停止中"}、BPM ${Math.round(pg.bpm)}`);
      return text(lines.join("\n"));
    },
  );

  return server;
}

// ---------- HTTP ----------
// ブラウザから直接叩かれないように、Origin が付いていたら localhost 以外は断る（DNS rebinding 対策）。
// tunnel-client はブラウザではないので Origin を付けない
function originOk(req: IncomingMessage): boolean {
  const o = req.headers.origin;
  if (!o) return true;
  try {
    const h = new URL(o).hostname;
    return h === "localhost" || h === "127.0.0.1";
  } catch {
    return false;
  }
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const ch of req) {
    size += (ch as Buffer).length;
    if (size > 1_000_000) throw new Error("body too large");
    chunks.push(ch as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
}

function jsonError(res: ServerResponse, code: number, message: string) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

const http = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/healthz") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("ok");
  }
  if (url.pathname !== "/mcp") return jsonError(res, 404, "not found");
  if (!originOk(req)) return jsonError(res, 403, "forbidden origin");
  if (req.method !== "POST") {
    // ステートレスなので GET（サーバーからの通知ストリーム）と DELETE（セッション終了）は使わない
    res.writeHead(405, { allow: "POST" });
    return res.end();
  }
  let body: unknown;
  try {
    body = await readBody(req);
  } catch {
    return jsonError(res, 400, "invalid JSON");
  }
  // ステートレス: リクエストごとにサーバーとトランスポートを作る
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (e) {
    console.error("mcp error:", e);
    if (!res.headersSent) jsonError(res, 500, "internal error");
  }
});

http.listen(MCP_PORT, HOST, () => {
  console.log(`claude_chord MCP: http://${HOST}:${MCP_PORT}/mcp （演奏先 ${APP}）`);
});
