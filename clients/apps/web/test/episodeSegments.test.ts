import { expect, test } from "bun:test";
import { episodeSegment, resumePosition, segmentAfter } from "../src/lib/episodeSegments";

const file = {
  duration_s: 2700,
  segments: [
    { item_id: 2, start_s: 0, end_s: 1300, source: "chapter" as const },
    { item_id: 3, start_s: 1300, end_s: 2700, source: "chapter" as const },
  ],
};

test("an episode of a multi-episode file starts and resumes inside its own stretch", () => {
  expect(resumePosition(file, 3, { start: "0" })).toBe(1300);
  expect(resumePosition(file, 3, {})).toBe(1300);
  expect(resumePosition(file, 3, { progress: 0.5 })).toBe(2000);
  expect(resumePosition(file, 3, { progress: 0.97 })).toBe(1300);
  expect(resumePosition(file, 2, { progress: 0.5 })).toBe(650);
  expect(resumePosition(file, 3, { t: "1500.5" })).toBe(1500.5);
});

test("ordinary files keep the file's clock", () => {
  const plain = { duration_s: 1000 };
  expect(resumePosition(plain, 1, { progress: 0.25 })).toBe(250);
  expect(resumePosition(plain, 1, { start: "0" })).toBe(0);
  expect(resumePosition(undefined, 1, { progress: 0.25 })).toBe(0);
});

test("the next episode in the same file follows on", () => {
  const first = episodeSegment(file, 2)!;
  expect(segmentAfter(file, first)?.item_id).toBe(3);
  expect(segmentAfter(file, episodeSegment(file, 3)!)).toBeUndefined();
  expect(episodeSegment({ duration_s: 5 }, 2)).toBeUndefined();
});
