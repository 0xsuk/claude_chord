// CLI that Claude runs. Starts the server in the background if it is not running.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initNodeLang, saveLang } from "../node/lang.ts";
import { findChrome, killTree, openUrl, ROOT, RUN, spawnDetached, spawnTs } from "../node/proc.ts";
import { getLang, isLang, L, tr } from "../core/i18n.ts";
import { remoteCommand } from "./remote.ts";
import { fetchSamples } from "./samples.ts";
import { parseBeats, resolvePlay, splitChordBeats, titleOf, type PlayPayload, type PlayRequest, type ProgressionRequest } from "../core/request.ts";

/** Beats for display (0.5 -> 1/2, 1.75 -> 1 3/4) */
function fmtBeats(b: number): string {
  const whole = Math.floor(b);
  const q = Math.round((b - whole) * 4);
  const frac = q === 0 ? "" : q === 2 ? "1/2" : `${q}/4`;
  return whole === 0 ? frac : frac ? `${whole} ${frac}` : String(whole);
}

/** "2 beats" / "2拍" */
function beatsText(b: number): string {
  return L(`${fmtBeats(b)} beat${b > 1 ? "s" : ""}`, `${fmtBeats(b)}拍`);
}

/** Progression line: chords with lengths, current one in [ ] */
function progLine(pg: any): string {
  return pg.chords
    .map((c: string, i: number) => `${i === pg.now ? "[" : ""}${pg.quiz ? "?" : c}(${beatsText(pg.lengths[i])})${i === pg.now ? "]" : ""}`)
    .join(" → ");
}

const startedMsg = () => L(`(started the server; log: ${LOG_FILE})`, `（サーバーを起動した。ログ: ${LOG_FILE}）`);
const serverDown = () => L("the server is not running", "サーバーが止まっている");
import { VOICINGS, type VoicingKind } from "../core/voicing.ts";
import { randomQuizChord } from "../core/quiz.ts";

initNodeLang();

const PORT = Number(process.env.CLAUDE_CHORD_PORT ?? 5175);
const BASE = `http://127.0.0.1:${PORT}`;
const PID_FILE = join(RUN, PORT === 5175 ? "server.pid" : `server-${PORT}.pid`); // one per port (otherwise trying another port would lose track of the default server)
const LOG_FILE = join(RUN, "server.log");

