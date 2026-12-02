import { expect, test } from "bun:test";
import { addLabel, libraryButton, requestedAside, toggleSeason } from "../src/lib/addToLibrary";

const base = { tmdbId: 603, canRequest: true };
const card = (status: "available" | "partially" | "requested" | "none", library_item_id?: number) => ({ status, library_item_id });
const live = (state: Parameters<typeof requestedAside>[0], progress = 0, request_id = "7") => ({ request_id, state, progress });

test("a title the IPTV catalog links to the library shows In library, also to people who can't request", () => {
  expect(libraryButton({ ...base, libraryItemId: 42 })).toEqual({ kind: "library", itemId: 42 });
  expect(libraryButton({ tmdbId: null, canRequest: false, libraryItemId: 42 })).toEqual({ kind: "library", itemId: 42 });
});

test("no button without a TMDB id, without request rights, or before TMDB answered", () => {
  expect(libraryButton({ tmdbId: null, canRequest: true, card: card("none") })).toEqual({ kind: "none" });
  expect(libraryButton({ tmdbId: 603, canRequest: false, card: card("none") })).toEqual({ kind: "none" });
  // Still loading, or TMDB doesn't know the id (the lookup failed).
  expect(libraryButton({ ...base, card: undefined })).toEqual({ kind: "none" });
  expect(libraryButton({ ...base, card: null })).toEqual({ kind: "none" });
});

test("Add to library when nothing is requested, Adding while a press is on its way", () => {
  expect(libraryButton({ ...base, card: card("none") })).toEqual({ kind: "add", busy: false });
  expect(libraryButton({ ...base, card: card("none"), busy: true })).toEqual({ kind: "add", busy: true });
});

test("a live request shows Requested with its ring, whatever the card said when it loaded", () => {
  expect(libraryButton({ ...base, card: card("none"), progress: live("downloading", 0.42) })).toEqual({ kind: "requested", state: "downloading", progress: 0.42 });
  expect(libraryButton({ ...base, card: undefined, progress: live("searching") })).toEqual({ kind: "requested", state: "searching", progress: 0 });
  expect(libraryButton({ ...base, card: card("none"), progress: live("import_blocked", 1) })).toEqual({ kind: "requested", state: "import_blocked", progress: 1 });
  // Someone else's request (no progress for this user): the card still says requested.
  expect(libraryButton({ ...base, card: card("requested") })).toEqual({ kind: "requested", state: "requested", progress: 0 });
});

test("failed and not-found requests offer Try again, as in Discover", () => {
  expect(libraryButton({ ...base, card: card("none"), progress: live("failed", 0.4, "9") })).toEqual({ kind: "retry", requestId: "9", state: "failed" });
  expect(libraryButton({ ...base, card: card("none"), progress: live("not_found", 0, "9") })).toEqual({ kind: "retry", requestId: "9", state: "not_found" });
});

test("a declined request can be asked for again", () => {
  expect(libraryButton({ ...base, card: card("none"), progress: live("declined") })).toEqual({ kind: "add", busy: false });
});

test("once imported it is In library, with the card's item when it has one", () => {
  expect(libraryButton({ ...base, card: card("none"), progress: live("available", 1) })).toEqual({ kind: "library", itemId: null });
  expect(libraryButton({ ...base, card: card("available", 77), progress: live("available", 1) })).toEqual({ kind: "library", itemId: 77 });
  expect(libraryButton({ ...base, card: card("available", 77) })).toEqual({ kind: "library", itemId: 77 });
  expect(libraryButton({ ...base, card: card("partially", 78) })).toEqual({ kind: "library", itemId: 78 });
});

test("the words follow Discover: Add for auto-approved users, Request for the rest, the picked seasons for a series", () => {
  expect(addLabel({ autoAdd: true, busy: false, media: "movie", picked: null })).toBe("Add to library");
  expect(addLabel({ autoAdd: false, busy: false, media: "movie", picked: null })).toBe("Request");
  expect(addLabel({ autoAdd: true, busy: true, media: "movie", picked: null })).toBe("Adding…");
  expect(addLabel({ autoAdd: true, busy: false, media: "tv", picked: null })).toBe("Add to library");
  expect(addLabel({ autoAdd: true, busy: false, media: "tv", picked: [2] })).toBe("Add to library · 1 season");
  expect(addLabel({ autoAdd: false, busy: false, media: "tv", picked: [1, 3] })).toBe("Request · 2 seasons");
});

test("Requested says how far it got", () => {
  expect(requestedAside("requested", 0, "Requested")).toBe("waiting for approval");
  expect(requestedAside("downloading", 0.429, "Downloading")).toBe("42%");
  expect(requestedAside("stalled", 0.5, "Stalled")).toBe("50%");
  expect(requestedAside("searching", 0, "Searching")).toBe("searching");
});

test("season picks start at all, and ticking every season again means all", () => {
  const all = [1, 2, 3];
  expect(toggleSeason(all, null, 2)).toEqual([1, 3]);
  expect(toggleSeason(all, [1, 3], 2)).toBeNull();
  expect(toggleSeason(all, [3], 1)).toEqual([1, 3]);
  expect(toggleSeason(all, [3], 3)).toEqual([]);
});
