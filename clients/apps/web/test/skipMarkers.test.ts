import { expect, test } from "bun:test";
import { skipMarkerAt } from "../src/lib/skipMarkers";

test("skip cue begins at the start and disappears at the end", () => {
  const marker = { kind: "intro", start_s: 10, end_s: 30, source: "audio", confidence: 0.87 } as const;
  expect(skipMarkerAt([marker], 9.99)).toBeUndefined();
  expect(skipMarkerAt([marker], 10)).toBe(marker);
  expect(skipMarkerAt([marker], 29.99)).toBe(marker);
  expect(skipMarkerAt([marker], 30)).toBeUndefined();
  expect(skipMarkerAt(undefined, 20)).toBeUndefined();
});
