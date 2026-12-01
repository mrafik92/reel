import type { DownloadItem } from "../api/types";

export interface DownloadGroup {
  item: DownloadItem;
  records: DownloadItem[];
}

const PRIORITY: Partial<Record<DownloadItem["state"], number>> = {
  import_blocked: 0, failed: 1, stalled: 2, downloading: 3, importing: 4, queued: 5,
};

export function groupDownloads(items: DownloadItem[]): DownloadGroup[] {
  const groups = new Map<string, DownloadGroup>();
  for (const item of items) {
    // IDs are scoped to one Arr instance. Records without an ID remain independent.
    const key = item.download_id
      ? `download:${item.arr_server_id}:${item.download_id.toLowerCase()}`
      : `record:${item.id}`;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { item, records: [item] });
      continue;
    }
    group.records.push(item);
    const current = group.item;
    const rank = PRIORITY[item.state] ?? 6;
    if (rank < (PRIORITY[current.state] ?? 6)
      || (item.state === current.state && reasonRank(item) > reasonRank(current))) {
      group.item = item;
    }
  }
  return [...groups.values()];
}

function reasonRank(item: DownloadItem): number {
  const reason = item.status_text ?? item.error;
  if (!reason) return 0;
  return /already (?:been )?imported|one or more episodes expected/i.test(reason) ? 1 : 2;
}

export function manualImportInfo(items: DownloadItem[]): { reason?: string; hint: string } | undefined {
  const blocked = items.filter((item) => item.state === "import_blocked");
  const item = groupDownloads(blocked).map((g) => g.item).sort((a, b) => reasonRank(b) - reasonRank(a))[0];
  if (!item) return;
  return {
    reason: item.status_text ?? item.error ?? undefined,
    hint: `In ${item.arr_name}, open Activity → Queue and choose Manual Import.`,
  };
}

/** Reason and hint as one sentence pair: "Reason. Hint." */
export function manualImportText(info: { reason?: string; hint: string }): string {
  const reason = info.reason?.trim();
  return reason ? `${/[.!?]$/.test(reason) ? reason : `${reason}.`} ${info.hint}` : info.hint;
}
