import { createResource, createSignal, For, Show, type JSX } from "solid-js";
import { Sheet } from "@reel/ui";
import { episodeDetail, episodeTitle, type EpisodeEntry, type EpisodeGuide } from "../../lib/episodeGuide";

export type { EpisodeEntry, EpisodeGuide };

/**
 * The player's episode list (#528): the Quality picker's pop panel, with the playing episode
 * focused and ticked. Several seasons get a row of season buttons in the header (Up from the
 * first episode); switching keeps the panel open and lists that season. Picking another episode
 * closes the panel and hands it to `onPick`.
 */
export function EpisodesSheet(props: { guide: EpisodeGuide; onPick: (e: EpisodeEntry) => void; onClose: () => void }): JSX.Element {
  // Read once: the Sheet hands over a pick after it has closed (and this has unmounted), when the
  // parent's accessor behind `props.guide` is already stale.
  const guide = props.guide;
  const pick = props.onPick;
  const [season, setSeason] = createSignal(guide.season);
  const [list] = createResource(season, (key) => guide.seasons.find((s) => s.key === key)?.episodes() ?? Promise.resolve([]));
  // The previous season's rows stay up while the next one loads, so the panel never empties.
  const rows = () => list.latest ?? [];
  const many = guide.seasons.length > 1;

  return (
    // Opens once the playing season is in, so focus lands on the playing episode.
    <Show when={list.latest}>
      <Sheet
        variant="pop"
        class="epsheet"
        title={many ? guide.series ?? "Episodes" : [guide.series, guide.seasons[0]?.label].filter(Boolean).join(" · ") || "Episodes"}
        description={
          many ? (
            // A nav group: Up from the episodes lands on the listed season, not the nearest pill.
            <span class="epsheet__seasons" role="group" aria-label="Seasons" data-nav-group>
              <For each={guide.seasons}>
                {(s) => (
                  <button
                    type="button"
                    class="epsheet__season"
                    aria-pressed={s.key === season() ? "true" : "false"}
                    data-nav-default={s.key === season() ? "" : undefined}
                    onClick={() => setSeason(s.key)}
                  >
                    {s.label}
                  </button>
                )}
              </For>
            </span>
          ) : undefined
        }
        selected={guide.episode}
        options={rows().map((e) => ({ value: e.key, title: episodeTitle(e), detail: episodeDetail(e) }))}
        onSelect={(key) => {
          if (key === guide.episode) return;
          const e = rows().find((r) => r.key === key);
          if (e) pick(e);
        }}
        onClose={props.onClose}
      />
    </Show>
  );
}
