import { describe, expect, test } from "bun:test";
import { chooseFlag } from "../src/lib/flag";

describe("mode flags (#415)", () => {
  test("without a query value or a remembered choice the build's default counts", () => {
    expect(chooseFlag(null, null, true)).toEqual({ on: true, store: null });
    expect(chooseFlag(null, null, false)).toEqual({ on: false, store: null });
  });

  test("a query value wins over the default and is remembered, on or off", () => {
    expect(chooseFlag("0", null, true)).toEqual({ on: false, store: "0" });
    expect(chooseFlag("false", null, true)).toEqual({ on: false, store: "0" });
    expect(chooseFlag("1", null, false)).toEqual({ on: true, store: "1" });
    expect(chooseFlag("true", null, false)).toEqual({ on: true, store: "1" });
  });

  test("the remembered choice holds on later pages of the session, against the default", () => {
    expect(chooseFlag(null, "0", true)).toEqual({ on: false, store: null });
    expect(chooseFlag(null, "1", false)).toEqual({ on: true, store: null });
  });

  test("a query value replaces the remembered choice", () => {
    expect(chooseFlag("1", "0", true)).toEqual({ on: true, store: "1" });
    expect(chooseFlag("0", "1", false)).toEqual({ on: false, store: "0" });
  });

  test("the sign-in page's ?next=<path> is not a flag value", () => {
    expect(chooseFlag("/movies?lib=2", null, true)).toEqual({ on: true, store: null });
    expect(chooseFlag("/link?code=AB12", "0", true)).toEqual({ on: false, store: null });
    expect(chooseFlag("", null, true)).toEqual({ on: true, store: null });
  });
});
