import { expect, test } from "bun:test";
import { cuesAt } from "../src/lib/subtitleCues";

const cues = [
  { startTime: 1, endTime: 3, text: "a" },
  { startTime: 3, endTime: 5, text: "b" },
  { startTime: 4, endTime: 8, text: "c" },
  { startTime: 10, endTime: 12, text: "d" },
];
const at = (t: number) => cuesAt(cues, t).map((c) => c.text);

test("cues on screen at a position (start inclusive, end exclusive)", () => {
  expect(at(0)).toEqual([]);
  expect(at(1)).toEqual(["a"]);
  expect(at(2.9)).toEqual(["a"]);
  expect(at(3)).toEqual(["b"]);
  expect(at(4.5)).toEqual(["b", "c"]);
  expect(at(9)).toEqual([]);
  expect(at(11)).toEqual(["d"]);
  expect(at(20)).toEqual([]);
});

test("no cue list or no position: nothing", () => {
  expect(cuesAt(null, 2)).toEqual([]);
  expect(cuesAt(cues, NaN)).toEqual([]);
});
