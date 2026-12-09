// Reactions (#524): the path of one balloon, apart from the component so tests can import it.

/**
 * Where one balloon goes: a random spot along the bottom, how far up and sideways it drifts, how
 * long it takes and how it sways. `rnd` is injectable for tests.
 */
export function balloonPath(width: number, height: number, size: number, rnd: () => number = Math.random) {
  return {
    x: Math.round(width * (0.06 + rnd() * 0.82)),
    rise: Math.round(height * (0.62 + rnd() * 0.12)),
    drift: Math.round((rnd() - 0.5) * width * 0.08),
    ms: Math.round(3600 + rnd() * 1300),
    sway: Math.round(size * (0.12 + rnd() * 0.15)),
    swayMs: Math.round(900 + rnd() * 700),
  };
}
