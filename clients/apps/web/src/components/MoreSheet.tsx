import { For, Show, onCleanup, onMount, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { Icon, focusElement, focusFirst, keepFocusOnOverlayMove, onBack, overlayMount } from "@reel/ui";
import { href } from "../lib/mode";
import type { MoreTile, MoreTileId } from "../lib/phoneNav";

export interface MoreSheetProps {
  username?: string;
  /** "Admin" or "Member", under the name. */
  role: string;
  settingsPath: string;
  /** Settings or the admin pages are open: the Settings pill is outlined. */
  settingsCurrent: boolean;
  tiles: MoreTile[];
  current?: MoreTileId;
  /** The design lab link (mock mode and dev builds). */
  lab: boolean;
  labCurrent: boolean;
  onJoin: () => void;
  onSignOut: () => void;
  onClose: () => void;
}

/**
 * The phone bar's More (#514): a bottom sheet over the bar with the account on top, the places that don't
 * fit in the bar as tiles with their live state, and Sign out kept quiet at the bottom. Like `Sheet` it is a
 * `data-nav-trap`: arrow keys stay inside, Back, Escape or a tap on the scrim closes it, and focus returns
 * to the More tab.
 */
export function MoreSheet(props: MoreSheetProps): JSX.Element {
  let panel!: HTMLDivElement;
  let returnTo: HTMLElement | null = null;
  const initial = () => (props.username ?? "?").charAt(0).toUpperCase();

  keepFocusOnOverlayMove(() => panel, (p) => focusFirst(p));
  onMount(() => {
    returnTo = document.activeElement as HTMLElement | null;
    const cur = panel.querySelector<HTMLElement>('[aria-current="page"]');
    if (cur) focusElement(cur, { smooth: false });
    else focusFirst(panel);
    const off = onBack(() => {
      props.onClose();
      return true;
    });
    onCleanup(() => {
      off();
      if (returnTo && returnTo.isConnected) focusElement(returnTo, { smooth: false });
    });
  });

  return (
    <Portal mount={overlayMount()}>
      <div
        class="moresheet"
        data-nav-trap
        data-nav-fixed
        onKeyDown={(e) => {
          if (e.key === "Escape" || e.key === "Esc") {
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          }
        }}
      >
        <div class="moresheet__scrim" onClick={() => props.onClose()} />
        <div class="moresheet__panel" ref={panel} role="dialog" aria-modal="true" aria-label="More">
          <div class="moresheet__grab" aria-hidden="true" />
          <header class="moresheet__acct">
            <span class="moresheet__avatar" aria-hidden="true">{initial()}</span>
            <span class="moresheet__who">
              <strong>{props.username ?? "…"}</strong>
              <span>{props.role}</span>
            </span>
            <a
              class="moresheet__settings"
              href={href(props.settingsPath)}
              aria-current={props.settingsCurrent ? "page" : undefined}
              onClick={() => props.onClose()}
            >
              <Icon name="gear" />
              <span>Settings</span>
            </a>
          </header>
          <div class="moresheet__grid">
            <For each={props.tiles}>
              {(t) => {
                const body = (
                  <>
                    <Icon name={t.icon} class="moresheet__icon" />
                    <Show when={t.badge}>
                      <span class="moresheet__badge" classList={{ "moresheet__badge--bad": t.badge === "!" }} aria-hidden="true">
                        {t.badge}
                      </span>
                    </Show>
                    <span class="moresheet__label">{t.title}</span>
                    <span class="moresheet__detail">{t.detail}</span>
                    <Show when={t.progress !== undefined}>
                      <span class="moresheet__bar" aria-hidden="true">
                        <i style={{ width: `${Math.round((t.progress ?? 0) * 100)}%` }} />
                      </span>
                    </Show>
                  </>
                );
                return t.path ? (
                  <a
                    class="moresheet__tile"
                    href={href(t.path)}
                    aria-current={props.current === t.id ? "page" : undefined}
                    onClick={() => props.onClose()}
                  >
                    {body}
                  </a>
                ) : (
                  <button
                    type="button"
                    class="moresheet__tile"
                    onClick={() => {
                      props.onClose();
                      props.onJoin();
                    }}
                  >
                    {body}
                  </button>
                );
              }}
            </For>
          </div>
          <footer class="moresheet__foot">
            <Show when={props.lab}>
              <a
                class="moresheet__quiet"
                href={href("/dev/rings")}
                aria-current={props.labCurrent ? "page" : undefined}
                onClick={() => props.onClose()}
              >
                <Icon name="layers" />
                <span>Design lab</span>
              </a>
            </Show>
            <button
              type="button"
              class="moresheet__quiet moresheet__signout"
              onClick={() => {
                props.onClose();
                props.onSignOut();
              }}
            >
              <Icon name="logout" />
              <span>Sign out</span>
            </button>
          </footer>
        </div>
      </div>
    </Portal>
  );
}
