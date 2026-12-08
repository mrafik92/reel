import { describe, expect, test } from "bun:test";
import { wheelHidden, wheelScroll, wheelTop } from "../src/lib/titleWheel";

describe("title page action wheel (#481)", () => {
  test("the first option keeps the wheel at the top", () => {
    expect(wheelTop(0, 9)).toBe(0);
    expect(wheelTop(1, 9)).toBe(0);
  });

  test("further down, the highlight stays in the second slot", () => {
    expect(wheelTop(2, 9)).toBe(1);
    expect(wheelTop(5, 9)).toBe(4);
  });

  test("near the end the window stops: no empty slots under the last option", () => {
    expect(wheelTop(7, 9)).toBe(5);
    expect(wheelTop(8, 9)).toBe(5);
  });

  test("four options or fewer never turn", () => {
    for (let i = 0; i < 4; i++) expect(wheelTop(i, 4)).toBe(0);
    expect(wheelTop(2, 3)).toBe(0);
    expect(wheelTop(0, 0)).toBe(0);
  });

  test("a mouse wheel turns it within bounds", () => {
    expect(wheelScroll(0, 1, 9)).toBe(1);
    expect(wheelScroll(5, 1, 9)).toBe(5);
    expect(wheelScroll(0, -1, 9)).toBe(0);
    expect(wheelScroll(0, 3, 3)).toBe(0);
  });

  test("hidden options above and below the window", () => {
    expect(wheelHidden(0, 9)).toEqual({ above: 0, below: 5 });
    expect(wheelHidden(4, 9)).toEqual({ above: 4, below: 1 });
    expect(wheelHidden(5, 9)).toEqual({ above: 5, below: 0 });
    expect(wheelHidden(0, 3)).toEqual({ above: 0, below: 0 });
  });
});
