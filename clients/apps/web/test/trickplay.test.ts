import { expect, test } from "bun:test";
import { frameAt } from "../src/lib/trickplay";

const index = { interval_s: 10, frame_count: 28, columns: 5, rows: 5, sheets: ["first", "second"] };

test("selects the preceding cue and advances across sprite rows and sheets", () => {
  expect(frameAt(index, 9.9)).toMatchObject({ url: "first", column: 0, row: 0 });
  expect(frameAt(index, 50)).toMatchObject({ url: "first", column: 0, row: 1 });
  expect(frameAt(index, 249.9)).toMatchObject({ url: "first", column: 4, row: 4 });
  expect(frameAt(index, 250)).toMatchObject({ url: "second", column: 0, row: 0 });
});

test("clamps to real frames and omits unavailable previews", () => {
  expect(frameAt(index, -1)).toMatchObject({ url: "first", column: 0, row: 0 });
  expect(frameAt(index, 300)).toMatchObject({ url: "second", column: 2, row: 0 });
  expect(frameAt(undefined, 20)).toBeUndefined();
  expect(frameAt(index, NaN)).toBeUndefined();
  expect(frameAt({ ...index, sheets: [] }, 10)).toBeUndefined();
});
