// MCP server (Streamable HTTP) so MCP clients such as ChatGPT can play things.
// It only calls the app server's REST API (127.0.0.1:5175); the app server owns the timing.
// Only a fixed set of playing operations is exposed. No shell or file access.
// Currently unused (see CLAUDE.md); ChatGPT Work uses the curl gateway in src/remote/gateway.ts instead.
//
// Path: ChatGPT -> OpenAI Secure MCP Tunnel -> tunnel-client (local) -> this MCP server -> app server -> SSE -> browser
import { L, tr, type Msg } from "../core/i18n.ts";
import { titleOf } from "../core/request.ts";
import { initNodeLang } from "../node/lang.ts";
import { chordStart } from "../node/proc.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { VOICINGS } from "../core/voicing.ts";

initNodeLang();
const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const APP_PORT = Number(process.env.CLAUDE_CHORD_PORT ?? 5175);
const APP = `http://127.0.0.1:${APP_PORT}`;
const MCP_PORT = Number(process.env.CLAUDE_CHORD_MCP_PORT ?? 5180);
const HOST = "127.0.0.1"; // never exposed; tunnel-client calls it from the same machine

const MAX_ITEMS = 64;

// ---------- Calling the app server ----------
async function appAlive(): Promise<boolean> {
  try {
    return (await fetch(`${APP}/api/status`, { signal: AbortSignal.timeout(800) })).ok;
  } catch {
    return false;
  }
}

/** Start the app server in the background if it is down (fixed arguments, no shell) */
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

function text(s: string, isError = false) {
  return { content: [{ type: "text" as const, text: s }], isError };
}

/** If no browser is open or audio is off, say so in the result (so ChatGPT can tell the user) */
function browserNote(s: any): string {
  if (!s?.browsers) return L("Note: the WebUI is not open on the local PC, so nothing was heard. Ask the user to run `./chord open` on the PC.", "注意: ローカルPCでWebUIが開いていないので、音は鳴っていない。PCで `./chord open` を実行してもらう。");
  if (!s.audioReady) return L("Note: the WebUI is open but audio is not enabled yet. Ask the user to click the WebUI on the PC once.", "注意: WebUIは開いているが音声が有効になっていない。PCのWebUIを一度クリックしてもらう。");
  return "";
}

const errText = (e: string) => text(L(`Error: ${e}`, `エラー: ${e}`), true);
const beatsText = (n: number) => L(`${n} ${n === 1 ? "beat" : "beats"}`, `${n}拍`);

