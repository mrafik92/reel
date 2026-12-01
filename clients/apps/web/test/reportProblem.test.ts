import { expect, test } from "bun:test";
import type { ReportDto } from "../src/api/types";
import { REPORT_REASONS, reasonTitle, reportLine } from "../src/lib/reports";

const report = (extra: Partial<ReportDto>): ReportDto => ({
  id: 1, item_id: 7, item_title: "The Odyssey (2026)", item_kind: "movie", reason: "broken", status: "open",
  user_id: 2, mine: true, created_at: 0, updated_at: 0, ...extra,
});

test("every reason the server accepts has a label", () => {
  expect(REPORT_REASONS.map((r) => r.value)).toEqual(["wrong_file", "wrong_match", "broken", "subtitles", "other"]);
  expect(reasonTitle("subtitles")).toBe("Subtitles missing or wrong");
});

test("the title page names the most important open report", () => {
  expect(reportLine([], false)).toBeUndefined();
  expect(reportLine([report({})], false)).toBe("Reported: won't play or bad quality. Waiting for an admin.");
  expect(reportLine([report({ id: 2, reason: "subtitles" }), report({ status: "replacing" })], false))
    .toBe("Replacing this file. The new download shows in Downloads.");
  // Only admins see the Arr error text.
  expect(reportLine([report({ status: "failed", outcome: "Radarr failed: 503" })], false))
    .toBe("Replacing this file failed. An admin will look at it.");
  expect(reportLine([report({ status: "failed", outcome: "Radarr failed: 503" })], true)).toBe("Replacement failed: Radarr failed: 503");
});
