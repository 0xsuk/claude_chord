// Unify chord names under one convention.
// However the input is written (maj7, △7, M7 ...), the name is rebuilt from the chord tones.
// Both Claude's chords and MIDI detection results go through this function.
//
// Convention (the style common in Japanese chord charts, also widely understood elsewhere)
//   major 7th: M7, M9, M13       minor: m, m7, m9 ...     minor-major 7th: mM7
//   half-diminished: m7(b5)      diminished: dim, dim7    augmented: aug, aug7, augM7
//   sus: sus4, sus2, 7sus4       sixth: 6, m6, 6(9), m6(9)
//   tensions without a 7th: add9, add11 ... (altered tensions in parentheses, e.g. (b9))
//   tensions with a 7th: natural 9/11/13 fold into the number (9, 11, 13), the rest in parentheses: 7(b9,13)
//   omissions: (omit3) (omit5)   slash bass: /E
import { nameOf, type Spelled } from "./notes.ts";

interface Labeled {
  label: string;
}

export function formatChordName(root: Spelled, tones: Labeled[], bass: Spelled | null): string {
  return nameOf(root) + chordSuffix(tones) + (bass ? "/" + nameOf(bass) : "");
}

export function chordSuffix(tones: Labeled[]): string {
  const L = new Set(tones.map((t) => t.label));
  const has = (l: string) => L.has(l);

  // power chord
  if (L.size === 2 && has("1") && has("5")) return "5";

  const third = has("3") ? "M" : has("b3") ? "m" : null;
  const sus4 = has("4");
  const sus2 = has("2");
  const fifth = has("5") ? "P" : has("b5") ? "d" : has("#5") ? "A" : null;
  const seventh = has("7") ? "M" : has("b7") ? "m" : has("bb7") ? "d" : null;
  const six = has("6");

  let quality = "";
  let fifthShown = false; // whether the altered 5th is shown by the quality
  let usedSeventh = false;

  // ---- basic quality ----
  if (third === "m" && fifth === "d" && seventh === "d") {
    quality = "dim7";
    fifthShown = true;
    usedSeventh = true;
  } else if (third === "m" && fifth === "d" && seventh === null && !six) {
    quality = "dim";
    fifthShown = true;
  } else if (third === "m" && fifth === "d" && seventh === "M") {
    quality = "dimM7";
    fifthShown = true;
    usedSeventh = true;
  } else if (third === "M" && fifth === "A" && (seventh === null || seventh === "m" || seventh === "M") && !six) {
    quality = "aug";
    fifthShown = true;
  } else if (third === "m") {
    quality = "m";
  }

  // ---- 7th, folding in natural tensions (9 -> 11 -> 13) ----
  const absorbed = new Set<string>();
  let num = "";
  if (seventh && !usedSeventh) {
    let n = 7;
    if (has("9")) {
      n = 9;
      absorbed.add("9");
      if (has("11")) {
        n = 11;
        absorbed.add("11");
      }
      if (has("13")) {
        n = 13;
        absorbed.add("13");
      }
    }
    num = (seventh === "M" ? "M" : "") + n;
    usedSeventh = true;
  }

  // m7(b5): half-diminished shows b5 in parentheses
  let suffix = quality;
  if (quality === "m" && seventh === "M") suffix = "mM" + num.slice(1);
  else suffix += num;

  // sixth
  if (six && !usedSeventh) suffix += "6"; // the 9 of 6(9) is added by the parentheses step below

  // sus (when there is no 3rd)
  let susText = "";
  if (!third) {
    if (sus4) susText = "sus4";
    else if (sus2) susText = "sus2";
  }

  // ---- what goes in parentheses ----
  const paren: string[] = [];
  const adds: string[] = [];
  if (!fifthShown) {
    if (fifth === "d") paren.push("b5");
    if (fifth === "A") paren.push("#5");
  }
  if (!third && sus4 && sus2) adds.push("add2");
  if (third && sus2) adds.push("add2");
  if (third && sus4) adds.push("add4");

  const tensionOrder = ["b9", "9", "#9", "11", "#11", "b13", "13"];
  for (const t of tensionOrder) {
    if (!has(t) || absorbed.has(t)) continue;
    const natural = !t.startsWith("b") && !t.startsWith("#");
    if (!usedSeventh && natural && !six) adds.push("add" + t);
    else paren.push(t);
  }

  // omissions. Dominant 11th (no 3rd by convention) and sus don't get omit3
  const dom11 = seventh === "m" && absorbed.has("11") && !third;
  if (!third && !susText && !dom11) paren.push("omit3");
  if (!fifth) paren.push("omit5");

  // a lone add without a 7th is attached directly ("add9"); with other parentheses it goes inside them
  let out = suffix + susText;
  if (adds.length && paren.length === 0 && adds.length === 1) {
    out += adds[0];
  } else {
    paren.unshift(...adds);
  }
  if (paren.length) out += `(${paren.join(",")})`;
  return out;
}
