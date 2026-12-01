import { detectDeviceProfile } from "../../../packages/ui/src/profile";

/**
 * Stand-in for the @reel/ui barrel, which pulls in Solid components. Bun shares `mock.module` across
 * test files in a run, so every file must register this same mock or results depend on file order.
 */
export const uiMock = () => ({
  clientName: "web",
  deviceNameFor: () => "Web",
  presetFor: () => "web_chrome",
  detectDeviceProfile,
  isTvUserAgent: () => false,
  getServerUrl: () => "https://reel.test",
  onServerUrlChange: () => undefined,
  setApiBase: () => undefined,
  serverUrl: (p: string) => `http://reel.test${p}`,
});
