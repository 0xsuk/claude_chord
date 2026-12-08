// `chord samples`: download the piano samples (Salamander Grand Piano, as published for Tone.js)
// into public/samples. Optional: without them the page loads the same files from the web.
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { L } from "../core/i18n.ts";
import { ROOT } from "../node/proc.ts";

const BASE = "https://tonejs.github.io/audio/salamander";

export async function fetchSamples() {
  const dir = join(ROOT, "public", "samples");
  mkdirSync(dir, { recursive: true });
  const names = ["A0"];
  for (let o = 1; o <= 7; o++) names.push(`C${o}`, `Ds${o}`, `Fs${o}`, `A${o}`);
  names.push("C8");
  for (const n of names) {
    const f = join(dir, `${n}.mp3`);
    if (existsSync(f) && statSync(f).size > 0) continue;
    const r = await fetch(`${BASE}/${n}.mp3`);
    if (!r.ok) throw new Error(`${n}.mp3: HTTP ${r.status}`);
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
  console.log(L(`done: ${readdirSync(dir).length} files in public/samples`, `完了: public/samples に ${readdirSync(dir).length} ファイル`));
}
