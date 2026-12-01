import { describe, expect, test } from "bun:test";
import { defaultVersion, versionLabels } from "../src/lib/vodVersions";

describe("IPTV version picker (#137)", () => {
  test("labels say what tells the versions apart", () => {
    const labels = versionLabels([
      { id: 1, name: "EN - Dune Part Two (2024) 4K", quality: "4K", language: "English" },
      { id: 2, name: "AR | Dune: Part Two (2024) FHD", quality: "1080p", language: "Arabic" },
      { id: 3, name: "MULTI | Dune: Part Two [HEVC]", language: "Multi-audio", codec: "HEVC" },
      { id: 4, name: "Blade Runner (1982) Director's Cut", cut: "Director’s cut", container: "mkv" },
      { id: 5, name: "Dune Part Two", container: "mp4" },
    ]);
    expect([...labels.values()]).toEqual(["4K · English", "1080p · Arabic", "Multi-audio · HEVC", "Director’s cut", "MP4"]);
  });

  test("identical tags fall back to the category, then a number", () => {
    const labels = versionLabels([
      { id: 1, name: "Heat", quality: "HD", category: "EN | Movies" },
      { id: 2, name: "Heat", quality: "HD", category: "Action" },
      { id: 3, name: "Heat" },
      { id: 4, name: "Heat" },
    ]);
    expect([...labels.values()]).toEqual(["HD · EN | Movies", "HD · Action", "Standard (1)", "Standard (2)"]);
  });

  test("the last played version wins, if it's still listed", () => {
    const v = [{ id: 7, name: "a" }, { id: 8, name: "b" }];
    expect(defaultVersion(v, 8, 7)).toBe(8);
    expect(defaultVersion(v, 99, 7)).toBe(7);
    expect(defaultVersion(undefined, null, 7)).toBe(7);
  });
});
