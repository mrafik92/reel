import { expect, mock, test } from "bun:test";
import { uiMock } from "./uiMock";

mock.module("@reel/ui", uiMock);
const { decideProfile } = await import("../src/lib/playback");

test.each([8, 10])("VOD advertises HEVC at the probed %i-bit depth", (depth) => {
  const g = globalThis as { MediaSource?: unknown };
  const previous = g.MediaSource;
  try {
    g.MediaSource = {
      isTypeSupported: (mime: string) => mime.includes("hvc1.1.6.") ||
        (depth === 10 && mime.includes("hvc1.2.4.")),
    };
    expect(decideProfile().profile?.video).toEqual([
      { codec: "hevc", max_bit_depth: depth, max_profile: depth === 10 ? "main 10" : "main", hdr: [] },
    ]);
  } finally {
    g.MediaSource = previous;
  }
});

test("the startup fallback advertises H.264 video only (#245)", () => {
  const g = globalThis as { MediaSource?: unknown };
  const previous = g.MediaSource;
  try {
    g.MediaSource = { isTypeSupported: (mime: string) => mime.includes("avc1.") || mime.includes("hvc1.") };
    const codecs = (o?: { h264Only?: boolean }) => decideProfile(o).profile?.video.map((v) => v.codec);
    expect(codecs()).toEqual(["h264", "hevc"]);
    expect(codecs({ h264Only: true })).toEqual(["h264"]);
  } finally {
    g.MediaSource = previous;
  }
});
