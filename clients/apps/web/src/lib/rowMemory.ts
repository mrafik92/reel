/**
 * Where the viewer was on each TV row page, per app load (`components/next/TvRows.tsx`): Back to a page
 * lands on the same stop, tile and title. Kept outside the engine so the source switch (#434) can forget
 * a tab's positions without loading the TV engine.
 */
export interface RowMemory {
  stop: number;
  tile: number;
  rows: Map<string, number>;
}

const memories = new Map<string, RowMemory>();

export function rowMemoryOf(key: string): RowMemory {
  let m = memories.get(key);
  if (!m) {
    m = { stop: 0, tile: 0, rows: new Map() };
    memories.set(key, m);
  }
  return m;
}

/** Forget the pages whose key matches: they open at their first stop again. */
export function forgetRowMemory(match: (key: string) => boolean): void {
  memories.forEach((_, k) => {
    if (match(k)) memories.delete(k);
  });
}
