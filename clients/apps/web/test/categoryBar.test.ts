import { describe, expect, test } from "bun:test";
import { barChips } from "../src/lib/categoryBar";

const tiles = [
  { slug: "romance", label: "Romance" },
  { slug: "comedy", label: "Comedy" },
  { slug: "action", label: "Action" },
  { slug: "quick-watch", label: "Quick watch" },
  { slug: "top-rated", label: "Top rated" },
  { slug: "new", label: "New on Reel" },
  { slug: "drama", label: "Drama" },
];
const slugs = (cs: { slug: string }[]) => cs.map((c) => c.slug);

describe("category page genre bar (#544)", () => {
  test("genres keep the tiles' order and the collections follow them", () => {
    const cs = barChips(tiles, { slug: "action" }, "all");
    expect(slugs(cs)).toEqual(["romance", "comedy", "action", "drama", "quick-watch", "top-rated", "new"]);
    expect(cs.filter((c) => c.collection).map((c) => c.label)).toEqual(["Quick watch", "Top rated", "New on Reel"]);
  });

  test("a chip opens its category under the page's type", () => {
    expect(barChips(tiles, { slug: "action" }, "all")[0]!.path).toBe("/category/romance");
    expect(barChips(tiles, { slug: "action" }, "movie")[0]!.path).toBe("/movies/category/romance");
    expect(barChips(tiles, { slug: "action" }, "show")[3]!.path).toBe("/shows/category/drama");
  });

  test("a category the tiles don't list gets a chip first, once its label is known", () => {
    expect(slugs(barChips(tiles, { slug: "romance-comedy" }, "all"))).toEqual(slugs(barChips(tiles, { slug: "x" }, "all")));
    const cs = barChips(tiles, { slug: "romance-comedy", label: "Romantic comedies" }, "all");
    expect(cs[0]).toEqual({ slug: "romance-comedy", label: "Romantic comedies", path: "/category/romance-comedy", collection: false });
    expect(cs).toHaveLength(tiles.length + 1);
  });

  test("a listed current category isn't added twice, and duplicate tiles collapse", () => {
    expect(barChips(tiles.concat({ slug: "drama", label: "Drama" }), { slug: "drama", label: "Drama" }, "all")).toHaveLength(tiles.length);
  });

  test("no tiles, no chips (the page keeps its plain title)", () => {
    expect(barChips([], { slug: "action" }, "all")).toEqual([]);
    expect(barChips([], { slug: "action", label: "Action" }, "all")).toEqual([]);
  });
});
