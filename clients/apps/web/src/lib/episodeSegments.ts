import type { EpisodeSegment as Segment } from "@reel/ui";

type Segmented = { duration_s: number; segments?: Segment[] | null };

/** The stretch of a multi-episode file that belongs to `itemId` (#25); undefined for ordinary files. */
export function episodeSegment(file: Segmented | undefined, itemId: number): Segment | undefined {
  return file?.segments?.find((s) => s.item_id === itemId);
}

/** The episode that follows `seg` in the same file, if any. */
export function segmentAfter(file: Segmented | undefined, seg: Segment): Segment | undefined {
  return file?.segments?.find((s) => s.item_id !== seg.item_id && Math.abs(s.start_s - seg.end_s) < 0.5);
}

/**
 * Where to start, in seconds of the file: `?start=0` is the episode's beginning, `?t=` is a file
 * position, otherwise resume the item's progress (a fraction of the episode, or of the file).
 */
export function resumePosition(
  file: Segmented | undefined,
  itemId: number,
  o: { start?: string; t?: string; progress?: number | null },
): number {
  const seg = episodeSegment(file, itemId);
  const from = seg?.start_s ?? 0;
  if (o.start === "0") return from;
  if (o.t) return Number(o.t) || from;
  const p = o.progress;
  if (!p || p >= 0.95 || !file) return from;
  return seg ? seg.start_s + p * (seg.end_s - seg.start_s) : p * file.duration_s;
}
