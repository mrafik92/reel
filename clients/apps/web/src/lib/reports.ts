import type { IconName } from "@reel/ui";
import type { ReportDto, ReportReason } from "../api/types";

/** "Report a problem" (#144): reasons, their wording, and the title page's status line. */
export const REPORT_REASONS: { value: ReportReason; title: string; detail: string; icon: IconName }[] = [
  { value: "wrong_file", title: "Wrong movie or episode", detail: "The video is a different title", icon: "film" },
  { value: "wrong_match", title: "Wrong title, poster or details", detail: "The video is right, its information isn't", icon: "info" },
  { value: "broken", title: "Won't play or bad quality", detail: "Corrupt, cam copy, wrong language, audio out of sync", icon: "alert" },
  { value: "subtitles", title: "Subtitles missing or wrong", detail: "For a language you choose", icon: "cc" },
  { value: "other", title: "Something else", detail: "Tell the admin in your own words", icon: "more" },
];

export const reasonTitle = (r: ReportReason): string => REPORT_REASONS.find((x) => x.value === r)?.title ?? r;

/** What happens next, in the words shown before sending. */
export function consequence(reason: ReportReason, admin: boolean): string {
  switch (reason) {
    case "wrong_file":
    case "broken":
      return admin
        ? "Reel blocklists this release in Radarr or Sonarr, deletes the file and searches for another. Watch progress stays."
        : "An admin checks it. If they agree, Reel replaces the file with another download.";
    case "wrong_match":
      return "An admin fixes the match. Nothing is deleted.";
    case "subtitles":
      return "Reel records it and tells the admin.";
    default:
      return "The admin gets your message.";
  }
}

/** One line for a title's open reports ("Replacing this file", "Reported · waiting for an admin"). */
export function reportLine(reports: ReportDto[], admin: boolean): string | undefined {
  const r = reports.find((x) => x.status === "replacing") ?? reports.find((x) => x.status === "failed") ?? reports[0];
  if (!r) return undefined;
  if (r.status === "replacing") return "Replacing this file. The new download shows in Downloads.";
  if (r.status === "failed") return admin ? `Replacement failed: ${r.outcome ?? "see Settings → Reports"}` : "Replacing this file failed. An admin will look at it.";
  return `Reported: ${reasonTitle(r.reason).toLowerCase()}. Waiting for an admin.`;
}

