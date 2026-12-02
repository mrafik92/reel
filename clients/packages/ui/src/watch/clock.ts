/**
 * Time for the room controller: an injectable clock and timers (tests drive them by hand), and the
 * NTP-style offset to the server's clock (design doc §3.2).
 */

export interface Timers {
  /** Wall-clock milliseconds (the server's `s` is wall-clock too). */
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

export const realTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
};

export interface ClockSample {
  /** Server clock minus client clock, ms. */
  offsetMs: number;
  rttMs: number;
}

/**
 * Offset from `ping{c}` / `pong{c, s}` pairs: offset = `s − (c + rtt/2)`. Keeps the last
 * `keep` samples and trusts the one with the lowest round trip, which had the least queueing to
 * distort it.
 */
export class ClockOffset {
  private samples: ClockSample[] = [];

  constructor(private keep = 8) {}

  /**
   * A pong arrived at client time `receivedMs` for a ping sent at `c`. Returns the sample, or
   * `undefined` for one that can't be right (negative or absurd round trip).
   */
  add(c: number, s: number, receivedMs: number): ClockSample | undefined {
    const rttMs = receivedMs - c;
    if (!(rttMs >= 0) || rttMs > 10_000 || !isFinite(s)) return undefined;
    const sample = { offsetMs: s - (c + rttMs / 2), rttMs };
    this.samples.push(sample);
    if (this.samples.length > this.keep) this.samples.shift();
    return sample;
  }

  /** The lowest-RTT sample of the last `keep`, if any. */
  best(): ClockSample | undefined {
    let b: ClockSample | undefined;
    for (const s of this.samples) if (!b || s.rttMs < b.rttMs) b = s;
    return b;
  }

  get ready(): boolean {
    return this.samples.length > 0;
  }

  /** Server clock minus client clock (0 until the first sample). */
  get offsetMs(): number {
    return this.best()?.offsetMs ?? 0;
  }

  reset(): void {
    this.samples = [];
  }
}
