import { For, type JSX } from "solid-js";
import { Icon } from "@reel/ui";
import { href } from "../lib/mode";
import { usePageFocus } from "../lib/focus";
import "../styles/account.css";

const SECTIONS: { title: string; body: string[] }[] = [
  {
    title: "Who runs Reel",
    body: [
      "Reel is a private media server that one person runs at home for family and friends. It isn't a company or a public service, and only people the owner lets in can sign in.",
    ],
  },
  {
    title: "What Reel keeps",
    body: [
      "Your account: a username, what you may watch, and your limits.",
      "Your sign-in: when you use Google or an email code, the email address and the provider's account ID, only to recognize you. Reel never sees your Google or email password.",
      "Your devices: signed-in devices with their name, app and network address, so you can sign them out, plus a log of sign-ins and admin changes for security.",
      "What you watch: progress, watched titles, your list, requests and settings, so Reel can pick up where you stopped.",
    ],
  },
  {
    title: "Where it lives",
    body: [
      "Everything stays on the owner's server at home. Reel has no ads, analytics or trackers, and doesn't sell or share your data.",
      "Google or WorkOS only take part when you sign in with them, under their own privacy policies. Film and series details are looked up by the server, without anything about you.",
    ],
  },
  {
    title: "Removing your data",
    body: ["Ask the owner to delete your account. That removes your sign-ins, devices, history and settings from the server."],
  },
];

/** Public privacy notice (#502): linked from Google's sign-in screen, readable without signing in. */
export default function Privacy(): JSX.Element {
  usePageFocus(() => true);
  return (
    <div class="page privacy">
      <header class="page-head">
        <h1 class="page-title">Privacy</h1>
      </header>
      <For each={SECTIONS}>
        {(s) => (
          <section class="privacy__section">
            <h2 class="privacy__title">{s.title}</h2>
            <For each={s.body}>{(p) => <p class="state__body">{p}</p>}</For>
          </section>
        )}
      </For>
      <a class="btn" href={href("/")} data-autofocus>
        <Icon name="home" /> <span>Back to Reel</span>
      </a>
    </div>
  );
}
