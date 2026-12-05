/** The part of a text track cue the subtitle overlay reads. */
export interface CueLike {
  startTime: number;
  endTime: number;
  text?: string;
}

/**
 * The cues on screen at `t` (start ≤ t < end), read from the track's cue list rather than the
 * engine's `activeCues`. The LG TV browser stops updating `activeCues` and firing `cuechange` along
 * with `timeupdate` (#468), so the player also draws from its own clock. Cue lists are sorted by
 * start time, so the scan stops at the first cue that starts after `t`.
 */
export function cuesAt<C extends CueLike>(cues: ArrayLike<C> | null | undefined, t: number): C[] {
  const out: C[] = [];
  if (!cues || !Number.isFinite(t)) return out;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]!;
    if (c.startTime > t) break;
    if (t < c.endTime) out.push(c);
  }
  return out;
}
