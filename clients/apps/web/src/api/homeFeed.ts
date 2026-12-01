/**
 * Where the new Home (epic #349) gets its data: the mock fixture with `?mock=1`, otherwise the adapter
 * over today's endpoints. Wave 2 points this at the server feed (`GET /home/feed`, #175) and deletes
 * `homeFeedLegacy.ts`; the components don't change, they only know `lib/feed.ts`.
 */
import type { HomeFeed } from "../lib/feed";
import { MOCK } from "../lib/mode";

let mock: Promise<HomeFeed> | undefined;

export function loadHomeFeed(): Promise<HomeFeed> {
  if (MOCK) return mock || (mock = import("./mock/homeFeed").then((m) => m.mockHomeFeed()));
  return import("./homeFeedLegacy").then((m) => m.legacyHomeFeed());
}
