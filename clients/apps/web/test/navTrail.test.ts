import { describe, expect, test } from "bun:test";
import { notePlace, previousPlace, titleLeave } from "../src/lib/navTrail";

describe("titleLeave (#456)", () => {
  test("from Home the title page replaces the player", () => {
    expect(titleLeave("/item/12", { pathname: "/", search: "" })).toBe("replace");
    expect(titleLeave("/vod/series/9", { pathname: "/shows", search: "" })).toBe("replace");
    expect(titleLeave("/item/12", null)).toBe("replace");
  });

  test("coming from that title's page or pop-over goes back to it", () => {
    expect(titleLeave("/item/12", { pathname: "/item/12", search: "" })).toBe("back");
    expect(titleLeave("/vod/series/9", { pathname: "/vod/series/9", search: "" })).toBe("back");
    expect(titleLeave("/item/12", { pathname: "/", search: "?title=item:12" })).toBe("back");
  });

  test("another title's page is not the way back", () => {
    expect(titleLeave("/item/12", { pathname: "/item/13", search: "" })).toBe("replace");
    expect(titleLeave("/vod/movie/12", { pathname: "/vod/series/12", search: "" })).toBe("replace");
  });

  test("the trail keeps the place before the current one", () => {
    notePlace({ pathname: "/", search: "" });
    notePlace({ pathname: "/item/4", search: "" });
    notePlace({ pathname: "/item/4", search: "" });
    notePlace({ pathname: "/play/40", search: "?t=10" });
    expect(previousPlace()).toEqual({ pathname: "/item/4", search: "" });
  });
});
