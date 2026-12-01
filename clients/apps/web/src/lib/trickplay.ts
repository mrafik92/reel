import type { TrickplayIndex } from "../api/types";

export interface TrickplayFrame {
  url: string;
  column: number;
  row: number;
  columns: number;
  rows: number;
}

/** Cues are sampled at a fixed interval, with the last sheet potentially only partly filled. */
export function frameAt(index: TrickplayIndex | undefined, seconds: number): TrickplayFrame | undefined {
  if (!index || !Number.isFinite(seconds)) return;
  const { interval_s, frame_count, columns, rows, sheets } = index;
  if (interval_s <= 0 || frame_count <= 0 || columns <= 0 || rows <= 0) return;
  const frame = Math.min(frame_count - 1, Math.max(0, Math.floor(seconds / interval_s)));
  const cells = columns * rows;
  const url = sheets[Math.floor(frame / cells)];
  if (!url) return;
  const cell = frame % cells;
  return { url, columns, rows, column: cell % columns, row: Math.floor(cell / columns) };
}
