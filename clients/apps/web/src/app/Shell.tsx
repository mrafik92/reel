import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX, type ParentProps } from "solid-js";
import { useBeforeLeave, useLocation, useNavigate } from "@solidjs/router";
import { Icon, Sheet, focusElement, initTvNavigation, isFileOrigin, onBack, type IconName, type SheetOption } from "@reel/ui";
import { HASH_ROUTING, MOCK, NEXT, TV, href } from "../lib/mode";
import { isStreamTab } from "../lib/typeTabs";
import { afterLogin, authStatus, bootError, bootstrap, currentUser, finishedSigningIn, isAdmin, isSigningIn, logout, onAuthChange } from "../lib/auth";
import { safeNext } from "../pages/Auth";
import { connectEvents, disconnectEvents, downloadQueue, downloads, queueSummary } from "../lib/downloads";
import { Toaster } from "../components/Toaster";
import { ColorKeyLegend } from "../components/ColorKeyLegend";
import { TopBar } from "../components/TopBar";
import { MY_REEL_PATH, TABS, myReelActivity, myReelBadge } from "../lib/topNav";
import { PreviewLayer } from "../components/PreviewCard";
import { api, invalidate } from "../api";
import { hadNetworkFailure, onConnectionRestored } from "../api/http";
import { onResume } from "../lib/connection";
import { ErrorState } from "../components/States";
import { TitlePop } from "../components/TitlePop";
import { InviteCards } from "../components/watch/InviteCard";
import { JoinCodeDialog } from "../components/watch/JoinCodeDialog";
import { PHONE_QUERY, POP_DEPTH, parseTitleParam, popDecision, popOf, titleParam, titlePath } from "../lib/titlePop";
import { notePlace } from "../lib/navTrail";
import "../styles/browse.css";

interface NavItem {
  path: string;
  label: string;
  icon: IconName;
  match: (p: string) => boolean;
  admin?: boolean;
  /** Reserved slot: not shown until its section ships. */
  hidden?: boolean;
  /** Phone bottom bar (≤760px): lives behind the More tab instead of in the bar (#180). */
  more?: boolean;
}

const NAV: NavItem[] = [
  // The phone bottom bar's order; the top bar lists its tabs from lib/topNav.ts instead.
  { path: "/search", label: "Search", icon: "search", match: (p) => p.indexOf("/search") === 0 },
  { path: "/", label: "Home", icon: "home", match: (p) => p === "/" },
  { path: "/movies", label: "Movies", icon: "film", match: (p) => p.indexOf("/movies") === 0 },
  { path: "/shows", label: "Shows", icon: "tv", match: (p) => p.indexOf("/shows") === 0 },
  { path: "/discover", label: "Discover", icon: "compass", match: (p) => p.indexOf("/discover") === 0, more: true },
  { path: "/live", label: "Live TV", icon: "live", match: (p) => p.indexOf("/live") === 0 },
  // My Reel (#358): My List, Continue watching, Requests and Downloads on one page.
  { path: "/my", label: "My Reel", icon: "user", match: (p) => p === "/my" || p.indexOf("/my/") === 0, more: true },
  { path: "/requests", label: "Requests", icon: "inbox", match: (p) => p.indexOf("/requests") === 0, more: true },
  { path: "/downloads", label: "Downloads", icon: "download", match: (p) => p.indexOf("/downloads") === 0, more: true },
];

/** Pages behind the phone bar's More tab that aren't NAV items (Settings, the design lab). */
const MORE_EXTRA = /^\/(settings|admin|dev)(\/|$)/;
const LOGOUT = "logout";
/** More sheet: opens Join with code (#432). Phones have no account menu outside Home. */
const JOIN_CODE = "join-code";

/** Routes reachable without a session. */
const PUBLIC = /^\/(login|setup|invite\/|connect|privacy)/;

/** Phones keep the title page; TV never counts as a phone, whatever its width. */
function isPhone(): boolean {
  return !TV && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
}

/** Another dialog in front (the random picker, a sheet): its links keep opening the title page. */
function modalOpen(): boolean {
  const traps = document.querySelectorAll("[data-nav-trap]");
  const top = traps.length ? traps[traps.length - 1]! : null;
  return !!top && !top.hasAttribute("data-title-pop");
}

/** The address the browser shows now, as a router path. */
function browserPath(): string {
  return HASH_ROUTING ? window.location.hash.slice(1) : window.location.pathname + window.location.search + window.location.hash;
}

