import { createSignal, type JSX } from "solid-js";
import { Icon } from "@reel/ui";
import { toast } from "../lib/toast";

/**
 * Mark watched / Mark unwatched for one episode (#460): the round eye button that ends an episode
 * row, the episode's counterpart of the title's button. A sibling of the row's link (a button
 * can't sit inside a link), so on TV → reaches it from the row and ← goes back.
 */
export function EpisodeMark(props: {
  played: boolean;
  /** The episode, for screen readers: "Episode 3". */
  name: string;
  /** Save the new state; the caller updates `played` once it resolves (or right away). */
  onToggle: (next: boolean) => Promise<void>;
  /** Show "Mark watched" next to the eye (the title page's episode details, #481). */
  labelled?: boolean;
}): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  const label = () => (props.played ? "Mark unwatched" : "Mark watched");
  const click = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      await props.onToggle(!props.played);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn’t update", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      class={props.labelled ? "tact tact--labelled eprow__mark" : "tact eprow__mark"}
      title={label()}
      aria-label={`${label()}: ${props.name}`}
      aria-pressed={props.played}
      aria-disabled={busy() ? "true" : undefined}
      onClick={() => void click()}
    >
      <span class="iconbtn iconbtn--ring" aria-hidden="true">
        <Icon name={props.played ? "eyeoff" : "eye"} />
      </span>
      {props.labelled ? <span class="tact__label">{label()}</span> : null}
    </button>
  );
}
