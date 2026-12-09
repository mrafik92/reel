import { describe, expect, test } from "bun:test";
import { REACTIONS } from "../../../packages/ui/src/watch/protocol";
import { balloonPath } from "../src/components/watch/balloonPath";

describe("reaction balloons (#524)", () => {
  test("start along the bottom, rise most of the way and take about 4 s", () => {
    for (const r of [0, 0.5, 0.999]) {
      const p = balloonPath(1000, 600, 64, () => r);
      expect(p.x).toBeGreaterThanOrEqual(60);
      expect(p.x).toBeLessThanOrEqual(880);
      expect(p.rise).toBeGreaterThanOrEqual(372);
      expect(p.rise).toBeLessThanOrEqual(444);
      expect(Math.abs(p.drift)).toBeLessThanOrEqual(40);
      expect(p.ms).toBeGreaterThanOrEqual(3600);
      expect(p.ms).toBeLessThanOrEqual(4900);
    }
  });

  test("nine reactions, in the order the trays show them", () => {
    expect([...REACTIONS]).toEqual(["heart", "laugh", "thumbs_up", "fire", "party", "wow", "shock", "sad", "angry"]);
  });
});
