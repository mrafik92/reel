import { describe, expect, test } from "bun:test";
import { chromecastRow } from "../src/lib/casting/chromecastRow";

describe("Chromecast row in Play on… (#378)", () => {
  test("stays enabled before Chrome has looked for devices", () => {
    // Chrome reports NO_DEVICES_AVAILABLE until its picker opens; the picker does the search.
    const r = chromecastRow("ready", "NO_DEVICES_AVAILABLE", false, "");
    expect(r.enabled).toBe(true);
    expect(r.detail).not.toMatch(/no cast devices/i);
  });

  test("enabled once devices are known, connecting or connected", () => {
    expect(chromecastRow("ready", "NOT_CONNECTED", false, "")).toEqual({ enabled: true, detail: "Pick your Chromecast in the next step" });
    expect(chromecastRow("ready", "CONNECTING", false, "").enabled).toBe(true);
    expect(chromecastRow("ready", "CONNECTED", true, "").detail).toBe("Playing now");
    expect(chromecastRow("ready", "CONNECTED", false, "").detail).toBe("Connected — tap to play here");
  });

  test("disabled while the SDK loads or when casting isn't possible here", () => {
    expect(chromecastRow("idle", "NO_DEVICES_AVAILABLE", false, "").enabled).toBe(false);
    expect(chromecastRow("loading", "NO_DEVICES_AVAILABLE", false, "").enabled).toBe(false);
    expect(chromecastRow("unavailable", "NO_DEVICES_AVAILABLE", false, "Use Google Chrome to cast")).toEqual({
      enabled: false,
      detail: "Use Google Chrome to cast",
    });
    expect(chromecastRow("unavailable", "NO_DEVICES_AVAILABLE", false, "").detail).toBe("Not available in this browser");
  });
});
