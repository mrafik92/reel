import { describe, expect, test } from "bun:test";
import { resolveLegend, type ColorKeyAction, type ColorKeyGroup } from "../src/lib/colorKeyLegend";

let seq = 0;
const group = (actions: ColorKeyAction[], layer = 0): ColorKeyGroup => ({ actions, layer, seq: ++seq });

describe("resolveLegend", () => {
  test("nothing registered shows nothing", () => {
    expect(resolveLegend([])).toEqual([]);
  });

  test("lists keys in remote order, whatever order they were registered in", () => {
    const page = group([{ key: "blue", label: "Zap timing" }, { key: "yellow", label: "Favourite" }]);
    const row = group([{ key: "green", label: "All groups" }, { key: "red", label: "Pin or hide" }]);
    expect(resolveLegend([page, row]).map((i) => i.key)).toEqual(["red", "green", "yellow", "blue"]);
  });

  test("the Play key comes before the colour keys", () => {
    const g = group([{ key: "yellow", label: "My List" }, { key: "play", label: "Resume S1:E7" }]);
    expect(resolveLegend([g])).toEqual([
      { key: "play", label: "Resume S1:E7" },
      { key: "yellow", label: "My List" },
    ]);
  });

  test("only actions that apply now are shown, with their current label", () => {
    let tuned = false;
    let fav = false;
    const g = group([
      { key: "yellow", label: () => (fav ? "Unfavourite" : "Favourite"), when: () => tuned },
      { key: "blue", label: "Zap timing" },
    ]);
    expect(resolveLegend([g])).toEqual([{ key: "blue", label: "Zap timing" }]);
    tuned = true;
    fav = true;
    expect(resolveLegend([g])).toEqual([
      { key: "yellow", label: "Unfavourite" },
      { key: "blue", label: "Zap timing" },
    ]);
  });

  test("a higher layer replaces the page's legend, even with nothing active", () => {
    const page = group([{ key: "green", label: "All groups" }]);
    const dialog = group([{ key: "red", label: "Pin or hide", when: () => false }], 2);
    expect(resolveLegend([page, dialog])).toEqual([]);
    expect(resolveLegend([page])).toEqual([{ key: "green", label: "All groups" }]);
  });

  test("the later registration wins a key both define", () => {
    const a = group([{ key: "yellow", label: "Favourite" }]);
    const b = group([{ key: "yellow", label: "My List" }]);
    expect(resolveLegend([b, a])).toEqual([{ key: "yellow", label: "My List" }]);
    // An inactive later action leaves the key to the earlier one.
    const c = group([{ key: "yellow", label: "Off", when: () => false }]);
    expect(resolveLegend([a, c])).toEqual([{ key: "yellow", label: "Favourite" }]);
  });
});
