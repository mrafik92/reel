import { createMemo, createSignal, Show, type JSX } from "solid-js";
import { Icon, Sheet, formatRuntime } from "@reel/ui";
import type { VodId, VodVersion } from "../../api/vod";
import { versionLabels } from "../../lib/vodVersions";

/**
 * The versions of a title the provider lists several times (#137): cut, quality, language. Same
 * control as the season picker (a dropdown button opening a sheet). Hidden when there's one version.
 */
export function VersionPicker(props: {
  versions?: VodVersion[];
  selected: VodId;
  /** The version this user last played, tagged in the list. */
  preferred?: VodId | null;
  onSelect: (id: VodId) => void;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const versions = () => props.versions ?? [];
  const labels = createMemo(() => versionLabels(versions()));
  const same = (a: VodId | null | undefined, b: VodId) => a != null && String(a) === String(b);
  const current = () => versions().find((v) => same(props.selected, v.id)) ?? versions()[0];
  const label = () => (current() ? labels().get(current()!.id) ?? "" : "");
  const detail = (v: VodVersion) =>
    [v.container?.toUpperCase(), v.runtime_s ? formatRuntime(v.runtime_s) : null, v.category].filter(Boolean).join(" · ");
  return (
    <Show when={versions().length > 1}>
      <button
        type="button"
        class="btn btn--dropdown vversion"
        aria-haspopup="dialog"
        aria-expanded={open() ? "true" : "false"}
        aria-label={`Version: ${label()}. ${versions().length} versions`}
        onClick={() => setOpen(true)}
      >
        <Icon name="layers" />
        <span dir="auto">{label()}</span>
        <Icon name="down" />
      </button>
      <Show when={open()}>
        <Sheet
          title="Versions"
          description={`Your provider lists this title ${versions().length} times.`}
          selected={current()?.id ?? props.selected}
          options={versions().map((v) => ({
            value: v.id,
            title: labels().get(v.id) ?? v.name,
            detail: detail(v) || v.name,
            tag: same(props.preferred, v.id) ? "Last played" : undefined,
          }))}
          onSelect={(id) => props.onSelect(id)}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
}
