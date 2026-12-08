/**
 * What the Discover card's OK menu offers (#496), most likely first, so OK OK does it.
 * Pure: the card component turns these into buttons.
 */
export type ChoiceKind = "play" | "iptv" | "retry" | "add" | "info";

export interface Choice {
  kind: ChoiceKind;
  label: string;
}

export interface ChoiceInput {
  status: "available" | "partially" | "requested" | "none";
  /** Live request/download state from the progress store, if any. */
  dlState?: string;
  /** The title is in the library (a movie or show id to open). */
  inLibrary: boolean;
  /** The IPTV provider has it (and the library doesn't). */
  onIptv: boolean;
  /** A failed request that can be searched again. */
  canRetry: boolean;
  /** Admins and auto-approved users add; everyone else requests. */
  autoAdd: boolean;
  /** A request is being sent right now. */
  busy: boolean;
}

const FAILED: Record<string, 1> = { failed: 1, not_found: 1 };

export function discoverChoices(c: ChoiceInput): Choice[] {
  const available = c.dlState === "available" || (!c.dlState && c.status === "available");
  const failed = !!c.dlState && c.dlState in FAILED;
  // A request is under way: nothing to add, the status says what it's doing.
  const active = !!c.dlState && !available && !failed && c.dlState !== "declined";
  const out: Choice[] = [];
  if (available || (c.status === "partially" && c.inLibrary)) out.push({ kind: "play", label: "Play" });
  if (c.onIptv && !available) out.push({ kind: "iptv", label: "Play now" });
  if (failed && c.canRetry) out.push({ kind: "retry", label: "Retry" });
  else if (!available && !active && !failed && (c.status !== "requested" || c.dlState === "declined")) {
    const label = c.busy ? "Adding…" : c.status === "partially" ? "Add more" : c.autoAdd ? "Add" : "Request";
    out.push({ kind: "add", label });
  }
  out.push({ kind: "info", label: "More info" });
  return out;
}
