import "./lib/tvPolyfills";
import "./lib/startupTiming";
import { installDeployReload, installStaleBuildReload } from "./lib/staleBuild";
import { onResume } from "./lib/connection";
import { rememberPoster } from "./lib/posterMotion";
import { installShellPip } from "./lib/shellPip";
import { render } from "solid-js/web";
import { lazy } from "solid-js";
import { HashRouter, Route, Router } from "@solidjs/router";
import "./styles/fonts.css";
import "@reel/ui/src/styles/ui.css";
import "./styles/app.css";
import "./styles/features.css";
import "./styles/people.css";
import { HASH_ROUTING, NEXT, TV } from "./lib/mode";
import { Shell } from "./app/Shell";
import Home from "./pages/Home";
import Library from "./pages/Library";
import Item from "./pages/Item";
import { Connect, Invite, Login, Setup } from "./pages/Auth";

// Epic #349's Home: the default since #415. `?next=0` brings back `Home` (lib/mode.ts).
const NextHome = lazy(() => import("./pages/NextHome"));
const Category = lazy(() => import("./pages/Category"));
// The Shows and Movies tabs (#357): Home's structure per type; the library and IPTV browsers are at
// `/movies/all` and `/shows/all` (with `?next=0` they are at `/movies` and `/shows` as well).
const TypeTab = lazy(() => import("./pages/NextHome").then((m) => ({ default: m.TypeTab })));
const Player = lazy(() => import("./pages/Player"));
const WatchJoin = lazy(() => import("./pages/WatchJoin"));
const WatchRooms = lazy(() => import("./pages/WatchRooms"));
const Search = lazy(() => import("./pages/Search"));
const Privacy = lazy(() => import("./pages/Privacy"));
const Discover = lazy(() => import("./pages/Discover"));
const Requests = lazy(() => import("./pages/Requests"));
const Downloads = lazy(() => import("./pages/Downloads"));
const MyReel = lazy(() => import("./pages/MyReel"));
const MyListGrid = lazy(() => import("./pages/MyReel").then((m) => ({ default: m.MyListGrid })));
const Person = lazy(() => import("./pages/Person"));
const Admin = lazy(() => import("./pages/admin/Admin"));
const OidcReturn = lazy(() => import("./pages/OidcReturn"));
const DeviceLogin = lazy(() => import("./pages/DeviceLink").then((m) => ({ default: m.DeviceLogin })));
const DeviceLink = lazy(() => import("./pages/DeviceLink").then((m) => ({ default: m.DeviceLink })));
const LiveTV = lazy(() => import("./pages/LiveTV"));
const LiveGuide = lazy(() => import("./pages/LiveGuide"));
const VodMovie = lazy(() => import("./pages/VodMovie"));
const VodSeries = lazy(() => import("./pages/VodSeries"));
const VodPlayer = lazy(() => import("./pages/VodPlayer"));
const DevRings = lazy(() => import("./pages/DevRings"));
const DevWatch = lazy(() => import("./pages/DevWatch"));
const NotFound = lazy(() => import("./pages/NotFound"));

installStaleBuildReload();
// #461: an open page (the Google TV app above all) picks up a deploy by itself, never mid-playback.
installDeployReload({ onResume, hashRouting: HASH_ROUTING });
// #480: Reel Web for Android's picture-in-picture window shows only the playing video.
installShellPip();

const root = document.documentElement;
if (TV) root.classList.add("tv");

function Routes() {
  return (
    <>
      <Route path="/login" component={Login} />
      <Route path="/login/device" component={DeviceLogin} />
      <Route path="/login/oidc" component={OidcReturn} />
      <Route path="/link" component={DeviceLink} />
      <Route path="/setup" component={Setup} />
      <Route path="/connect" component={Connect} />
      <Route path="/invite/:code" component={Invite} />
      <Route path="/privacy" component={Privacy} />
      <Route path="/" component={NEXT ? NextHome : Home} />
      <Route path="/category/:slug" component={NEXT ? Category : NotFound} />
      <Route path="/movies" component={NEXT ? () => <TypeTab type="movie" /> : () => <Library kind="movies" />} />
      <Route path="/shows" component={NEXT ? () => <TypeTab type="show" /> : () => <Library kind="shows" />} />
      <Route path="/movies/all" component={() => <Library kind="movies" />} />
      <Route path="/shows/all" component={() => <Library kind="shows" />} />
      <Route path="/movies/category/:slug" component={NEXT ? () => <Category type="movie" /> : NotFound} />
      <Route path="/shows/category/:slug" component={NEXT ? () => <Category type="show" /> : NotFound} />
      <Route path="/item/:id" component={Item} />
      <Route path="/play/:id" component={Player} />
      {/* #417: the Rooms page has no code; a room link always has one, so the two never meet */}
      <Route path="/watch" component={WatchRooms} />
      <Route path="/watch/:code" component={WatchJoin} />
      <Route path="/search" component={Search} />
      <Route path="/discover" component={Discover} />
      <Route path="/requests" component={Requests} />
      <Route path="/downloads" component={Downloads} />
      <Route path="/my" component={MyReel} />
      <Route path="/my/list" component={MyListGrid} />
      <Route path="/person/:id" component={Person} />
      <Route path="/live" component={LiveTV} />
      <Route path="/live/guide" component={LiveGuide} />
      <Route path="/vod/movie/:id" component={VodMovie} />
      <Route path="/vod/series/:id" component={VodSeries} />
      <Route path="/vod/play/:kind/:id" component={VodPlayer} />
      <Route path="/settings/playback" component={() => <Admin section="playback" />} />
      <Route path="/settings/account" component={() => <Admin section="account" />} />
      <Route path="/admin/:section?" component={Admin} />
      <Route path="/dev/rings" component={DevRings} />
      <Route path="/dev/watch" component={DevWatch} />
      <Route path="*" component={NotFound} />
    </>
  );
}

document.addEventListener("click", rememberPoster, true);

const R = HASH_ROUTING ? HashRouter : Router;
render(() => <R root={Shell}>{Routes()}</R>, document.getElementById("root")!);
