import { createResource, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { api } from "../api";
import { oidcSupported, startOidc } from "../lib/oidc";

/** A hosted provider is signed in to with an email code; Google and Microsoft keep their names. */
const named = (p: { slug: string }) => /google|microsoft/.test(p.slug);
const buttonLabel = (p: { slug: string; name: string }) => (named(p) ? `Continue with ${p.name}` : "Continue with email");

/** "Continue with email" and friends; nothing at all when no provider is configured. */
export function OidcButtons(props: { purpose: "login" | "invite"; invite?: string; next?: string; primary?: boolean; onError: (m: string) => void }): JSX.Element {
  const [providers] = createResource(() => (oidcSupported() ? api.oidcProviders().catch(() => []) : []));
  const [busy, setBusy] = createSignal(false);
  // Reel Web for Android opens the provider in the browser and this page stays put (#511): coming
  // back to it (or to a page restored from the back/forward cache) must leave the buttons usable.
  const ready = () => {
    if (document.visibilityState === "visible") setBusy(false);
  };
  onMount(() => {
    document.addEventListener("visibilitychange", ready);
    window.addEventListener("pageshow", ready);
  });
  onCleanup(() => {
    document.removeEventListener("visibilitychange", ready);
    window.removeEventListener("pageshow", ready);
  });
  const go = async (p: { slug: string; name: string }) => {
    if (busy()) return;
    setBusy(true);
    try {
      await startOidc(p, props.purpose, { invite: props.invite, next: props.next });
    } catch (e) {
      props.onError(e instanceof Error ? e.message : `Couldn’t reach ${p.name}.`);
      setBusy(false);
    }
  };
  return (
    <Show when={providers()?.length}>
      <div class="auth__methods auth__methods--stack">
        <For each={providers()}>
          {(p) => (
            <button type="button" class="btn btn--block" classList={{ "btn--primary": props.primary, "btn--lg": props.primary }} aria-disabled={busy() ? "true" : undefined} onClick={() => void go(p)}>
              <span>{buttonLabel(p)}</span>
            </button>
          )}
        </For>
      </div>
      <Show when={props.primary && providers()?.some((p) => !named(p))}>
        <p class="auth__foot">We’ll email you a 6-digit code, then ask for your authenticator app.</p>
      </Show>
    </Show>
  );
}
