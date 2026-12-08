import { describe, expect, test } from "bun:test";
import { discoverChoices, type ChoiceInput } from "../src/lib/discoverChoices";

const base: ChoiceInput = { status: "none", inLibrary: false, onIptv: false, canRetry: false, autoAdd: false, busy: false };
const kinds = (o: Partial<ChoiceInput>) => discoverChoices({ ...base, ...o }).map((c) => c.kind);
const labels = (o: Partial<ChoiceInput>) => discoverChoices({ ...base, ...o }).map((c) => c.label);

describe("Discover card OK menu (#496)", () => {
  test("on IPTV: Play now first, then Request, then More info", () => {
    expect(kinds({ onIptv: true })).toEqual(["iptv", "add", "info"]);
    expect(labels({ onIptv: true })).toEqual(["Play now", "Request", "More info"]);
  });

  test("not on IPTV: Request or Add, then More info", () => {
    expect(labels({})).toEqual(["Request", "More info"]);
    expect(labels({ autoAdd: true })).toEqual(["Add", "More info"]);
    expect(labels({ busy: true })).toEqual(["Adding…", "More info"]);
  });

  test("in the library: Play, never IPTV", () => {
    expect(kinds({ status: "available", inLibrary: true, onIptv: true })).toEqual(["play", "info"]);
    expect(kinds({ dlState: "available", onIptv: true })).toEqual(["play", "info"]);
  });

  test("requested or downloading: no Add, IPTV still offered", () => {
    expect(kinds({ status: "requested" })).toEqual(["info"]);
    expect(kinds({ dlState: "downloading", onIptv: true })).toEqual(["iptv", "info"]);
  });

  test("failed: Retry when possible", () => {
    expect(kinds({ dlState: "failed", canRetry: true })).toEqual(["retry", "info"]);
    expect(kinds({ dlState: "not_found", canRetry: false })).toEqual(["info"]);
  });

  test("declined can be requested again", () => {
    expect(kinds({ status: "requested", dlState: "declined" })).toEqual(["add", "info"]);
  });

  test("series partly in the library: Play, Add more", () => {
    expect(labels({ status: "partially", inLibrary: true })).toEqual(["Play", "Add more", "More info"]);
  });
});
