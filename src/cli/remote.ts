// `chord remote ...`: start the remote gateway (src/remote/gateway.ts) and an ngrok tunnel to it,
// so ChatGPT (or anything that can run curl) can play through https://<ngrok domain>/p/<token>/...
//
//   chord remote start    start the app, the gateway and the tunnel in the background; print the URL
//   chord remote url      print the URL to call, and the URL to open the screen on another device
//   chord remote stop     stop the gateway and the tunnel (the app keeps running)
//   chord remote log [n]  show the last n requests (default 20)
//   chord remote prompt   print the prompt to paste into ChatGPT, with the URL filled in
//
// ngrok must be installed and logged in (`ngrok config add-authtoken ...`). A free account has one
// fixed domain, so the URL stays the same across restarts.
// The token is in ~/.config/claude-chord/remote-token (made on first start, chmod 600).
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getLang, L } from "../core/i18n.ts";
import { chordStart, isAlive, killTree, ROOT, RUN, spawnDetached, spawnTs, which } from "../node/proc.ts";

const PORT = Number(process.env.CLAUDE_CHORD_REMOTE_PORT ?? 5190);
const TOKEN_FILE = process.env.CLAUDE_CHORD_REMOTE_TOKEN_FILE ?? join(homedir(), ".config", "claude-chord", "remote-token");
const pidFile = (name: string) => join(RUN, `${name}.pid`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fail(m: string): never {
  console.error(`ERROR ${m}`);
  process.exit(1);
}

function pidAlive(name: string): boolean {
  if (!existsSync(pidFile(name))) return false;
  const pid = parseInt(readFileSync(pidFile(name), "utf8"), 10);
  return pid > 0 && isAlive(pid);
}

async function gatewayAlive(): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(800) })).ok;
  } catch {
    return false;
  }
}

async function tunnelUrl(): Promise<string | null> {
  try {
    const r = await (await fetch("http://127.0.0.1:4040/api/tunnels", { signal: AbortSignal.timeout(800) })).json();
    const t = (r.tunnels ?? []).find((x: any) => String(x.public_url).startsWith("https://"));
    return t ? String(t.public_url) : null;
  } catch {
    return null;
  }
}

const token = () => readFileSync(TOKEN_FILE, "utf8").trim();

async function start() {
  await chordStart();
  if (!(await gatewayAlive())) {
    writeFileSync(pidFile("remote"), String(spawnTs("src/remote/gateway.ts", [], join(RUN, "remote.log"))));
    for (let i = 0; i < 60 && !(await gatewayAlive()); i++) await sleep(250);
    if (!(await gatewayAlive())) fail(L(`the gateway did not start. Log: ${join(RUN, "remote.log")}`, `入口が起動しない。ログ: ${join(RUN, "remote.log")}`));
  }
  if (!pidAlive("ngrok") && !(await tunnelUrl())) {
    if (!which("ngrok")) fail(L("ngrok is not installed. Get it from https://ngrok.com/download and add your authtoken", "ngrok がない。https://ngrok.com/download から入れて authtoken を登録する"));
    const pid = spawnDetached("ngrok", ["http", `127.0.0.1:${PORT}`, "--log", "stdout", "--log-format", "json"], join(RUN, "ngrok.log"));
    if (pid) writeFileSync(pidFile("ngrok"), String(pid));
    for (let i = 0; i < 60 && !(await tunnelUrl()); i++) await sleep(250);
  }
  await url();
}

async function url() {
  const u = await tunnelUrl();
  if (!u) fail(L(`no tunnel URL yet. Log: ${join(RUN, "ngrok.log")}`, `トンネルの URL がまだない。ログ: ${join(RUN, "ngrok.log")}`));
  console.log(`REMOTE_PLAY_URL=${u}/p/${token()}`);
  console.log(L(`Screen (open in a browser on another device): ${u}/p/${token()}/ui/`, `画面（別の端末のブラウザで開く）: ${u}/p/${token()}/ui/`));
  console.log(L("Example:", "例:") + ` curl -sG "$REMOTE_PLAY_URL/play" --data-urlencode "chords=Dm7,G7,CM7"`);
}

async function prompt() {
  const u = await tunnelUrl();
  if (!u) fail(L("the tunnel is not running. Run `chord remote start` first", "トンネルが動いていない。先に chord remote start"));
  // The prompt is between <!-- prompt:start --> and <!-- prompt:end --> in the README (inside the ``` block)
  const readme = readFileSync(join(ROOT, getLang() === "ja" ? "README.ja.md" : "README.md"), "utf8");
  const m = /<!-- prompt:start -->\s*\n`{3,4}\n([\s\S]*?)\n`{3,4}\s*\n<!-- prompt:end -->/.exec(readme);
  if (!m) fail("prompt not found in README");
  console.log(m[1].replace(/^BASE=.*$/m, `BASE=${u}/p/${token()}`));
}

function stop() {
  for (const name of ["remote", "ngrok"]) {
    if (pidAlive(name)) {
      killTree(parseInt(readFileSync(pidFile(name), "utf8"), 10));
      console.log(L(`stopped: ${name}`, `止めた: ${name}`));
    }
    if (existsSync(pidFile(name))) unlinkSync(pidFile(name));
  }
}

function log(n: number) {
  const f = join(RUN, "remote.jsonl");
  if (!existsSync(f)) return console.log(L("no requests yet", "まだリクエストがない"));
  console.log(readFileSync(f, "utf8").trimEnd().split("\n").slice(-n).join("\n"));
}

export async function remoteCommand(args: string[]) {
  const sub = args[0];
  if (sub === "start") return start();
  if (sub === "url") return url();
  if (sub === "stop") return stop();
  if (sub === "prompt") return prompt();
  if (sub === "log") return log(parseInt(args[1] ?? "20", 10) || 20);
  console.log("chord remote start | url | stop | log [n] | prompt");
  process.exit(1);
}
