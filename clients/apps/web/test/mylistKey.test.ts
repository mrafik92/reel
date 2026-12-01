import { describe, expect, test } from "bun:test";
import { MY_LIST_KEY, isMyListKey } from "../src/lib/mylistKey";

const key = (init: { key?: string; keyCode?: number }) => ({ key: "", keyCode: 0, ...init }) as KeyboardEvent;

describe("My List colour key", () => {
  test("the yellow key, by name (Chromium TVs) or keyCode (webOS, Tizen)", () => {
    expect(isMyListKey(key({ key: "ColorF2Yellow" }))).toBe(true);
    expect(isMyListKey(key({ key: "Unidentified", keyCode: 405 }))).toBe(true);
    expect(MY_LIST_KEY.label).toContain("My List");
  });

  test("other keys, including the other colour keys, don't toggle", () => {
    for (const k of [{ key: "Enter", keyCode: 13 }, { key: "ColorF0Red", keyCode: 403 }, { key: "ColorF1Green", keyCode: 404 }, { key: "ColorF3Blue", keyCode: 406 }, { key: "y", keyCode: 89 }]) {
      expect(isMyListKey(key(k))).toBe(false);
    }
  });
});
