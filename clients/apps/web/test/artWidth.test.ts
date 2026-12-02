import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { billboardArtWidth, coverArtWidth, coverWidth, IMAGE_WIDTHS, imageStep, tvBillboardPx } from "../src/lib/artWidth";
import { TV_METRICS } from "../src/lib/rowGeometry";

describe("image widths (#416)", () => {
  test("the same steps as the server's image cache", () => {
    const src = readFileSync(join(import.meta.dir, "../../../../server/crates/metadata/src/images.rs"), "utf8");
    const m = /pub const WIDTHS: &\[u32\] = &\[([^\]]+)\]/.exec(src);
    expect(m).not.toBeNull();
    expect(m![1]!.split(",").map((s) => Number(s.trim()))).toEqual([...IMAGE_WIDTHS]);
  });

  test("the smallest step that covers the width, never more than the largest", () => {
    expect(imageStep(1)).toBe(92);
    expect(imageStep(780)).toBe(780);
    expect(imageStep(781)).toBe(1280);
    expect(imageStep(1281)).toBe(1920);
    expect(imageStep(5000)).toBe(1920);
  });

  test("cover: a box wider than 16:9 draws the picture at its width, a taller one at its height × 16/9", () => {
    expect(coverWidth(1776, 720)).toBe(1776);
    expect(coverWidth(360, 425)).toBeCloseTo(755.6, 1);
  });
});

describe("billboard backdrop width", () => {
  test("TV: from the layout, gutter to gutter", () => {
    expect(tvBillboardPx(1920, 1)).toBe(1776);
    expect(tvBillboardPx(1920, 1, { ...TV_METRICS, gutter: 0 })).toBe(1920);
    // the same screen reported as 1280 px at 1.5 device pixels per px
    expect(tvBillboardPx(1280, 1.5)).toBe(1776);
    expect(billboardArtWidth({ tv: true, viewportW: 1920, dpr: 1 })).toBe(1920);
    expect(billboardArtWidth({ tv: true, viewportW: 1280, dpr: 1.5 })).toBe(1920);
  });

  test("TV: a 4K panel still gets the largest step, not the original", () => {
    expect(billboardArtWidth({ tv: true, viewportW: 1920, dpr: 2 })).toBe(1920);
  });

  test("TV: a missing or broken devicePixelRatio counts as 1", () => {
    expect(billboardArtWidth({ tv: true, viewportW: 1280, dpr: undefined })).toBe(1280);
    expect(billboardArtWidth({ tv: true, viewportW: 1920, dpr: 0 })).toBe(1920);
    expect(billboardArtWidth({ tv: true, viewportW: 1920, dpr: NaN })).toBe(1920);
  });

  test("desktop: the card's width in device pixels", () => {
    // 1280-wide window, 1 device px per px: the card is about 1230 px
    expect(billboardArtWidth({ tv: false, boxW: 1232, boxH: 451, viewportW: 1280, dpr: 1 })).toBe(1280);
    // a small window
    expect(billboardArtWidth({ tv: false, boxW: 700, boxH: 256, viewportW: 750, dpr: 1 })).toBe(780);
    // a laptop with a dense screen: 1400 px at 2× is 2800, so the largest step
    expect(billboardArtWidth({ tv: false, boxW: 1400, boxH: 512, viewportW: 1440, dpr: 2 })).toBe(1920);
  });

  test("phone: the tall card draws the picture at its height × 16/9", () => {
    // 390 px wide phone at 3×: card 358 × 422, drawn 750 px wide = 2250 device px
    expect(billboardArtWidth({ tv: false, boxW: 358, boxH: 422, viewportW: 390, dpr: 3 })).toBe(1920);
    // the same phone at 1× (an emulator): 750 px
    expect(billboardArtWidth({ tv: false, boxW: 358, boxH: 422, viewportW: 390, dpr: 1 })).toBe(780);
  });

  test("not laid out yet: the window's width", () => {
    expect(billboardArtWidth({ tv: false, boxW: 0, boxH: 0, viewportW: 1280, dpr: 1 })).toBe(1280);
    expect(billboardArtWidth({ tv: false, boxW: 0, boxH: 0, viewportW: 1280, dpr: 2 })).toBe(1920);
  });
});

describe("title card backdrop width (#429)", () => {
  test("TV today: the 58 rem card under a 60vh cap, 1392 × 648 px, needs the largest step", () => {
    expect(coverArtWidth({ boxW: 1392, boxH: 648, viewportW: 1920, dpr: 1 })).toBe(1920);
  });

  test("it follows the card's drawn size, whatever the layout (#424's two candidates)", () => {
    // a picture about 700 px wide beside the text
    expect(coverArtWidth({ boxW: 700, boxH: 394, viewportW: 1920, dpr: 1 })).toBe(780);
    // a picture about 1560 px wide across the card
    expect(coverArtWidth({ boxW: 1560, boxH: 640, viewportW: 1920, dpr: 1 })).toBe(1920);
    // a box taller than 16:9 draws the picture at its height × 16/9
    expect(coverArtWidth({ boxW: 600, boxH: 500, viewportW: 1920, dpr: 1 })).toBe(1280);
  });

  test("desktop and phones in device pixels", () => {
    // a 928 px card on a 1× desktop, and on a 2× laptop
    expect(coverArtWidth({ boxW: 928, boxH: 522, viewportW: 1440, dpr: 1 })).toBe(1280);
    expect(coverArtWidth({ boxW: 928, boxH: 522, viewportW: 1440, dpr: 2 })).toBe(1920);
    // a 390 px phone at 3×: the art is the screen's width at 16:9
    expect(coverArtWidth({ boxW: 390, boxH: 219, viewportW: 390, dpr: 3 })).toBe(1280);
  });

  test("not laid out yet: the window's width, never the original", () => {
    expect(coverArtWidth({ boxW: 0, boxH: 0, viewportW: 1920, dpr: 1 })).toBe(1920);
    expect(coverArtWidth({ boxW: 0, boxH: 0, viewportW: 3840, dpr: 2 })).toBe(1920);
  });
});
