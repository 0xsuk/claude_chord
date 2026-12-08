// Starting, stopping and opening things in a way that works on Linux, macOS and Windows.
// No shell is used: every command is a fixed program with fixed arguments.
import { execFile, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
export const RUN = join(ROOT, ".run");
const TSX_CLI = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";

/** Run a TypeScript file with tsx in the background. Output goes to logFile. Returns the pid. */
export function spawnTs(script: string, args: string[], logFile: string, env: NodeJS.ProcessEnv = process.env): number {
  mkdirSync(RUN, { recursive: true });
  const out = openSync(logFile, "a");
  const child = spawn(process.execPath, [TSX_CLI, join(ROOT, script), ...args], {
    cwd: ROOT,
    detached: true, // own process group on Unix, so stop() can end tsx and its child together
    windowsHide: true,
    stdio: ["ignore", out, out],
    env,
  });
  child.unref();
  closeSync(out);
  return child.pid!;
}

/** Run a program in the background with no window and no output. Returns the pid. */
export function spawnDetached(cmd: string, args: string[], logFile?: string): number | undefined {
  let out: number | "ignore" = "ignore";
  if (logFile) {
    mkdirSync(RUN, { recursive: true });
    out = openSync(logFile, "a");
  }
  const child = spawn(cmd, args, { detached: true, windowsHide: true, stdio: ["ignore", out, out] });
  child.on("error", () => {});
  child.unref();
  if (typeof out === "number") closeSync(out);
  return child.pid;
}

/** Run `chord start` (start the app server in the background) and wait for it. */
export function chordStart(): Promise<void> {
  return new Promise((ok, ng) =>
    execFile(process.execPath, [TSX_CLI, join(ROOT, "src/cli/chord.ts"), "start"], { cwd: ROOT, timeout: 30_000, windowsHide: true }, (err) =>
      err ? ng(err) : ok(),
    ),
  );
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Stop a process and its children. */
export function killTree(pid: number) {
  if (IS_WIN) {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid); // the process group (started with detached: true)
  } catch {
    try {
      process.kill(pid);
    } catch {}
  }
}

/** Is a program on PATH? */
export function which(cmd: string): string | null {
  const r = spawnSync(IS_WIN ? "where" : "which", [cmd], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) return null;
  return r.stdout.split(/\r?\n/)[0]?.trim() || null;
}

/** Path of Google Chrome (or Chromium / Edge, which also have Web MIDI), or null. */
export function findChrome(): string | null {
  const env = process.env.CLAUDE_CHORD_CHROME;
  if (env && existsSync(env)) return env;
  if (IS_MAC) {
    for (const app of ["Google Chrome", "Chromium", "Microsoft Edge"]) {
      const p = `/Applications/${app}.app/Contents/MacOS/${app}`;
      if (existsSync(p)) return p;
      const u = join(homedir(), p);
      if (existsSync(u)) return u;
    }
    return null;
  }
  if (IS_WIN) {
    const bases = [process.env["PROGRAMFILES"], process.env["PROGRAMFILES(X86)"], process.env["LOCALAPPDATA"]].filter(Boolean) as string[];
    for (const b of bases) {
      for (const rel of ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe"]) {
        const p = join(b, rel);
        if (existsSync(p)) return p;
      }
    }
    return null;
  }
  for (const b of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]) {
    const p = which(b);
    if (p) return p;
  }
  return null;
}

/** Open a URL in the default browser. */
export function openUrl(url: string) {
  if (IS_MAC) spawnDetached("open", [url]);
  else if (IS_WIN) spawnDetached("cmd", ["/c", "start", "", url]);
  else spawnDetached("xdg-open", [url]);
}