function help(): string {
  return L(
    `Usage (on Windows use chord.cmd, or npm run chord -- ...):
  ./chord "<chord name or note list>" [options]   show on the keyboard and play
  ./chord prog "<chord1>[:beats]" "<chord2>[:beats]" ... [--bpm n] [--loop]
                                                   play a progression in order (all shown as boxes, current one colored)
  ./chord --dry "<...>"                            show how it is read, without playing
  ./chord status                                   browser connection, audio and MIDI device status
  ./chord pause / resume                           pause / resume the progression
  ./chord jump <n>                                 go to chord n (when paused, plays only that chord)
  ./chord bpm <n>                                  change the progression tempo
  ./chord len <n> <beats>                          change the length of chord n (quarter-beat steps)
  ./chord quiz [--level 1|2|3]                     play a random chord with the answer hidden (1: triads 2: 7ths etc. 3: tensions)
  ./chord reveal                                   show the quiz answer on screen and here
  ./chord clear                                    clear the display (also stops a progression)
  ./chord metro <BPM> / metro off                  start / stop the metronome (sounds in each browser)
  ./chord rec <sec> [--bpm n]                      record MIDI, then print it (time, beat, offset, pedal)
                                                   --bpm also starts the metronome; clicks are recorded if it is on
  ./chord rec start [sec] [--bpm n] / rec stop     start recording / stop and print it (default 30 s, max 300)
  ./chord rec show [ID] [--json]                   print a saved recording (latest by default). rec list lists them
  ./chord lang [en|ja]                             show / set the language (screen, CLI and remote replies)
  ./chord remote start|url|stop|log|prompt         remote play from ChatGPT over ngrok (start prints the URL;
                                                   prompt prints the text to paste into ChatGPT)
  ./chord samples                                  download the piano samples to public/samples (optional)
  ./chord open                                     open in a browser
  ./chord serve                                    run the server in the foreground
  ./chord start                                    just start the server in the background
  ./chord stop                                     stop the background server

Options:
  --voicing <${VOICINGS.join("|")}>   default close (left-hand bass + right hand)
  --inv <n>        inversion (1 = 1st inversion), stacked in one hand
  --arp            arpeggiate from the bottom
  --dur <sec>      how long to sound (default 3)
  --json           print the result as JSON
  --bpm <n>        prog tempo (default 80)
  --beats <n>      prog: beats for chords without :beats (default 2)
  --each <sec>     prog: seconds per chord (instead of --bpm)
  --loop           loop the prog (stops on ./chord clear or the next ./chord)
  --quiz           quiz: the screen shows "?" instead of the chord name, tones and degrees (key colors
                   and note names stay). CLI output hides the answer too. Reveal with ./chord reveal
                   or the "Show answer" button on screen

Examples:
  ./chord "Cmaj7"
  ./chord "Dm7" --inv 1
  ./chord "G7(b9,13)" --voicing drop2
  ./chord "Am7/G"
  ./chord "F3 A3 C4 E4"
  ./chord prog "AbM7" "G7" "Cm7" "Eb7" --loop
  ./chord prog "CM7:3" "Bm7:2" "Bbm7:1" "Am7:3" "GM7:3" --bpm 118 --loop`,
    `使い方（Windows では chord.cmd か npm run chord -- ...）:
  ./chord "<コード名 or 音名リスト>" [オプション]   鍵盤に表示して鳴らす
  ./chord prog "<コード1>[:拍数]" "<コード2>[:拍数]" ... [--bpm 数] [--loop]
                                                   進行を同じ間隔で順に鳴らす（全部並べて表示し、今のコードに色）
  ./chord --dry "<...>"                            解釈結果だけ表示（鳴らさない）
  ./chord status                                   ブラウザ接続・音声・MIDIデバイスの状態
  ./chord pause / resume                           進行を一時停止 / 再開
  ./chord jump <n>                                 進行の n 番目へ（停止中ならそのコードだけ鳴らす）
  ./chord bpm <n>                                  進行のテンポを変える
  ./chord len <n> <拍数>                           進行の n 番目の長さを変える（1/4拍刻み）
  ./chord quiz [--level 1|2|3]                     ランダムなコードを答えを伏せて鳴らす（1: 三和音 2: 7th など 3: テンション）
  ./chord reveal                                   クイズの答えを画面に出し、ここにも出す
  ./chord clear                                    表示を消す（進行も止まる）
  ./chord metro <BPM> / metro off                  メトロノームを鳴らす / 止める（各ブラウザで鳴る）
  ./chord rec <秒> [--bpm 数]                      MIDI を録音し、終わったら中身（時刻・拍・ずれ・ペダル）を出す
                                                   --bpm を付けるとメトロノームも鳴らす。鳴っていればクリックも記録する
  ./chord rec start [秒] [--bpm 数] / rec stop     録音を始める / 止めて中身を出す（秒の既定 30、最大 300）
  ./chord rec show [ID] [--json]                   保存した録音を読む（既定は最新）。rec list で一覧
  ./chord lang [en|ja]                             言語を見る / 変える（画面、CLI、リモートの返事）
  ./chord remote start|url|stop|log|prompt         ChatGPT から ngrok 経由で弾く入口（start で URL を出す。
                                                   prompt は ChatGPT に貼る文を出す）
  ./chord samples                                  ピアノ音源を public/samples に落とす（なくても動く）
  ./chord open                                     ブラウザで開く
  ./chord serve                                    サーバーを前面で起動
  ./chord start                                    サーバーを裏で起動するだけ
  ./chord stop                                     裏で動いているサーバーを止める

オプション:
  --voicing <${VOICINGS.join("|")}>   既定は close（左手ベース + 右手）
  --inv <n>        転回形（1 = 第1転回形）。片手で積む
  --arp            下から順に分散して鳴らす
  --dur <秒>       鳴らす長さ（既定 3）
  --json           結果を JSON で出す
  --bpm <数>       prog のテンポ（既定 80）
  --beats <数>     prog で拍数を書いていないコードの拍数（既定 2）
  --each <秒>      prog で1コードあたりの秒数（--bpm の代わりに使える）
  --loop           prog をループする（./chord clear か次の ./chord で止まる）
  --quiz           クイズ。画面のコード名・構成音・度数を「?」で伏せる（鍵盤の色と音名は出す）。
                   CLI の出力でも答えを伏せる。答えは ./chord reveal か画面の「答えを見る」

例:
  ./chord "Cmaj7"
  ./chord "Dm7" --inv 1
  ./chord "G7(b9,13)" --voicing drop2
  ./chord "Am7/G"
  ./chord "F3 A3 C4 E4"
  ./chord prog "AbM7" "G7" "Cm7" "Eb7" --loop
  ./chord prog "CM7:3" "Bm7:2" "Bbm7:1" "Am7:3" "GM7:3" --bpm 118 --loop`,
  );
}

