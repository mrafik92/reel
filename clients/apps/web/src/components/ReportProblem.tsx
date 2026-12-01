import { createSignal, Show, type JSX } from "solid-js";
import { Icon, Sheet } from "@reel/ui";
import { api, ApiError, invalidate, invalidateLibrary, type DiscoverCard, type ReportDto, type ReportReason } from "../api";
import { isAdmin } from "../lib/auth";
import { toast } from "../lib/toast";
import { consequence, REPORT_REASONS, reasonTitle, reportLine } from "../lib/reports";

export { REPORT_REASONS, reasonTitle };

export function reportToast(r: ReportDto, duplicate: boolean): void {
  if (duplicate) toast("Already reported. An admin will take a look.");
  else if (r.status === "replacing") toast("Replacing: searching for a new file", "success");
  else if (r.status === "failed") toast(r.outcome ?? "Replacing the file failed", "error", 8000);
  else toast("Thanks. An admin will take a look.", "success");
}

/**
 * "Report a problem" (#144): pick a reason, add details, send. Admins who pick "wrong title,
 * poster or details" go straight to Fix match instead (nothing is deleted).
 * `variant="pop"` for the player, where the picture stays visible.
 */
export function ReportProblem(props: {
  item: { id: number; kind: string; title: string };
  /** What Fix match searches for first (the show's title for an episode). */
  matchQuery?: string;
  /** Open on Fix match directly (admin Reports list). */
  start?: "reason" | "match";
  variant?: "side" | "pop";
  onClose: () => void;
  onDone?: () => void;
}): JSX.Element {
  const [step, setStep] = createSignal<"reason" | "details" | "match" | null>(props.start ?? "reason");
  const [reason, setReason] = createSignal<ReportReason>("broken");
  const [message, setMessage] = createSignal("");
  const [language, setLanguage] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  // A sheet calls onClose and then, one timer later, onSelect. Wait past that before closing the
  // whole flow, so picking a reason moves on to the next step instead.
  let moved = false;
  const closed = () => {
    setStep(null);
    setTimeout(() =>
      setTimeout(() => {
        if (!moved) props.onClose();
        moved = false;
      }, 0),
    0);
  };
  const next = (s: "details" | "match") => {
    moved = true;
    setStep(s);
  };

  const pick = (r: ReportReason) => {
    setReason(r);
    setError("");
    next(r === "wrong_match" && isAdmin() ? "match" : "details");
  };

  const send = async (e: Event) => {
    e.preventDefault();
    if (reason() === "other" && !message().trim()) {
      setError("Say what's wrong.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await api.reportProblem(props.item.id, {
        reason: reason(),
        message: message().trim() || null,
        language: reason() === "subtitles" ? language().trim() || null : null,
      });
      invalidate("itemReports");
      reportToast(res.report, res.duplicate);
      setStep(null);
      props.onDone?.();
      props.onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't send the report.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Show when={step() === "reason"}>
        <Sheet
          variant={props.variant}
          title="Report a problem"
          description={props.item.title}
          selected={"" as ReportReason}
          options={REPORT_REASONS.map((r) => ({ value: r.value, title: r.title, detail: r.detail, icon: r.icon }))}
          onSelect={pick}
          onClose={closed}
        />
      </Show>
      <Show when={step() === "details"}>
        <Sheet
          variant={props.variant}
          title={reasonTitle(reason())}
          description={consequence(reason(), isAdmin())}
          selected={0}
          options={[]}
          onSelect={() => undefined}
          onClose={closed}
        >
          <form class="report__form" onSubmit={(e) => void send(e)}>
            <Show when={reason() === "subtitles"}>
              <label class="field">
                <span class="field__label">Language</span>
                <input class="field__input" value={language()} onInput={(e) => setLanguage(e.currentTarget.value)} placeholder="e.g. English" maxLength={40} />
              </label>
            </Show>
            <label class="field">
              <span class="field__label">{reason() === "other" ? "What's wrong?" : "Details (optional)"}</span>
              <input
                class="field__input"
                value={message()}
                onInput={(e) => setMessage(e.currentTarget.value)}
                maxLength={1000}
                placeholder={reason() === "wrong_file" ? "e.g. it's a different film" : reason() === "broken" ? "e.g. stops at 20 minutes" : ""}
              />
            </label>
            <Show when={error()}>
              <p class="report__error" role="alert"><Icon name="alert" /> {error()}</p>
            </Show>
            <button type="submit" class="btn btn--primary" disabled={busy()}>
              <Icon name="flag" /> <span>{busy() ? "Sending…" : isAdmin() && (reason() === "wrong_file" || reason() === "broken") ? "Replace the file" : "Send report"}</span>
            </button>
          </form>
        </Sheet>
      </Show>
      <Show when={step() === "match"}>
        <FixMatch item={props.item} query={props.matchQuery ?? props.item.title} variant={props.variant} onClose={closed} onDone={props.onDone} />
      </Show>
    </>
  );
}

/** Admin: search TMDB and point the title at the right entry. */
function FixMatch(props: {
  item: { id: number; kind: string; title: string };
  query: string;
  variant?: "side" | "pop";
  onClose: () => void;
  onDone?: () => void;
}): JSX.Element {
  const media = props.item.kind === "movie" ? "movie" : "tv";
  const [q, setQ] = createSignal(props.query);
  const [results, setResults] = createSignal<DiscoverCard[]>([]);
  const [state, setState] = createSignal<"idle" | "searching" | "empty" | "error">("idle");
  const search = async (e?: Event) => {
    e?.preventDefault();
    if (!q().trim()) return;
    setState("searching");
    try {
      const r = (await api.discoverSearch(q().trim(), media)).filter((c) => c.media_type === media);
      setResults(r.slice(0, 12));
      setState(r.length ? "idle" : "empty");
    } catch {
      setState("error");
    }
  };
  void search();
  const choose = async (tmdb: number) => {
    const card = results().find((c) => c.tmdb_id === tmdb);
    try {
      await api.fixMatch(props.item.id, tmdb);
      invalidateLibrary();
      invalidate("itemReports");
      toast(`Matched to ${card?.title ?? `TMDB ${tmdb}`}`, "success");
      props.onDone?.();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Fix match failed", "error");
    }
  };
  return (
    <Sheet
      variant={props.variant}
      title="Fix match"
      description={
        <form class="report__search" onSubmit={(e) => void search(e)}>
          <span>Pick the right {media === "movie" ? "movie" : "show"}. Nothing is deleted.</span>
          <input class="field__input" aria-label="Search TMDB" value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
          <button type="submit" class="btn btn--sm"><Icon name="search" /> <span>Search</span></button>
        </form>
      }
      selected={0}
      options={results().map((c) => ({
        value: c.tmdb_id,
        title: c.year ? `${c.title} (${c.year})` : c.title,
        detail: `TMDB ${c.tmdb_id}${c.overview ? ` · ${c.overview.slice(0, 90)}${c.overview.length > 90 ? "…" : ""}` : ""}`,
      }))}
      onSelect={(v) => void choose(v)}
      onClose={props.onClose}
    >
      <Show when={state() !== "idle"}>
        <p class="report__note">{state() === "searching" ? "Searching…" : state() === "empty" ? "Nothing found. Try another title." : "Search failed."}</p>
      </Show>
    </Sheet>
  );
}

export function ReportsNote(props: { reports: ReportDto[] }): JSX.Element {
  return (
    <Show when={reportLine(props.reports, isAdmin())}>
      {(line) => (
        <p class="report__status">
          <Icon name="flag" /> {line()}
        </p>
      )}
    </Show>
  );
}

