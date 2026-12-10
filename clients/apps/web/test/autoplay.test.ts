import { describe, expect, test } from "bun:test";
import { UP_NEXT_SECONDS, upNextAt } from "../src/lib/autoplay";

const credits = (start_s: number, end_s: number) => ({ kind: "credits" as const, start_s, end_s, source: "chapter" as const, confidence: 1 });
const intro = { kind: "intro" as const, start_s: 2, end_s: 20, source: "chapter" as const, confidence: 1 };

describe("upNextAt (#535)", () => {
  test("starts with the credits", () => {
    expect(upNextAt([intro, credits(2580, 2700)], 2700)).toBe(2580);
  });

  test("without a credits marker: the last seconds", () => {
    expect(upNextAt(undefined, 2700)).toBe(2700 - UP_NEXT_SECONDS);
    expect(upNextAt([intro], 2700)).toBe(2700 - UP_NEXT_SECONDS);
  });

  test("the last credits marker wins, and never later than the countdown needs", () => {
    expect(upNextAt([credits(300, 320), credits(2600, 2700)], 2700)).toBe(2600);
    expect(upNextAt([credits(2697, 2700)], 2700)).toBe(2700 - UP_NEXT_SECONDS);
  });

  test("nothing while the length is unknown or too short", () => {
    expect(upNextAt(undefined, 0)).toBeUndefined();
    expect(upNextAt(undefined, NaN)).toBeUndefined();
    expect(upNextAt(undefined, UP_NEXT_SECONDS)).toBeUndefined();
  });
});