function parseArgs(argv: string[]) {
  const req: PlayRequest = { input: "" };
  const flags = { json: false, dry: false };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) fail(L(`${a} needs a value`, `${a} に値がない`));
      return v;
    };
    if (a === "--voicing" || a === "-v") req.voicing = next() as VoicingKind;
    else if (a === "--inv" || a === "--inversion") req.inversion = parseInt(next(), 10);
    else if (a === "--arp") req.arp = true;
    else if (a === "--dur" || a === "--duration") req.duration = parseFloat(next());
    else if (a === "--json") flags.json = true;
    else if (a === "--dry") flags.dry = true;
    else if (a === "--quiz") req.quiz = true;
    else if (a === "-h" || a === "--help") {
      console.log(help());
      process.exit(0);
    } else rest.push(a);
  }
  req.input = rest.join(" ");
  if (req.voicing && !VOICINGS.includes(req.voicing)) fail(L(`--voicing must be one of ${VOICINGS.join(", ")}`, `--voicing は ${VOICINGS.join(", ")} のどれか`));
  if (req.inversion !== undefined && !Number.isInteger(req.inversion)) fail(L("--inv must be an integer", "--inv は整数"));
  return { req, flags };
}

function fail(msg: string): never {
  console.error(`ERROR ${msg}`);
  process.exit(1);
}

async function api(path: string, body?: unknown): Promise<any> {
  const res = await fetch(BASE + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}

async function alive(): Promise<boolean> {
  try {
    const r = await fetch(BASE + "/api/status", { signal: AbortSignal.timeout(800) });
    return r.ok;
  } catch {
    return false;
  }
}

async function ensureServer(): Promise<boolean> {
  if (await alive()) return false;
  mkdirSync(RUN, { recursive: true });
  const pid = spawnTs("src/server/server.ts", [], LOG_FILE);
  writeFileSync(PID_FILE, String(pid));
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await alive()) return true;
  }
  fail(L(`the server did not start. Log: ${LOG_FILE}`, `サーバーが起動しない。ログ: ${LOG_FILE}`));
}

function describe(p: Omit<PlayPayload, "id">) {
  const lines: string[] = [];
  lines.push(titleOf(p));
  if (p.source === "chord") lines.push(`${L("Tones", "構成音")}: ${p.tones.map((t) => `${t.name}(${t.label})`).join(" ")}`);
  const lh = L(",LH", ",左手");
  lines.push(
    `${L("Plays", "鳴らす音")}: ${p.notes.map((n) => `${n.name}${n.label ? `(${n.label}${n.hand === "L" ? lh : ""})` : ""}`).join(" ")}`,
  );
  for (const w of p.warnings) lines.push(`${L("Note", "注意")}: ${tr(w)}`);
  return lines.join("\n");
}

