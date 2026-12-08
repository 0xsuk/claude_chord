// Display language. English is the default; Japanese is the other choice.
// Strings are written inline in both languages: L("English", "日本語").
// Text that is made in one process and shown in another (e.g. chord warnings made on the
// server and shown in each browser) is carried as a Msg ({ en, ja }) and picked with tr().
export type Lang = "en" | "ja";
export const LANGS: Lang[] = ["en", "ja"];
export type Msg = { en: string; ja: string };

let resolve: () => Lang = () => "en";

/** Set how the current language is found (env/config file in Node, localStorage in the browser). */
export function setLangResolver(fn: () => Lang) {
  resolve = fn;
}

export function getLang(): Lang {
  return resolve();
}

export const isLang = (v: unknown): v is Lang => v === "en" || v === "ja";

/** Pick the string for the current language. */
export function L(en: string, ja: string): string {
  return getLang() === "ja" ? ja : en;
}

export const msg = (en: string, ja: string): Msg => ({ en, ja });

/** Text of a Msg in the current (or given) language. Plain strings pass through. */
export function tr(m: Msg | string, lang: Lang = getLang()): string {
  return typeof m === "string" ? m : m[lang];
}
