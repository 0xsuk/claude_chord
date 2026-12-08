// Language for Node processes (CLI, server, remote gateway, MCP server).
// Order: CLAUDE_CHORD_LANG env > ~/.config/claude-chord/settings.json ("lang") > English.
// The browser's language switch writes the settings file through the server, so one switch
// changes the screen, the CLI output and the remote replies together.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type Lang, isLang, setLangResolver } from "../core/i18n.ts";

export const SETTINGS_FILE = process.env.CLAUDE_CHORD_SETTINGS ?? join(homedir(), ".config", "claude-chord", "settings.json");

let cache: { at: number; lang: Lang } | null = null;

function readSettings(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(SETTINGS_FILE, "utf8"));
  } catch {
    return {};
  }
}

export function savedLang(): Lang {
  const env = process.env.CLAUDE_CHORD_LANG;
  if (isLang(env)) return env;
  const now = Date.now();
  if (cache && now - cache.at < 1000) return cache.lang;
  const v = readSettings().lang;
  const lang = isLang(v) ? v : "en";
  cache = { at: now, lang };
  return lang;
}

export function saveLang(lang: Lang) {
  const s = readSettings();
  s.lang = lang;
  mkdirSync(dirname(SETTINGS_FILE), { recursive: true });
  writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2) + "\n");
  cache = { at: Date.now(), lang };
}

export function initNodeLang() {
  setLangResolver(savedLang);
}
