import { detectDeviceProfile, withoutDirectPlay } from "../../../packages/ui/src/profile";
import { formatRuntime, iso1, isSdh, languageName } from "../../../packages/ui/src/format";

/**
 * Stand-in for the @reel/ui barrel, which pulls in Solid components. Bun shares `mock.module` across
 * test files in a run, so every file must register this same mock or results depend on file order.
 */

/** Player pieces a test can swap in (`uiHooks.createPlayerAdapter`); the default has none. */
export const uiHooks: { createPlayerAdapter: (video: unknown) => unknown } = {
  createPlayerAdapter: () => {
    throw new Error("no player adapter in this test");
  },
};

export const uiMock = () => ({
  clientName: "web",
  deviceNameFor: () => "Web",
  presetFor: () => "web_chrome",
  detectDeviceProfile,
  withoutDirectPlay,
  // Pure helpers the mock-mode fixtures reach through `lib/tracks.ts`.
  iso1,
  isSdh,
  languageName,
  // The player's episode list (#528).
  formatRuntime,
  isTvUserAgent: () => false,
  reelShell: () => null,
  getServerUrl: () => "https://reel.test",
  onServerUrlChange: () => undefined,
  setApiBase: () => undefined,
  serverUrl: (p: string) => `http://reel.test${p}`,
  mediaUrl: (p?: string) => p,
  platform: "web",
  AvPlayAdapter: class AvPlayAdapter {},
  createPlayerAdapter: (video: unknown) => uiHooks.createPlayerAdapter(video),
});