function describeStatus(s: any): string[] {
  const lines: string[] = [];
  if (!s.browsers) {
    lines.push(L(`Browser: not connected -> open it with ./chord open (http://localhost:${PORT})`, `ブラウザ: 未接続 → ./chord open で開く（http://localhost:${PORT}）`));
  } else {
    lines.push(L(`Browser: ${s.browsers} (audio enabled ${s.audioReady})`, `ブラウザ: ${s.browsers}（音声有効 ${s.audioReady}）`));
    if (!s.audioReady) lines.push(L('Audio: not enabled yet. Ask the user to press "Enable sound" in the browser', "音声: まだ有効になっていない。ブラウザで「音を出す」を押してもらう"));
  }
  return lines;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd) {
    console.log(help());
    return;
  }

  if (cmd === "serve") {
    const child = spawn(process.execPath, [join(ROOT, "node_modules/tsx/dist/cli.mjs"), join(ROOT, "src/server/server.ts")], {
      cwd: ROOT,
      stdio: "inherit",
    });
    child.on("exit", (c) => process.exit(c ?? 0));
    return;
  }

  if (cmd === "remote") return remoteCommand(argv.slice(1));
  if (cmd === "samples") return fetchSamples();
  if (cmd === "lang") {
    const v = argv[1];
    if (!v) return console.log(getLang());
    if (!isLang(v)) fail(L("lang is en or ja", "lang は en か ja"));
    saveLang(v);
    if (await alive()) await api("/api/lang", { lang: v });
    return console.log(L(`Language: ${v} (screen, CLI and remote replies)`, `言語: ${v}（画面、CLI、リモートの返事）`));
  }

  if (cmd === "stop") {
    if (!existsSync(PID_FILE)) return console.log(L("no background server", "裏で起動したサーバーはない"));
    const pid = parseInt(readFileSync(PID_FILE, "utf8"), 10);
    killTree(pid);
    unlinkSync(PID_FILE);
    return console.log(L("stopped", "停止した"));
  }

  if (cmd === "start") {
    // just start the server in the background (used by the MCP server)
    const started = await ensureServer();
    return console.log(started ? L(`started the server (log: ${LOG_FILE})`, `サーバーを起動した（ログ: ${LOG_FILE}）`) : L("the server is already running", "サーバーは起動済み"));
  }

  if (cmd === "open") {
    const started = await ensureServer();
    if (started) console.log(L(`started the server (log: ${LOG_FILE})`, `サーバーを起動した（ログ: ${LOG_FILE}）`));
    // Open a dedicated Chrome window with autoplay allowed.
    // In a normal tab the browser blocks sound until the first click.
    const url = `http://localhost:${PORT}`;
    const chrome = findChrome();
    if (chrome) {
      spawnDetached(
        chrome,
        [
          `--app=${url}`,
          "--autoplay-policy=no-user-gesture-required",
          `--user-data-dir=${join(RUN, "chrome-profile")}`, // own profile, so it starts separately from any open Chrome
          "--no-first-run",
          "--no-default-browser-check",
        ],
      );
      return console.log(L(`opened: ${url} (dedicated window; sound works right away; MIDI permission is asked once)`, `開いた: ${url}（専用ウィンドウ。最初から音が出る。MIDIの許可は初回だけ聞かれる）`));
    }
    openUrl(url);
    return console.log(L(`opened: ${url} (Chrome not found, so the default browser; click once to enable sound)`, `開いた: ${url}（Chrome が見つからないので普通のブラウザ。最初に一度クリックが要る）`));
  }

  if (cmd === "status") {
    if (!(await alive())) return console.log(L("Server: stopped (./chord open starts and opens it)", "サーバー: 停止中（./chord open で起動して開く）"));
    const s = await api("/api/status");
    if (argv.includes("--json")) return console.log(JSON.stringify(s, null, 2));
    console.log(L(`Server: running http://localhost:${PORT}`, `サーバー: 起動中 http://localhost:${PORT}`));
    for (const l of describeStatus(s)) console.log(l);
    const none = L("none", "なし");
    console.log(`${L("MIDI inputs (seen by the browser)", "MIDI入力（ブラウザから見えるもの）")}: ${s.midiInputs.length ? s.midiInputs.join(", ") : none}`);
    console.log(`${L("MIDI events received", "MIDI受信イベント数")}: ${s.midiEvents}`);
    console.log(`${L("Metronome", "メトロノーム")}: ${s.metro?.on ? `BPM ${s.metro.bpm}` : L("off", "止まっている")}`);
    if (s.rec) console.log(L(`Recording: ${s.rec.id} (${s.rec.elapsed}/${s.rec.sec} s)`, `録音中: ${s.rec.id}（${s.rec.elapsed}/${s.rec.sec}秒）`));
    const cur = s.current
      ? s.current.quiz
        ? L("? (quiz; answer hidden)", "?（クイズ中。答えは伏せている）")
        : `${titleOf(s.current)}  ${s.current.notes.join(" ")}`
      : none;
    console.log(`${L("Showing", "表示中")}: ${cur}`);
    if (s.progression) {
      const pg = s.progression;
      console.log(
        `${L("Progression", "進行")}: ${progLine(pg)}  ${pg.playing ? L("playing", "再生中") : L("paused", "停止中")}  BPM ${Math.round(pg.bpm)}${pg.loop ? `  ${L("loop", "ループ")}` : ""}`,
      );
    }
    return;
  }

  if (cmd === "quiz") {
    const li = argv.indexOf("--level");
    const level = li >= 0 ? parseInt(argv[li + 1] ?? "", 10) : 2;
    if (![1, 2, 3].includes(level)) fail(L("--level must be 1, 2 or 3", "--level は 1, 2, 3 のどれか"));
    const req: PlayRequest = { input: randomQuizChord(level), quiz: true };
    const local = resolvePlay(req);
    if (!local.ok) fail(local.error);
    const started = await ensureServer();
    const r = await api("/api/play", req);
    if (!r.ok) fail(r.error);
    console.log(
      L(
        `OK quiz (level ${level}, ${r.played.notes.length} notes, repeats every 4 beats until revealed). Answer hidden. Reveal with ./chord reveal`,
        `OK クイズ（レベル${level}、${r.played.notes.length}音、答えを出すまで4拍ごとに鳴らし続ける）。答えは伏せた。出すときは ./chord reveal`,
      ),
    );
    if (started) console.log(startedMsg());
    for (const l of describeStatus(r)) console.log(l);
    return;
  }

  if (cmd === "reveal") {
    if (!(await alive())) fail(serverDown());
    const s = await api("/api/reveal", {});
    const ans = L("Answer", "答え");
    if (s.progression) console.log(`${ans}: ${s.progression.chords.join(" → ")}`);
    else if (s.current) console.log(`${ans}: ${titleOf(s.current)}  ${s.current.notes.join(" ")}`);
    return console.log(L("also shown on screen", "画面にも出した"));
  }

  if (cmd === "clear") {
    if (!(await alive())) return console.log(L("the server is not running; nothing to do", "サーバー停止中なので何もしない"));
    await api("/api/clear", {});
    return console.log(L("cleared", "消した"));
  }

  if (cmd === "metro") {
    const v = argv[1];
    if (!v) fail(L("metro takes a BPM or off (e.g. ./chord metro 100)", "metro には BPM か off を渡す（例: ./chord metro 100）"));
    const started = await ensureServer();
    let body: Record<string, unknown>;
    if (/^(off|stop|0)$/i.test(v)) body = { on: false };
    else {
      const n = parseFloat(v);
      if (!(n >= 20 && n <= 300)) fail(L("BPM must be 20-300", "BPM は 20〜300"));
      body = { on: true, bpm: n };
    }
    const r = await api("/api/metro", body);
    if (!r.ok) fail(r.error);
    console.log(r.metro.on ? L(`OK metronome BPM ${r.metro.bpm}`, `OK メトロノーム BPM ${r.metro.bpm}`) : L("OK metronome stopped", "OK メトロノームを止めた"));
    if (started) console.log(startedMsg());
    for (const l of describeStatus(r)) console.log(l);
    return;
  }

  if (cmd === "rec") {
    const a = argv.slice(1);
    const sub = a[0] && /^[a-z]+$/.test(a[0]) ? a.shift()! : "";
    const bi = a.indexOf("--bpm");
    const bpm = bi >= 0 ? parseFloat(a.splice(bi, 2)[1] ?? "") : undefined;
    if (bpm !== undefined && !(bpm >= 20 && bpm <= 300)) fail(L("--bpm must be 20-300", "--bpm は 20〜300"));
    const asJson = a.includes("--json");
    const pos = a.filter((x) => !x.startsWith("--"));
    const printTake = (r: any) => {
      if (!r.ok) fail(r.error);
      if (!r.take) return console.log(L("no recording arrived (no browser open, or it closed before sending)", "録音が届かなかった（ブラウザが開いていないか、送る前に閉じた）"));
      console.log(asJson ? JSON.stringify(r.take, null, 2) : r.text);
      console.log(`\n${L("Saved to", "保存先")}: recordings/${r.take.id}.json`);
    };
    if (sub === "show") {
      if (!(await alive())) fail(serverDown());
      return printTake(await api(`/api/rec/take${pos[0] ? `?id=${encodeURIComponent(pos[0])}` : ""}`));
    }
    if (sub === "list") {
      if (!(await alive())) fail(serverDown());
      const r = await api("/api/rec/list");
      if (r.recording) console.log(L(`Recording: ${r.recording.id} (${r.recording.elapsed}/${r.recording.sec} s)`, `録音中: ${r.recording.id}（${r.recording.elapsed}/${r.recording.sec}秒）`));
      return console.log(r.takes.length ? r.takes.join("\n") : L("no recordings yet", "録音はまだない"));
    }
    if (sub === "stop") {
      if (!(await alive())) fail(serverDown());
      return printTake(await api("/api/rec/stop", {}));
    }
    if (sub !== "" && sub !== "start") fail(L("rec takes seconds / start / stop / show / list", "rec の後ろは 秒数 / start / stop / show / list"));
    const sec = pos[0] === undefined ? (sub === "start" ? 30 : NaN) : parseFloat(pos[0]);
    if (!(sec >= 1 && sec <= 300)) fail(L("seconds must be 1-300 (e.g. ./chord rec 10)", "秒数は 1〜300（例: ./chord rec 10）"));
    await ensureServer();
    const r = await api("/api/rec/start", { sec, bpm });
    if (!r.ok) fail(r.error);
    const metro = r.bpm ? `  ${L("metronome", "メトロノーム")} BPM ${r.bpm}` : "";
    if (sub === "start")
      return console.log(
        L(
          `OK recording ${r.id} (stops after ${sec} s; to stop early: ./chord rec stop)${metro}`,
          `OK 録音開始 ${r.id}（${sec}秒で止まる。途中で止めるなら ./chord rec stop）${metro}`,
        ),
      );
    console.error(L(`Recording ${r.id} (${sec} s)${metro}…`, `録音中 ${r.id}（${sec}秒）${metro}…`));
    return printTake(await api("/api/rec/wait", {}));
  }

  if (cmd === "pause" || cmd === "resume" || cmd === "jump" || cmd === "bpm" || cmd === "len") {
    if (!(await alive())) fail(serverDown());
    let body: Record<string, unknown> = { action: cmd };
    if (cmd === "jump") {
      const n = parseInt(argv[1] ?? "", 10);
      if (!(n >= 1)) fail(L("jump takes a number counted from 1 (e.g. ./chord jump 3)", "jump には 1 から数えた番号を渡す（例: ./chord jump 3）"));
      body = { action: "jump", index: n - 1 };
    }
    if (cmd === "bpm") {
      const n = parseFloat(argv[1] ?? "");
      if (!(n > 0)) fail(L("bpm takes a number (e.g. ./chord bpm 100)", "bpm には数を渡す（例: ./chord bpm 100）"));
      body = { action: "bpm", bpm: n };
    }
    if (cmd === "len") {
      const n = parseInt(argv[1] ?? "", 10);
      if (!(n >= 1) || argv[2] === undefined) fail(L("len takes a number and beats (e.g. ./chord len 3 1/2)", "len には 番号 と 拍数 を渡す（例: ./chord len 3 1/2）"));
      if (parseBeats(argv[2]) === null) fail(L("beats must be 0.25-16 in quarter-beat steps (e.g. 3, 1/2, 0.75)", "拍数は1/4拍刻みで 0.25〜16（例 3, 1/2, 0.75）"));
      body = { action: "length", index: n - 1, beats: argv[2] };
    }
    const r = await api("/api/progression/control", body);
    if (!r.ok) fail(r.error);
    const pg = r.progression;
    console.log(
      `OK ${pg.playing ? L("playing", "再生中") : L("paused", "停止中")}  BPM ${pg.bpm}  ${progLine(pg)}`,
    );
    return;
  }

  if (cmd === "prog") {
    const chords: string[] = [];
    const body: ProgressionRequest = { chords };
    let asJson = false;
    const a = argv.slice(1);
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (x === "--each") body.each = parseFloat(a[++i]);
      else if (x === "--bpm") body.bpm = parseFloat(a[++i]);
      else if (x === "--beats") body.beats = a[++i];
      else if (x === "--loop") body.loop = true;
      else if (x === "--quiz") body.quiz = true;
      else if (x === "--arp") body.arp = true;
      else if (x === "--voicing" || x === "-v") body.voicing = a[++i] as VoicingKind;
      else if (x === "--json") asJson = true;
      else chords.push(x);
    }
    if (chords.length < 2) fail(L('a progression needs 2 or more chords (e.g. ./chord prog "Dm7" "G7" "CM7")', '進行にはコードを2つ以上渡す（例: ./chord prog "Dm7" "G7" "CM7"）'));
    // parse everything locally first to report errors early
    const lines: string[] = [];
    let prevRight: number[] | undefined;
    for (let i = 0; i < chords.length; i++) {
      const { chord, beats } = splitChordBeats(chords[i]);
      if (beats !== undefined && parseBeats(beats) === null) fail(L(`chord ${i + 1} "${chords[i]}": beats must be 0.25-16 in quarter-beat steps (e.g. :3 :1/2 :0.75)`, `${i + 1}個目の "${chords[i]}": 拍数は1/4拍刻みで 0.25〜16（例 :3 :1/2 :0.75）`));
      const r = resolvePlay({ input: chord, voicing: body.voicing, prevRight });
      if (!r.ok) fail(L(`chord ${i + 1} "${chord}": ${r.error}`, `${i + 1}個目の "${chord}": ${r.error}`));
      prevRight = r.payload.notes.filter((n) => n.hand === "R").map((n) => n.midi);
      lines.push(describe(r.payload).split("\n").slice(0, 3).join("  |  "));
    }
    const started = await ensureServer();
    const r = await api("/api/progression", body);
    if (!r.ok) fail(r.error);
    if (asJson) return console.log(JSON.stringify(r, null, 2));
    const pg = r.progression;
    if (body.quiz) {
      console.log(
        L(
          `OK quiz (progression of ${r.started.length} chords, ${r.started.map((_: string, i: number) => `?(${beatsText(pg.lengths[i])})`).join(" → ")}, BPM ${Math.round(pg.bpm)}, ${pg.loop ? "loop" : "once"}). Answer hidden. Reveal with ./chord reveal`,
          `OK クイズ（進行 ${r.started.length}コード、${r.started.map((_: string, i: number) => `?(${beatsText(pg.lengths[i])})`).join(" → ")}、BPM ${Math.round(pg.bpm)}、${pg.loop ? "ループ" : "1回"}）。答えは伏せた。出すときは ./chord reveal`,
        ),
      );
      if (started) console.log(startedMsg());
      for (const l of describeStatus(r)) console.log(l);
      return;
    }
    console.log(
      L(
        `OK progression ${r.started.map((n: string, i: number) => `${n}(${beatsText(pg.lengths[i])})`).join(" → ")} (BPM ${Math.round(pg.bpm)}, ${body.loop ? "loop" : "once"})`,
        `OK 進行 ${r.started.map((n: string, i: number) => `${n}(${beatsText(pg.lengths[i])})`).join(" → ")}（BPM ${Math.round(pg.bpm)}、${body.loop ? "ループ" : "1回"}）`,
      ),
    );
    console.log(
      L(
        "  Controls: ./chord pause | resume | jump <n> | bpm <n> | len <n> <beats>   stop everything: ./chord clear",
        "  操作: ./chord pause | resume | jump <番号> | bpm <数> | len <番号> <拍数>   全部止めるなら ./chord clear",
      ),
    );
    for (const l of lines) console.log("  " + l);
    if (started) console.log(startedMsg());
    for (const l of describeStatus(r)) console.log(l);
    return;
  }

  const { req, flags } = parseArgs(argv);
  if (!req.input) fail(L("give a chord name or note names", "コード名か音名を渡す"));

  if (flags.dry) {
    const r = resolvePlay(req);
    if (!r.ok) fail(r.error);
    return console.log(flags.json ? JSON.stringify(r.payload, null, 2) : describe(r.payload));
  }

  // parse locally first to report errors early
  const local = resolvePlay(req);
  if (!local.ok) fail(local.error);

  const started = await ensureServer();
  const r = await api("/api/play", req);
  if (!r.ok) fail(r.error);
  if (flags.json) return console.log(JSON.stringify(r, null, 2));
  if (req.quiz)
    console.log(
      L(
        `OK quiz (${r.played.notes.length} notes, repeats every 4 beats until revealed). Answer hidden. Reveal with ./chord reveal`,
        `OK クイズ（${r.played.notes.length}音、答えを出すまで4拍ごとに鳴らし続ける）。答えは伏せた。出すときは ./chord reveal`,
      ),
    );
  else console.log(`OK ${describe(r.played)}`);
  if (started) console.log(startedMsg());
  for (const l of describeStatus(r)) console.log(l);
}

// don't crash when output is piped to head etc. and closed early
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
});

main().catch((e) => fail(String(e?.message ?? e)));
