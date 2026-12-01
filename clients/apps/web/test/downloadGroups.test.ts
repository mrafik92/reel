import { expect, test } from "bun:test";
import type { DownloadItem } from "../src/api/types";
import { groupDownloads, manualImportInfo, manualImportText } from "../src/lib/downloadGroups";

const item = (id: string, extra: Partial<DownloadItem> = {}): DownloadItem => ({
  id, arr_server_id: 1, arr_name: "Sonarr", media_type: "tv", title: "Common Side Effects",
  episode: 1, download_id: "Pack", state: "import_blocked", progress: 1, ...extra,
});

test("groups one season pack and resolves the useful import diagnostic", () => {
  const first = item("1:1", { status_text: "Episode has already been imported" });
  const blocked = item("1:2", { episode: 2, download_id: "PACK", status_text: "Review file name or manually import" });
  const groups = groupDownloads([first, blocked]);
  expect(groups).toEqual([{ item: blocked, records: [first, blocked] }]);
  expect(manualImportInfo([first, blocked])).toEqual({
    reason: blocked.status_text!,
    hint: "In Sonarr, open Activity → Queue and choose Manual Import.",
  });
});

test("leaves records on separate Arr instances and records without download IDs apart", () => {
  expect(groupDownloads([
    item("1:1"), item("2:1", { arr_server_id: 2 }),
    item("1:2", { download_id: null }), item("1:3", { download_id: null }),
  ])).toHaveLength(4);
});

test("joins the reason and the hint as sentences", () => {
  expect(manualImportText({ reason: "Review file name or manually import", hint: "Fix it in Sonarr." }))
    .toBe("Review file name or manually import. Fix it in Sonarr.");
  expect(manualImportText({ reason: "Done.", hint: "Hint." })).toBe("Done. Hint.");
  expect(manualImportText({ hint: "Hint." })).toBe("Hint.");
});
