import { createResource, createSignal, For, Show, type JSX } from "solid-js";
import { api, ApiError, invalidate, type ReportDto, type ReportStatus } from "../../api";
import { href } from "../../lib/mode";
import { toast } from "../../lib/toast";
import { ConfirmButton, Panel, timeAgo } from "../../components/AdminKit";
import { ErrorState } from "../../components/States";
import { reasonTitle, ReportProblem } from "../../components/ReportProblem";

const STATUS_LABEL: Record<ReportStatus, string> = {
  open: "Open",
  replacing: "Replacing",
  resolved: "Resolved",
  dismissed: "Dismissed",
  failed: "Failed",
};

/** Admin list of "Report a problem" reports (#144): approve a replacement, fix a match, close. */
export default function Reports(): JSX.Element {
  const [filter, setFilter] = createSignal<"active" | "all">("active");
  const [list, { refetch, mutate }] = createResource(() => api.reports());
  const [matching, setMatching] = createSignal<ReportDto | null>(null);
  const shown = () => (list() ?? []).filter((r) => filter() === "all" || r.status === "open" || r.status === "replacing" || r.status === "failed");

  const update = (r: ReportDto) => mutate((l) => (l ?? []).map((x) => (x.id === r.id ? r : x)));
  const run = async (what: string, f: () => Promise<ReportDto>) => {
    try {
      const r = await f();
      update(r);
      invalidate("itemReports");
      toast(what, "success");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "That didn't work", "error", 8000);
      void refetch();
    }
  };

  return (
    <Panel
      title="Reports"
      icon="flag"
      aside={
        <span class="segmented" role="group" aria-label="Show">
          <button type="button" class="segmented__btn" aria-pressed={filter() === "active"} onClick={() => setFilter("active")}>Needs attention</button>
          <button type="button" class="segmented__btn" aria-pressed={filter() === "all"} onClick={() => setFilter("all")}>All</button>
        </span>
      }
    >
      <p class="panel__lede">
        Problems people reported on movies and episodes. <strong>Replace</strong> blocklists the release in Radarr or Sonarr, deletes the
        file and searches for another one; the download shows in Requests. Every step is in the audit log.
      </p>
      <Show when={!list.error} fallback={<ErrorState error={list.error} onRetry={refetch} />}>
        <ul class="list">
          <For each={shown()} fallback={<li class="panel__empty">{filter() === "active" ? "Nothing needs attention." : "No reports yet."}</li>}>
            {(r) => (
              <li class={`list__row list__row--stack report report--${r.status}`}>
                <div class="list__line">
                  <div class="list__main">
                    <strong>
                      <Show when={r.item_id} fallback={r.item_title}>
                        <a class="tinfo__link" href={href(`/item/${r.item_id}`)}>{r.item_title}</a>
                      </Show>
                    </strong>
                    <span class="list__sub">
                      {reasonTitle(r.reason)}
                      {r.language ? ` (${r.language})` : ""} · {r.username ?? `user ${r.user_id}`} · {timeAgo(r.created_at)}
                    </span>
                  </div>
                  <div class="list__actions">
                    <span class={`pill pill--status pill--report-${r.status}`}>{STATUS_LABEL[r.status]}</span>
                  </div>
                </div>
                <Show when={r.message}><p class="report__message">“{r.message}”</p></Show>
                <Show when={r.outcome}><p class="report__outcome">{r.outcome}</p></Show>
                <div class="list__actions report__actions">
                  <Show when={r.item_id && (r.reason === "wrong_file" || r.reason === "broken") && (r.status === "open" || r.status === "failed")}>
                    <ConfirmButton
                      label={r.status === "failed" ? "Try again" : "Replace"}
                      icon="retry"
                      confirm="Blocklist the release, delete the file and search again?"
                      onConfirm={() => run("Replacing: searching for a new file", () => api.replaceReport(r.id))}
                    />
                  </Show>
                  <Show when={r.item_id && r.reason === "wrong_match" && r.status === "open"}>
                    <button type="button" class="btn btn--sm" onClick={() => setMatching(r)}>Fix match</button>
                  </Show>
                  <Show when={r.request_id}>
                    <a class="btn btn--sm" href={href("/requests")}>See download</a>
                  </Show>
                  <Show when={r.status === "open" || r.status === "failed" || r.status === "replacing"}>
                    <button type="button" class="btn btn--sm" onClick={() => void run("Marked resolved", () => api.closeReport(r.id, "resolved"))}>Resolved</button>
                    <button type="button" class="btn btn--sm" onClick={() => void run("Dismissed", () => api.closeReport(r.id, "dismissed"))}>Dismiss</button>
                  </Show>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={matching()}>
        {(r) => (
          <ReportProblem
            item={{ id: r().item_id!, kind: r().item_kind, title: r().item_title }}
            matchQuery={r().item_title.split(" · ")[0]!.replace(/\s*\(\d{4}\)$/, "")}
            start="match"
            onClose={() => setMatching(null)}
            onDone={() => {
              setMatching(null);
              void refetch();
            }}
          />
        )}
      </Show>
    </Panel>
  );
}
