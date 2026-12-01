import { describe, expect, test } from "bun:test";
import { focusInPage, focusLost, liveLanding } from "../src/lib/landing";

const el = (tagName: string, isConnected = true) => ({ tagName, isConnected }) as unknown as Element;
const pageOf = (...inside: Element[]) => ({ contains: (n: Node) => inside.includes(n as Element) });

describe("focusLost", () => {
  test("nothing, the document, <main> or a removed element is lost focus", () => {
    expect(focusLost(null)).toBe(true);
    expect(focusLost(undefined)).toBe(true);
    expect(focusLost(el("BODY"))).toBe(true);
    expect(focusLost(el("MAIN"))).toBe(true);
    // The IPTV segment after the header re-rendered without it.
    expect(focusLost(el("BUTTON", false))).toBe(true);
  });

  test("a connected control has focus", () => {
    expect(focusLost(el("BUTTON"))).toBe(false);
    expect(focusLost(el("A"))).toBe(false);
  });
});

describe("focusInPage", () => {
  test("the rail item that opened the page is not in the page", () => {
    const rail = el("A");
    const watch = el("BUTTON");
    expect(focusInPage(rail, pageOf(watch))).toBe(false);
    expect(focusInPage(watch, pageOf(watch))).toBe(true);
  });

  test("lost focus and a missing page are never in the page", () => {
    const gone = el("BUTTON", false);
    expect(focusInPage(gone, pageOf(gone))).toBe(false);
    expect(focusInPage(el("BUTTON"), null)).toBe(false);
  });
});

describe("liveLanding", () => {
  const base = { full: false, inPage: false, idle: true, hasWatch: true, ids: [4, 7, 9] };

  test("opening Live TV with nothing tuned lands on Watch, even from the rail", () => {
    expect(liveLanding(base)).toEqual({ kind: "watch" });
  });

  test("full screen and focus already moved inside the page stay put", () => {
    expect(liveLanding({ ...base, full: true })).toEqual({ kind: "stay" });
    expect(liveLanding({ ...base, inPage: true })).toEqual({ kind: "stay" });
  });

  test("while a channel plays, its card takes focus when it's in the row", () => {
    expect(liveLanding({ ...base, idle: false, tunedId: 7 })).toEqual({ kind: "channel", id: 7 });
  });

  test("otherwise the first card of the row", () => {
    expect(liveLanding({ ...base, idle: false, tunedId: 99 })).toEqual({ kind: "channel", id: 4 });
    expect(liveLanding({ ...base, hasWatch: false })).toEqual({ kind: "channel", id: 4 });
    expect(liveLanding({ ...base, hasWatch: false, ids: [] })).toEqual({ kind: "stay" });
  });
});