// ---------- Tools ----------
// Descriptions are evaluated once per request (buildServer runs per request), so they follow the current language.
function buildServer(): McpServer {
  const server = new McpServer({ name: "claude-chord", version: "0.1.0" });
  const effect = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

  server.registerTool(
    "play_chord",
    {
      title: L("Play a chord", "コードを弾く"),
      description: L(
        "Play one chord on the piano WebUI on the local PC and highlight its keys. chord is a chord name (e.g. C, Am7, Cmaj7, G7(b9,13), Am7/G, F#m7b5). " +
          "Convert solfege note names (Do=C, Re=D, Mi=E, Fa=F, Sol=G, La=A, Ti/Si=B; sharp=#, flat=b) to letter names. " +
          "For single notes or melodies, use play_notes.",
        "ローカルPCのピアノWebUIでコードを1つ鳴らし、鍵盤に色をつける。chord はコード名（例: C, Am7, Cmaj7, G7(b9,13), Am7/G, F#m7b5）。" +
          "日本語の音名（ド＝C, レ＝D, ミ＝E, ファ＝F, ソ＝G, ラ＝A, シ＝B、♯＝#, ♭＝b）は英語表記に直して渡す。" +
          "単音や旋律には play_notes を使う。",
      ),
      inputSchema: {
        chord: z.string().min(1).max(40).describe(L("Chord name, e.g. Cmaj7, Dm7, G7, Am7/G", "コード名。例: Cmaj7, Dm7, G7, Am7/G")),
        voicing: z.enum(VOICINGS).optional().describe(L("Voicing. Default: close (left hand root + chord tones in the right hand)", "ボイシング。省略時は close（左手ルート + 右手で構成音）")),
        arpeggio: z.boolean().optional().describe(L("If true, play the notes one by one from the bottom", "true なら下から順に分散して鳴らす")),
      },
      annotations: effect,
    },
    async ({ chord, voicing, arpeggio }) => {
      const r = await api("/api/play", { input: chord, voicing, arp: arpeggio });
      if (!r.ok) return errText(r.error);
      const p = r.played;
      const tones = p.source === "chord" ? L("Chord tones: ", "構成音: ") + p.tones.map((t: any) => `${t.name}(${t.label})`).join(" ") + "\n" : "";
      const warn = p.warnings?.length ? L("Note: ", "注意: ") + p.warnings.map((w: Msg) => tr(w)).join(" / ") + "\n" : "";
      const notes = p.notes.map((n: any) => n.name).join(" ");
      return text(`${L(`Played ${titleOf(p)}.`, `${titleOf(p)} を鳴らした。`)}\n${tones}${L("Notes played: ", "鳴らした音: ")}${notes}\n${warn}${browserNote(r)}`.trim());
    },
  );

  server.registerTool(
    "play_progression",
    {
      title: L("Play a chord progression", "コード進行を弾く"),
      description: L(
        "Play a chord progression in order. Each chord's length is in beats (0.25-16, quarter-beat steps); tempo is BPM. The local side keeps the timing, so one call plays to the end (or until stop, with loop). " +
          "Chord names are written as in play_chord.",
        "コード進行を順に鳴らす。各コードの長さは拍数（0.25〜16、1/4拍刻み）、テンポは BPM。演奏のタイミングはローカル側が持つので、一度呼べば最後まで（loop なら止めるまで）鳴る。" +
          "コード名の書き方は play_chord と同じ。",
      ),
      inputSchema: {
        chords: z
          .array(
            z.object({
              chord: z.string().min(1).max(40),
              beats: z.number().min(0.25).max(16).optional().describe(L("Length in beats. Default 2", "拍数。省略時は2")),
            }),
          )
          .min(2)
          .max(MAX_ITEMS),
        bpm: z.number().min(20).max(300).optional().describe(L("Tempo. Default 80", "テンポ。省略時は80")),
        loop: z.boolean().optional().describe(L("If true, loop (until stop)", "true ならループする（stop で止まる）")),
      },
      annotations: effect,
    },
    async ({ chords, bpm, loop }) => {
      const r = await api("/api/progression", {
        chords: chords.map((c) => (c.beats === undefined ? c.chord : `${c.chord}:${c.beats}`)),
        bpm,
        loop,
      });
      if (!r.ok) return errText(r.error);
      const pg = r.progression;
      const seq = r.started.map((n: string, i: number) => `${n}(${beatsText(pg.lengths[i])})`).join(" → ");
      const tempo = Math.round(pg.bpm);
      return text(
        `${L(`Started the progression: ${seq} (BPM ${tempo}, ${pg.loop ? "looping" : "once"})`, `進行を鳴らし始めた: ${seq}（BPM ${tempo}、${pg.loop ? "ループ" : "1回"}）`)}\n${browserNote(r)}`.trim(),
      );
    },
  );

  server.registerTool(
    "play_notes",
    {
      title: L("Play notes in order", "音を順に弾く"),
      description: L(
        "Play notes (single notes or chords) in order, for scales and practice phrases. Each item's notes is space-separated note names with octave (e.g. 'C4' or 'C4 E4 G4'; C4 = middle C). " +
          "Example: Do-Re-Mi = [{notes:'C4'},{notes:'D4'},{notes:'E4'}]. Do not play melodies of copyrighted songs.",
        "音（単音か和音）を順に鳴らす。音階や練習フレーズ用。各要素の notes はオクターブ付きの音名をスペース区切りで（例: 'C4' や 'C4 E4 G4'。C4 = 中央のド）。" +
          "例: ドレミ = [{notes:'C4'},{notes:'D4'},{notes:'E4'}]。著作権のある曲のメロディは弾かない。",
      ),
      inputSchema: {
        notes: z
          .array(
            z.object({
              notes: z.string().min(1).max(60).describe(L("Note names with octave, e.g. 'C4', 'E4 G4'", "オクターブ付き音名。例: 'C4'、'E4 G4'")),
              beats: z.number().min(0.25).max(16).optional().describe(L("Length in beats. Default 1", "拍数。省略時は1")),
            }),
          )
          .min(1)
          .max(MAX_ITEMS),
        bpm: z.number().min(20).max(300).optional().describe(L("Tempo. Default 100", "テンポ。省略時は100")),
        loop: z.boolean().optional(),
      },
      annotations: effect,
    },
    async ({ notes, bpm, loop }) => {
      if (notes.length === 1) {
        const r = await api("/api/play", { input: notes[0].notes, asNotes: true });
        if (!r.ok) return errText(r.error);
        const played = r.played.notes.map((n: any) => n.name).join(" ");
        return text(`${L(`Played ${played}.`, `${played} を鳴らした。`)}\n${browserNote(r)}`.trim());
      }
      const r = await api("/api/progression", {
        chords: notes.map((n) => `${n.notes}:${n.beats ?? 1}`),
        bpm: bpm ?? 100,
        loop,
        asNotes: true,
      });
      if (!r.ok) return errText(r.error);
      const tempo = Math.round(r.progression.bpm);
      return text(`${L(`Started playing ${notes.length} notes in order (BPM ${tempo}).`, `${notes.length}個の音を順に鳴らし始めた（BPM ${tempo}）。`)}\n${browserNote(r)}`.trim());
    },
  );

  server.registerTool(
    "stop",
    {
      title: L("Stop", "止める"),
      description: L("Stop the sound and any progression, and clear the WebUI.", "鳴っている音と進行を止めて、WebUIの表示を消す。"),
      inputSchema: {},
      annotations: { ...effect, idempotentHint: true },
    },
    async () => {
      await api("/api/clear", {});
      return text(L("Stopped.", "止めた。"));
    },
  );

  server.registerTool(
    "get_status",
    {
      title: L("Get status", "状態を見る"),
      description: L(
        "Return whether the WebUI is open, whether audio is enabled, and what is shown or playing now.",
        "WebUIが開いているか、音が出せるか、今何を表示・再生しているかを返す。",
      ),
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const s = await api("/api/status");
      const pg = s.progression;
      const lines = [
        L(`WebUI: ${s.browsers ? `open (audio ready: ${s.audioReady})` : "not open"}`, `WebUI: ${s.browsers ? `開いている（音声有効 ${s.audioReady}）` : "開いていない"}`),
        L(`Showing: ${s.current ? (s.current.quiz ? "? (quiz)" : s.current.title) : "nothing"}`, `表示中: ${s.current ? (s.current.quiz ? "?（クイズ中）" : s.current.title) : "なし"}`),
      ];
      if (pg) {
        const bpm = Math.round(pg.bpm);
        lines.push(
          L(
            `Progression: ${pg.quiz ? `${pg.chords.length} chords (quiz)` : pg.chords.join(" → ")}, ${pg.playing ? "playing" : "paused"}, BPM ${bpm}`,
            `進行: ${pg.quiz ? `${pg.chords.length}コード（クイズ中）` : pg.chords.join(" → ")}、${pg.playing ? "再生中" : "停止中"}、BPM ${bpm}`,
          ),
        );
      }
      return text(lines.join("\n"));
    },
  );

  return server;
}

// ---------- HTTP ----------
// Refuse requests whose Origin is not localhost, so web pages can't call this directly (DNS rebinding).
// tunnel-client is not a browser and sends no Origin.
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
    // Stateless: no GET (server notification stream) and no DELETE (end session)
    res.writeHead(405, { allow: "POST" });
    return res.end();
  }
  let body: unknown;
  try {
    body = await readBody(req);
  } catch {
    return jsonError(res, 400, "invalid JSON");
  }
  // Stateless: a new server and transport per request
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
  console.log(`claude_chord MCP: http://${HOST}:${MCP_PORT}/mcp (plays on ${APP})`);
});