/** The pages in NAV and the top bar's tabs, except Live TV, which keeps its own Back. */
function isTopLevel(path: string): boolean {
  return path.indexOf("/live") !== 0 && (NAV.some((n) => n.match(path)) || TABS.some((t) => t.match(path)));
}

export function Shell(props: ParentProps): JSX.Element {
  const loc = useLocation();
  const navigate = useNavigate();
  const immersive = () => loc.pathname.indexOf("/play/") === 0;
  const isPublic = () => PUBLIC.test(loc.pathname);
  // Phone bottom bar: the destinations that don't fit sit in a sheet behind "More" (#180).
  const [moreOpen, setMoreOpen] = createSignal(false);
  const [joiningByCode, setJoiningByCode] = createSignal(false);

  initTvNavigation({ tv: TV });

  // #81: a page whose reads failed while the network was away (a blip, a frozen background tab, a
  // reset HTTP/3 connection) is loaded again as soon as the server answers — no refresh needed. The
  // player and Live TV recover their streams themselves and are never re-mounted.
  const [pageEpoch, setPageEpoch] = createSignal(1);
  const reloadPage = () => {
    if (immersive() || loc.pathname.indexOf("/live") === 0 || authStatus() !== "authed") return;
    invalidate();
    setPageEpoch((n) => n + 1);
  };
  onMount(() => {
    const offRestored = onConnectionRestored(reloadPage);
    // Back in the tab / online again: probe once, which fires `restored` if the server answers.
    const offResume = onResume(() => {
      if (hadNetworkFailure() && authStatus() === "authed") api.me().catch(() => undefined);
    });
    onCleanup(() => {
      offRestored();
      offResume();
    });
  });

  onMount(() => {
    void bootstrap();
    const offAuth = onAuthChange((u) => (u ? connectEvents() : disconnectEvents()));
    // Default Back: up one level. On Home, and on sign-in/setup while signed out (where "up" only
    // redirects back to the same page), let the platform handle it: TVs and Reel Web for Android
    // leave the app (#227).
    const off = onBack(() => {
      // TV: with no rail to reach sideways, Back on a scrolled top-level page returns to the top bar.
      if (TV && window.pageYOffset > 0 && isTopLevel(loc.pathname)) {
        window.scrollTo(0, 0);
        const link = document.querySelector<HTMLElement>('.topbar__tab[aria-current="page"]') ?? document.querySelector<HTMLElement>(".topbar__tab");
        if (link) focusElement(link, { smooth: false });
        return true;
      }
      if (loc.pathname === "/" || (isPublic() && authStatus() !== "authed")) return false;
      if (window.history.length > 1) window.history.back();
      else navigate("/");
      return true;
    });
    onCleanup(() => {
      off();
      offAuth();
      disconnectEvents();
    });
  });

  // Title details open over browse pages (#173, A118): an in-app navigation from one to a title route
  // becomes the same page with `?title=`, so the router keeps the page mounted and the pop-over is drawn
  // over it. Callers keep linking to the title routes. Back/Forward (the address already changed) and
  // phones keep the page change.
  useBeforeLeave((e) => {
    if (typeof e.to !== "string" || e.defaultPrevented || e.to === browserPath()) return;
    const st = (window.history.state ?? {}) as Record<string, unknown>;
    const d = popDecision(e.to, e.from, {
      fromDepth: Number(st[POP_DEPTH]) || 0,
      replace: !!e.options?.replace,
      phone: isPhone(),
      modal: modalOpen(),
    });
    if (!d) return;
    e.preventDefault();
    const state = { ...((e.options?.state as Record<string, unknown> | undefined) ?? {}), [POP_DEPTH]: d.depth };
    navigate(d.url, { replace: !!e.options?.replace, scroll: false, state });
  });
  // The page before this one, for the player's way to the title page (#456).
  createEffect(() => notePlace({ pathname: loc.pathname, search: loc.search }));
  // The open title, by its `?title=` value. A phone opening such an address gets the title page.
  const popKey = createMemo(() => {
    const ref = popOf(loc);
    return ref ? titleParam(ref) : null;
  });
  createEffect(() => {
    const k = popKey();
    const ref = k ? parseTitleParam(k) : null;
    if (ref && isPhone()) navigate(titlePath(ref), { replace: true });
  });

  // Auth guard: send anonymous visitors to setup/login, signed-in ones away from them.
  createEffect(() => {
    const s = authStatus();
    const path = loc.pathname;
    if (!/^\/(login|setup)/.test(path)) finishedSigningIn();
    if (s === "needs_server" && path !== "/connect") navigate("/connect", { replace: true });
    else if (s === "needs_setup" && path !== "/setup" && path.indexOf("/invite/") !== 0) navigate("/setup", { replace: true });
    else if (s === "anon" && !isPublic()) navigate(`/login${path !== "/" ? `?next=${encodeURIComponent(path + loc.search)}` : ""}`, { replace: true });
    // /login/oidc stays: a signed-in user lands there when linking a provider (#149)
    else if (s === "authed" && /^\/(login|setup)/.test(path) && path !== "/login/oidc" && !isSigningIn()) {
      // keep ?next=: a phone that scanned a QR code still has a device to approve (#287)
      const next = path === "/login" ? safeNext(new URLSearchParams(loc.search).get("next") ?? undefined) : "/";
      const me = currentUser();
      navigate(me ? afterLogin(me, next) : next, { replace: true });
    }
  });

  // Global search shortcuts: "/" (when not typing) and Ctrl/Cmd+K (always).
  const openSearch = () => {
    if (loc.pathname.indexOf("/search") === 0) {
      const input = document.querySelector<HTMLInputElement>(".search__input");
      if (input) {
        input.focus();
        input.select();
        window.scrollTo(0, 0);
      }
    } else navigate("/search");
  };
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (authStatus() !== "authed" || immersive() || isPublic() || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      const cmdK = (e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "k" || e.key === "K");
      const slash = e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (!cmdK && !slash) return;
      // Leave the shortcut alone while a modal (sheet, picker) owns the screen.
      if (!cmdK && document.querySelector("[data-nav-trap]")) return;
      e.preventDefault();
      openSearch();
    };
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });

  // Requests badge: active downloads of this user.
  const activeCount = () => {
    let n = 0;
    const all = downloads.byTmdb;
    for (const k in all) {
      const st = all[k]!.state;
      if (st !== "available" && st !== "declined") n++;
    }
    return n;
  };

  const settingsPath = () => (isAdmin() ? "/admin" : "/settings/playback");
  const inMore = () => MORE_EXTRA.test(loc.pathname) || NAV.some((n) => n.more && !n.hidden && n.match(loc.pathname));
  const moreOptions = (): SheetOption<string>[] => {
    const q = queueSummary();
    const reqs = activeCount();
    const opts: SheetOption<string>[] = NAV.filter((n) => n.more && !n.hidden).map((n) => ({
      value: n.path,
      title: n.label,
      icon: n.icon,
      detail:
        n.path === "/downloads" && q.active
          ? `${Math.floor(q.active.progress * 100)}% · ${q.count} active`
          : n.path === "/downloads" && q.failed
            ? `${q.failed} failed`
            : n.path === "/requests" && reqs
              ? `${reqs} active`
              : n.path === MY_REEL_PATH && myReel().count
                ? `${myReel().count} active`
                : undefined,
    }));
    opts.push({ value: JOIN_CODE, title: "Join with code", icon: "users", detail: "Watch together" });
    opts.push({ value: settingsPath(), title: "Settings", icon: "gear" });
    if (MOCK || import.meta.env.DEV) opts.push({ value: "/dev/rings", title: "Design lab", icon: "layers" });
    opts.push({ value: LOGOUT, title: "Sign out", icon: "logout" });
    return opts;
  };
  const moreSelected = () => {
    const p = loc.pathname;
    const n = NAV.find((x) => x.more && x.match(p));
    if (n) return n.path;
    if (/^\/(settings|admin)(\/|$)/.test(p)) return settingsPath();
    if (p.indexOf("/dev") === 0) return "/dev/rings";
    return "";
  };
  // Same signal as the Downloads tab it stands in for: active downloads, or "!" when only failures.
  const moreBadge = () => queueSummary().count || (queueSummary().failed > 0 ? "!" : "");
  const signOut = () => void logout().then(() => navigate("/login"));
  // My Reel's badge: active requests and downloads, each title once (#353).
  const myReel = () => myReelActivity(Object.values(downloads.byTmdb), downloadQueue());
  const topTabs = () =>
    TABS.map((t) => ({
      path: t.path,
      label: t.label,
      current: t.match(loc.pathname),
      badge: t.path === MY_REEL_PATH ? myReelBadge(myReel()) || undefined : undefined,
      ring: t.path === MY_REEL_PATH ? queueSummary().active : undefined,
    }));

  return (
    <div class="app" classList={{ "is-immersive": immersive() || isPublic() }}>
      <Switch
        fallback={
          <main class="main" data-nav-group>
            {props.children}
          </main>
        }
      >
        <Match when={isPublic()}>
          <main class="main main--bare">{props.children}</main>
        </Match>
        <Match when={authStatus() === "checking"}>
          <div class="splash" aria-busy="true" aria-label="Loading">
            <span class="logo logo--splash">
              <span class="logo__mark" aria-hidden="true"><i /></span>
              <span class="logo__word">reel</span>
            </span>
          </div>
        </Match>
        <Match when={authStatus() === "offline"}>
          <main class="main main--bare">
            <div class="page page--center">
              <ErrorState error={bootError()} onRetry={() => void bootstrap()} />
              <Show when={isFileOrigin()}>
                <a class="btn" href={href("/connect")}>
                  <Icon name="server" /> <span>Change server</span>
                </a>
              </Show>
            </div>
          </main>
        </Match>
        <Match when={authStatus() !== "authed"}>
          <div class="splash" />
        </Match>
        <Match when={immersive()}>
          <main class="main" data-nav-group>
            {props.children}
          </main>
        </Match>
        <Match when={authStatus() === "authed"}>
          <TopBar
            tabs={topTabs()}
            overHero={isStreamTab(loc.pathname, NEXT)}
            searchCurrent={loc.pathname.indexOf("/search") === 0}
            username={currentUser()?.username}
            settingsPath={settingsPath()}
            onSignOut={signOut}
          />
          {/* The phone bottom bar. Width isn't a constant, so CSS picks it or the top bar; TV has only the top bar. */}
          <Show when={!TV}>
            <nav class="rail" aria-label="Main" data-nav-group data-nav-lateral data-nav-fixed>
              <ul class="rail__list">
                <For each={NAV.filter((n) => !n.hidden && !n.more)}>
                  {(n) => (
                    <li>
                      <a
                        class="rail__link"
                        href={href(n.path)}
                        aria-current={n.match(loc.pathname) ? "page" : undefined}
                        aria-keyshortcuts={n.path === "/search" ? "/ Control+K Meta+K" : undefined}
                      >
                        <Icon name={n.icon} class="rail__icon" />
                        <span class="rail__label">{n.label}</span>
                      </a>
                    </li>
                  )}
                </For>
                <li>
                  <button
                    type="button"
                    class="rail__link"
                    aria-haspopup="dialog"
                    aria-expanded={moreOpen() ? "true" : "false"}
                    aria-current={inMore() ? "true" : undefined}
                    onClick={() => setMoreOpen(true)}
                  >
                    <Icon name="more" class="rail__icon" />
                    <span class="rail__label">More</span>
                    <Show when={moreBadge()}>
                      <span class="rail__count" classList={{ "rail__count--bad": moreBadge() === "!" }} aria-hidden="true">
                        {moreBadge()}
                      </span>
                    </Show>
                  </button>
                </li>
              </ul>
            </nav>
          </Show>
          <Show when={moreOpen()}>
            <Sheet
              title="More"
              options={moreOptions()}
              selected={moreSelected()}
              onClose={() => setMoreOpen(false)}
              onSelect={(v) => {
                if (v === LOGOUT) signOut();
                else if (v === JOIN_CODE) setJoiningByCode(true);
                else navigate(v);
              }}
              footer={<>Signed in as {currentUser()?.username ?? "…"}</>}
            />
          </Show>
          <Show when={joiningByCode()}>
            <JoinCodeDialog onClose={() => setJoiningByCode(false)} />
          </Show>
          <PreviewLayer />
          <main class="main" data-nav-group>
            {/* Re-mounted when the connection comes back after a page's load failed (#81). */}
            <Show when={pageEpoch()} keyed>
              {(_n: number) => <>{props.children}</>}
            </Show>
          </main>
          {/* A title over the page (#173). Keyed: another title is another pop-over. */}
          <Show when={!isPhone() && popKey()} keyed>
            {(k) => <TitlePop title={parseTitleParam(k)!} />}
          </Show>
        </Match>
      </Switch>
      <Toaster />
      {/* Watch together invites (#388): a card over whatever screen is open. */}
      <Show when={authStatus() === "authed" && !isPublic()}>
        <InviteCards />
      </Show>
      <Show when={TV}>
        <ColorKeyLegend />
      </Show>
    </div>
  );
}
