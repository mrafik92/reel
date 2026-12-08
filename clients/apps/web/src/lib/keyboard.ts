/**
 * The TV search keyboard (#483): the key layouts and what a key does to the text. TV never focuses a
 * real text box on Search, so the TV's own keyboard never opens; these keys type instead.
 */

export type KbLang = "en" | "ar";

/** Six keys a row. English: a–z then the digits. Arabic: the 28 letters in alphabetical order, then
 * the hamza forms, ta marbuta and alef maqsura (36 keys, so the digits stay on the ABC side). */
export const KB_KEYS: Record<KbLang, string[]> = {
  en: "abcdefghijklmnopqrstuvwxyz1234567890".split(""),
  ar: "ا ب ت ث ج ح خ د ذ ر ز س ش ص ض ط ظ ع غ ف ق ك ل م ن ه و ي ء آ أ إ ؤ ئ ة ى".split(" "),
};

export const KB_COLS = 6;

const LANG_KEY = "reel.search.kbLang";

/** The layout this device used last (English the first time). */
export function loadKbLang(): KbLang {
  try {
    return localStorage.getItem(LANG_KEY) === "ar" ? "ar" : "en";
  } catch {
    return "en";
  }
}

export function saveKbLang(lang: KbLang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* storage disabled */
  }
}

export type KbAction = { char: string } | "space" | "delete" | "clear";

/** The text after a key press. No leading or double spaces; delete removes one character. */
export function applyKey(text: string, action: KbAction): string {
  if (action === "clear") return "";
  if (action === "delete") return Array.from(text).slice(0, -1).join("");
  if (action === "space") return !text || text.charAt(text.length - 1) === " " ? text : text + " ";
  return text + action.char;
}

/** True for text written right to left (the query line and the grid follow it). */
export function isRtl(text: string): boolean {
  return /[֐-ࣿ]/.test(text);
}
