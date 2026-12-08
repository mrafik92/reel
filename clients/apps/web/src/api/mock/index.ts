import type { Api } from "../index";
import { ApiError } from "../http";
import type { ItemSummary } from "@reel/ui";
import type { ReelEvent } from "@reel/sdk";
import type {
  AccountSecurity, AllowedEmailDto, OidcProviderAdmin, AdminSession, ArrServer, DecideResponse, DiscoverCard, DownloadClient, InviteDto, Me, NotificationTarget,
  ProgressDto, RequestDto, RequestState, UserDto, ReportDto,
} from "../types";
import { buildDb, detail, home, importTitle, tmdbIndex, SAMPLE_VIDEO } from "./fixtures";
import { buildTmdb, type TmdbEntry } from "./discover";
import { castOfTmdb, createQueue, mockPerson, mockReviews } from "./extras";
import type { DownloadItem } from "../types";
import { enrichSummaries, genreCounts, lanes, libraryRecs, matches, searchAll, sortRecs } from "./browse";
import { searchVod, vodIdsFor } from "./vod";
import { mockAdaptive, mockQuality, mockSelected, mockUserCap } from "./select";
import { createMockWatch } from "./watch";
import { mockDebug, rememberScenario } from "./debug";
import type { DebugReportSummary, SessionDebug } from "../types";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const latency = () => sleep(120 + Math.random() * 220);
const nowS = () => Math.floor(Date.now() / 1000);

function fold(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

type Limits = Me["limits"];
const lim = (p: Partial<Limits> = {}): Limits => ({
  auto_approve: false, max_bitrate_kbps: null, max_streams: null, max_transcodes: null,
  quota_window_days: 7, request_quota_movies: null, request_quota_tv: null, ...p,
});

const permissions = (): Me["permissions"] => ({
  iptv_access: true, vod_access: true, can_request: true, can_cast: true,
});

const mockSecurity: AccountSecurity = {
  totp: false,
  passkeys: [{ id: 1, name: "MacBook", created_at: Math.floor(Date.now() / 1000) - 86400 * 12, last_used_at: Math.floor(Date.now() / 1000) - 3600 }],
  recovery_codes_left: 8,
  passkeys_available: true,
  must_enroll: false,
};

let mockOidc: OidcProviderAdmin[] = [
  { id: 1, slug: "google", name: "Google", issuer: "https://accounts.google.com", client_id: "1234.apps.googleusercontent.com", secret_set: true, enabled: true, trusts_email: false, redirect_uri: "https://reel.example/api/v1/auth/oidc/callback" },
  { id: 2, slug: "workos", name: "WorkOS", issuer: "https://example-auth.authkit.app", client_id: "client_01MOCK", secret_set: true, enabled: true, trusts_email: true, redirect_uri: "https://reel.example/api/v1/auth/oidc/callback" },
];

const ADMIN: Me = {
  id: 1, username: "rafik", role: "admin",
  // `localStorage["reel.mock.maxBitrate"]` (kbit/s) tries out a bitrate limit (#87).
  limits: lim({ auto_approve: true, max_bitrate_kbps: mockUserCap() }),
  direct_live: true, admin_powers: true, has_password: true,
  second_factor: true, must_enroll_second_factor: false, permissions: permissions(),
};

interface Sim {
  req: RequestDto;
  progress: number;
  t: number;
  /** Mock-only: make this one stall partway, or fail at the end. */
  script?: "stall" | "fail";
  release?: string;
  /** Library item a replacement download (#144) lands on. */
  itemId?: number;
}

export interface MockApi extends Api {
  events: { on(type: string, h: (e: ReelEvent) => void): () => void };
}

/** In-browser stand-in for reel-server (`?mock=1`): fixtures + a simulated download pipeline. */
export function createMockApi(): MockApi {
  const db = buildDb();
  let trickplaySettings = { enabled: true };
  enrichSummaries(db);
  if (typeof console !== "undefined") console.info("[reel] mock mode — fixture data, no server calls");
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined) throw new ApiError(404, `${what} not found`);
    return v;
  };

  // ---- Discover catalogue ----------------------------------------------------
  const libFilms = db.byLibrary.get(1)!.slice(0, 5).map((id) => db.byId.get(id)!);
  const libShows = db.byLibrary.get(2)!.slice(0, 2).map((id) => db.byId.get(id)!);
  const tmdb: TmdbEntry[] = buildTmdb(
    libFilms.map((r) => ({ tmdb_id: r.tmdb_id, title: r.summary.title, year: r.summary.year, media: "movie" as "movie" | "tv", poster: r.summary.poster_url }))
      .concat(libShows.map((r) => ({ tmdb_id: r.tmdb_id, title: r.summary.title, year: r.summary.year, media: "tv" as const, poster: r.summary.poster_url }))),
  );

  // ---- Requests + simulated download tracker --------------------------------
  let nextReq = 40;
  const requests: RequestDto[] = [];
  const sims = new Map<number, Sim>();
  // "Report a problem" (#144).
  let nextReport = 1;
  const reports: ReportDto[] = [];
  const handlers = new Set<(e: ReelEvent) => void>();
  const emit = (s: Sim) => {
    const speed = s.req.status === "downloading" ? Math.round(9e6 + Math.sin(s.t / 3) * 3e6) : null;
    const ev: ReelEvent = {
      type: "request_progress",
      request_id: String(s.req.id),
      tmdb_id: s.req.tmdb_id,
      state: s.req.status,
      progress: s.progress,
      eta_seconds: speed ? Math.round(((1 - s.progress) * 3.8e9) / speed) : null,
      speed_bps: speed,
    };
    handlers.forEach((h) => h(ev));
  };
  const setStatus = (s: Sim, st: RequestState) => {
    s.req.status = st;
    s.req.updated_at = nowS();
    s.t = 0;
    const card = tmdb.find((c) => c.tmdb_id === s.req.tmdb_id);
    if (card) card.status = st === "available" ? "available" : st === "declined" ? "none" : "requested";
    if (st === "available") {
      reports.filter((x) => x.request_id === s.req.id && x.status === "replacing").forEach((x) => {
        x.status = "resolved";
        x.outcome = `${x.outcome ?? ""} The new file is in the library.`.trim();
        x.updated_at = nowS();
      });
    }
  };
  const step = (s: Sim) => {
    s.t++;
    switch (s.req.status) {
      case "approved": if (s.t > 2) setStatus(s, "searching"); break;
      case "searching": if (s.t > 5) setStatus(s, "queued"); break;
      case "queued": if (s.t > 3) setStatus(s, "downloading"); break;
      case "downloading":
        s.progress = Math.min(1, s.progress + 0.025 + Math.random() * 0.02);
        if (s.script === "stall" && s.progress > 0.5) {
          s.script = undefined;
          setStatus(s, "stalled");
        } else if (s.script === "fail" && s.progress > 0.7) {
          s.script = undefined;
          setStatus(s, "failed");
        } else if (s.progress >= 1) setStatus(s, "importing");
        break;
      case "stalled": if (s.t > 12) setStatus(s, "downloading"); break;
      case "importing":
        if (s.t > 5) {
          const c = tmdb.find((x) => x.tmdb_id === s.req.tmdb_id);
          importTitle(db, { title: s.req.title ?? "Untitled", year: c?.year, tmdb_id: s.req.tmdb_id, media_type: s.req.media_type, overview: c?.overview, genres: c?.genres });
          setStatus(s, "available");
          sims.delete(s.req.id);
        }
        break;
      default:
        return false;
    }
    return true;
  };
  setInterval(() => {
    sims.forEach((s) => {
      if (step(s) || s.req.status === "available") emit(s);
    });
  }, 500);

  // Radarr/Sonarr queue: Reel's own requests plus unrelated arr activity.
  const queue = createQueue(db);
  const downloadList = (): DownloadItem[] => {
    const fromRequests: DownloadItem[] = [];
    sims.forEach((s) => {
      const st = s.req.status;
      if (st !== "queued" && st !== "downloading" && st !== "stalled" && st !== "importing" && st !== "failed") return;
      const size = 3.8e9;
      const speed = st === "downloading" ? Math.round(9e6 + Math.sin(s.t / 3) * 3e6) : null;
      fromRequests.push({
        id: `${s.req.media_type === "tv" ? 2 : 1}:${5000 + s.req.id}`, arr_server_id: s.req.media_type === "tv" ? 2 : 1, arr_name: s.req.media_type === "tv" ? "Sonarr" : "Radarr",
        media_type: s.req.media_type, title: s.req.title ?? "", tmdb_id: s.req.tmdb_id, state: st, progress: s.progress,
        size_bytes: size, sizeleft_bytes: Math.round(size * (1 - s.progress)), speed_bps: speed,
        eta_seconds: speed ? Math.round((size * (1 - s.progress)) / speed) : null, request_id: s.req.id, poster_url: s.req.poster_url,
        release_title: `${(s.req.title ?? "").replace(/\s+/g, ".")}.2160p.WEB-DL.DDP5.1.HEVC-GRP`,
        season: s.req.media_type === "tv" ? 1 : null, episode: s.req.media_type === "tv" ? 1 : null,
        library_item_id: s.itemId ?? null,
      });
    });
    return fromRequests.concat(queue.list().map((item) => item.state === "import_blocked"
      ? { ...item, request_id: blockedRequest.req.id }
      : item));
  };
  setInterval(() => queue.tick(), 1000);
  setInterval(() => {
    const items = downloadList();
    if (items.length) handlers.forEach((h) => h({ type: "downloads", items } as unknown as ReelEvent));
  }, 2000);

  const addRequest = (card: TmdbEntry, user: { id: number; name: string }, status: RequestState, extra: Partial<Sim> = {}) => {
    const req: RequestDto = {
      id: nextReq++, user_id: user.id, media_type: card.media_type, tmdb_id: card.tmdb_id, title: card.title,
      poster_url: card.poster_url, status, created_at: nowS() - Math.floor(Math.random() * 86400 * 3), updated_at: nowS(),
      seasons: card.media_type === "tv" ? card.seasons : [], approved_by: status === "requested" ? null : 1,
      arr_kind: card.media_type === "tv" ? "sonarr" : "radarr",
    };
    requests.unshift(req);
    (req as RequestDto & { username?: string }).username = user.name;
    card.status = status === "available" ? "available" : "requested";
    const s: Sim = { req, progress: extra.progress ?? 0, t: 0, ...extra };
    if (status !== "requested" && status !== "declined" && status !== "available") sims.set(req.id, s);
    return s;
  };
  /** Mock of the Arr replacement (#144): the new download is a request on the reported item. */
  const replace = (report: ReportDto, r: { summary: ItemSummary; tmdb_id: number }) => {
    const show = r.summary.kind === "episode" ? db.byId.get(db.byId.get(r.summary.parent_id ?? -1)?.summary.parent_id ?? -1) : undefined;
    const req: RequestDto = {
      id: nextReq++, user_id: ADMIN.id, media_type: show ? "tv" : "movie", tmdb_id: (show ?? r).tmdb_id, title: (show ?? r).summary.title,
      poster_url: (show ?? r).summary.poster_url, status: "searching", created_at: nowS(), updated_at: nowS(),
      seasons: show ? [r.summary.season_no ?? 1] : [], approved_by: ADMIN.id, arr_kind: show ? "sonarr" : "radarr",
      note: `Replacing (report #${report.id})`,
    };
    requests.unshift(req);
    (req as RequestDto & { username?: string }).username = ADMIN.username;
    const sim: Sim = { req, progress: 0, t: 0, itemId: r.summary.id };
    sims.set(req.id, sim);
    emit(sim);
    report.status = "replacing";
    report.request_id = req.id;
    report.outcome = `Release blocklisted, file deleted, new search started in ${show ? "Sonarr" : "Radarr"}.`;
    report.updated_at = nowS();
  };
  // Seed: one downloading, one stalled-prone, one failed, one waiting for approval.
  const pick = (title: string) => tmdb.find((c) => c.title === title)!;
  addRequest(pick("Halflight"), { id: 1, name: "rafik" }, "downloading", { progress: 0.34 });
  addRequest(pick("Static Bloom"), { id: 1, name: "rafik" }, "downloading", { progress: 0.12, script: "stall" });
  const blockedRequest = addRequest(pick(libShows[1]!.summary.title), { id: 1, name: "rafik" }, "import_blocked", { progress: 1 });
  addRequest(pick("Granite"), { id: 2, name: "maya" }, "failed", { progress: 0.41 });
  addRequest(pick("Tidewater"), { id: 3, name: "theo" }, "requested");
  addRequest(pick("Paperweight"), { id: 2, name: "maya" }, "available", { progress: 1 });

  const progressDto = (s: Sim): ProgressDto => ({
    request_id: s.req.id, tmdb_id: s.req.tmdb_id, media_type: s.req.media_type, state: s.req.status, progress: s.progress,
    items: [], release_title: s.release ?? `${(s.req.title ?? "").replace(/\s+/g, ".")}.2160p.WEB-DL.DDP5.1.HEVC`,
    size_bytes: 3.8e9, eta_seconds: null, speed_bps: null,
  });
  const cardOf = (c: TmdbEntry): DiscoverCard => {
    const sim = Array.from(sims.values()).find((s) => s.req.tmdb_id === c.tmdb_id);
    const { genres: _g, runtime_minutes: _r, seasons: _s, lists: _l, ...card } = c;
    const lib = tmdbIndex(db).get(c.tmdb_id);
    // The IPTV provider's twin of this title (Play now (IPTV) next to Add).
    return { ...card, progress: sim ? progressDto(sim) : null, ...(lib ? { library_item_id: lib } : {}), ...vodIdsFor(c.tmdb_id) };
  };

  // ---- Admin fixtures ----------------------------------------------------------
  const users: UserDto[] = [
    { id: 1, username: "rafik", role: "admin", disabled: false, library_ids: [], all_libraries: true, created_at: nowS() - 86400 * 90, permissions: permissions(), limits: lim({ auto_approve: true, quota_window_days: 7 }) },
    { id: 2, username: "maya", role: "user", disabled: false, allowed_email: "maya@family.net", library_ids: [1, 2], all_libraries: false, created_at: nowS() - 86400 * 30, permissions: permissions(), limits: lim({ auto_approve: true, max_streams: 2, max_transcodes: 1, max_bitrate_kbps: 20000, request_quota_movies: 10, request_quota_tv: 3, quota_window_days: 7 }) },
    { id: 3, username: "theo", role: "user", disabled: false, library_ids: [], all_libraries: true, created_at: nowS() - 86400 * 4, permissions: permissions(), limits: lim({ auto_approve: false, max_streams: 1, max_transcodes: 1, quota_window_days: 7, request_quota_movies: 3 }) },
    { id: 4, username: "guest", role: "user", disabled: true, library_ids: [1], all_libraries: false, created_at: nowS() - 86400 * 120, permissions: permissions(), limits: lim({ auto_approve: false, quota_window_days: 7 }) },
  ];
  const invites: InviteDto[] = [
    { id: 1, code: "Q7WK-PLMN", status: "pending", url: `${location.origin}/invite/Q7WK-PLMN`, library_ids: [], all_libraries: true, permissions: permissions(), limits: lim({ max_streams: 2, quota_window_days: 7 }), expires_at: nowS() + 86400 * 5 },
    { id: 2, code: "ZX81-AABB", status: "used", url: `${location.origin}/invite/ZX81-AABB`, library_ids: [3], all_libraries: false, permissions: permissions(), limits: lim({ quota_window_days: 7 }), used_by: 3, used_at: nowS() - 86400 * 4 },
  ];
  // Allowed emails (#502): maya joined with Google and WorkOS, nour hasn't signed in yet.
  const allowed: AllowedEmailDto[] = [
    { id: 1, email: "maya@family.net", created_at: nowS() - 86400 * 31, library_ids: [1, 2], all_libraries: false, permissions: permissions(), limits: lim({ max_streams: 2, quota_window_days: 7 }), user_id: 2, username: "maya", providers: ["Google", "WorkOS"], last_used_at: nowS() - 3600 },
    { id: 2, email: "nour.h@gmail.com", created_at: nowS() - 86400 * 2, library_ids: [3], all_libraries: false, permissions: permissions(), limits: lim({ max_streams: 1, quota_window_days: 7 }), providers: [] },
  ];
  const arr: ArrServer[] = [
    { id: 1, kind: "radarr", name: "Radarr", url: "http://radarr:7878", api_key_hint: "••••3f9a", is_4k: false, default_profile: 4, default_root: "/media/films" },
  ];
  const dlc: DownloadClient[] = [{ id: 1, kind: "qbittorrent", url: "http://qbittorrent:8080", username: "admin", password_set: true }];
  const notes: NotificationTarget[] = [{ id: 1, kind: "discord", config: { webhook_url: "https://discord.com/api/webhooks/••••" } as never, events: ["available", "failed"] }];
  const playback = new Map<string, AdminSession>();
  rememberScenario();
  const debugReports: { summary: DebugReportSummary; server: SessionDebug | null; client: Record<string, unknown> }[] = [];
  // Dev hook: end every session the way the server's idle reaper does (#95), e.g. from Playwright.
  (globalThis as { reelMockReap?: () => number }).reelMockReap = () => {
    const n = playback.size;
    playback.clear();
    return n;
  };
  playback.set("s-demo", {
    id: "s-demo", user_id: 2, username: "maya", item_id: 104, item_title: "Small Hours", file_id: 1041, active: true,
    mode: "transcode", hwaccel: "vaapi", encoder: "hevc_vaapi (low power)", position_s: 1880, progress: 0.32, bitrate_kbps: 8000, started_at: nowS() - 1900,
    last_ping: nowS() - 4, device_id: "lg-oled",
    reasons: ["Audio codec truehd not supported by webos", "Bitrate 62 Mbps above user cap 20 Mbps"],
    decision: { mode: "transcode", reasons: [], video: { type: "encode", codec: "hevc", width: 1920, height: 1080, bitrate_kbps: 8000, tonemap: false }, audio: { type: "encode", codec: "eac3", channels: 6, bitrate_kbps: 640 }, subtitle: { type: "none" } },
  });

  const id = (n: string | number) => Number(n);
  const ok = async () => {
    await latency();
  };

  let detectSkips = true;
  // Watch together (#376): the REST half; the room itself is `MockRoom` (lib/watch.ts).
  const watch = createMockWatch({
    inviteTitle: () => {
      const film = libFilms.find((r) => r.summary.kind === "movie");
      return film ? { fileId: film.summary.id * 10 + 1, itemId: film.summary.id, title: film.summary.title } : undefined;
    },
    titleOf: (itemId) => db.byId.get(itemId)?.summary.title ?? "Untitled",
    films: () =>
      libFilms
        .filter((r) => r.summary.kind === "movie")
        .slice(1, 4)
        .map((r) => ({ fileId: r.summary.id * 10 + 1, itemId: r.summary.id, title: r.summary.title })),
    emit: (e) => handlers.forEach((h) => h(e)),
  });
  const api: MockApi = {
    mock: true,
    ...watch,
    events: {
      on(_type, h) {
        handlers.add(h);
        return () => handlers.delete(h);
      },
    },

    skipDetection: async () => ({ enabled: detectSkips }),
    setSkipDetection: async (enabled) => ({ enabled: (detectSkips = enabled) }),

    // Auth: always signed in as an admin in mock mode.
    setupStatus: async () => ({ needs_setup: false }),
    setup: async () => ({ token: "mock", expires_at: nowS() + 86400 * 30, user: ADMIN, password_weak: false }),
    login: async (c) => {
      await latency();
      if (c.password.length < 3) throw new ApiError(401, "Wrong username or password");
      return { token: "mock", expires_at: nowS() + 86400 * 30, user: { ...ADMIN, username: c.username }, password_weak: false };
    },
    loginMfa: async () => ({ token: "mock", expires_at: nowS() + 86400 * 30, user: ADMIN, password_weak: false }),
    loginMfaPasskey: async () => ({ publicKey: {} }),
    security: async () => ({ ...mockSecurity, passkeys: [...mockSecurity.passkeys] }),
    totpStart: async () => ({ secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", otpauth_uri: "otpauth://totp/Reel:rafik?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Reel" }),
    totpConfirm: async (code) => {
      if (!/^\d{6}$/.test(code)) throw new ApiError(400, "that password or code isn't right");
      mockSecurity.totp = true;
      mockSecurity.recovery_codes_left = 10;
      return { recovery_codes: ["m2abc-7defg", "h3jkm-9npqr", "s4tuv-6wxyz", "a5bcd-8efgh", "j6kmn-2pqrs", "t7uvw-3xyza", "b8cde-4fghj", "k9mnp-5qrst", "u2vwx-6yzab", "c3def-7ghjk"] };
    },
    totpRemove: async () => { mockSecurity.totp = false; },
    newRecoveryCodes: async () => ({ recovery_codes: ["m2abc-7defg", "h3jkm-9npqr"] }),
    passkeyStart: async () => { throw new ApiError(409, "passkeys need a real server"); },
    passkeyFinish: async () => ({ recovery_codes: null }),
    passkeyRemove: async (id) => { mockSecurity.passkeys = mockSecurity.passkeys.filter((k) => k.id !== id); },
    changePassword: ok,
    mySessions: async () => [
      { id: 1, device_name: "Chrome on Mac", client: "web", ip: "192.168.1.20", last_seen: nowS(), current: true },
      { id: 2, device_name: "Living Room TV", client: "webos", ip: "192.168.1.40", last_seen: nowS() - 7200, current: false },
    ],
    revokeMySession: ok,
    resetSecondFactor: ok,
    deviceStart: async () => ({ device_code: "mock", user_code: "BCDF-GHJK", verification_uri: `${location.origin}/link`, verification_uri_complete: `${location.origin}/link?code=BCDF-GHJK&mock=1`, expires_in_s: 600, interval_s: 4 }),
    devicePoll: async () => ({ status: "pending" }),
    linkLookup: async (code) => {
      if (code.replace(/[^a-z]/gi, "").length !== 8) throw new ApiError(404, "that code isn't valid or has expired");
      return { device_name: "Living Room TV", client: "webos", ip: "192.168.1.40", expires_in_s: 540 };
    },
    linkApprove: ok,
    linkDeny: ok,
    loginOptions: async () => ({ providers: mockOidc.filter((p) => p.enabled).map((p) => ({ slug: p.slug, name: p.name })), password_login: true, passkey_login: true }),
    passkeyLogin: async () => { throw new ApiError(401, "no passkey for that account"); },
    oidcProviders: async () => mockOidc.filter((p) => p.enabled).map((p) => ({ slug: p.slug, name: p.name })),
    oidcStart: async () => { throw new ApiError(502, "Mock mode has no sign-in provider to go to"); },
    oidcExchange: async () => { throw new ApiError(401, "that sign-in isn't linked to a Reel account"); },
    myIdentities: async () => [{ id: 1, provider: "Google", label: "rafik@example.com", created_at: nowS() - 86400 * 5, last_used_at: nowS() - 3600 }],
    identityStart: async () => { throw new ApiError(502, "Mock mode has no sign-in provider to go to"); },
    identityComplete: ok,
    identityRemove: ok,
    adminOidcProviders: async () => mockOidc.map((p) => ({ ...p })),
    adminCreateOidcProvider: async (b) => {
      const p = { id: mockOidc.length + 1, slug: b.preset, name: b.name || b.preset, issuer: b.issuer || "https://issuer.example", client_id: b.client_id, secret_set: true, enabled: true, trusts_email: false, redirect_uri: `${location.origin}/api/v1/auth/oidc/callback` };
      mockOidc.push(p);
      return p;
    },
    adminPatchOidcProvider: async (id, b) => {
      const p = mockOidc.find((x) => x.id === id);
      if (!p) throw new ApiError(404, "not found");
      if (b.enabled !== undefined) p.enabled = b.enabled;
      if (b.trusts_email !== undefined) p.trusts_email = b.trusts_email;
      return { ...p };
    },
    adminDeleteOidcProvider: async (id) => { mockOidc = mockOidc.filter((x) => x.id !== id); },
    logout: ok,
    me: async () => ADMIN,
    inviteInfo: async (code) => ({ valid: code.length > 3, library_names: ["Films", "Series"], expires_at: nowS() + 86400 * 3 }),
    acceptInvite: async (_code, c) => ({ token: "mock", expires_at: nowS() + 86400 * 30, user: { ...ADMIN, role: "user", username: c.username, admin_powers: false, second_factor: false }, password_weak: false }),

    // Library
    async libraries() {
      await latency();
      return db.libraries.map((l) => ({ ...l }));
    },
    async createLibrary(b) {
      await latency();
      const lib = { id: db.libraries.length + 1, item_count: 0, ...b };
      db.libraries.push(lib);
      db.byLibrary.set(lib.id, []);
      return lib;
    },
    scanLibrary: async (lid) => {
      await latency();
      let n = 0;
      const total = db.byLibrary.get(id(lid))?.length || 40;
      const t = setInterval(() => {
        n = Math.min(total, n + Math.ceil(total / 12));
        handlers.forEach((h) => h({ type: "scan_progress", library_id: String(lid), scanned: n, total }));
        if (n >= total) clearInterval(t);
      }, 400);
    },
    async libraryItems(lid, { sort, cursor, limit = 60, seed, filters }) {
      await latency();
      need(db.byLibrary.get(id(lid)), "Library");
      enrichSummaries(db);
      const all = sortRecs(libraryRecs(db, id(lid)).filter((r) => matches(r, filters)), sort, seed).map((r) => r.summary);
      const start = cursor ? parseInt(atob(cursor), 10) || 0 : 0;
      const items = all.slice(start, start + limit).map((s) => ({ ...s }));
      return { items, next_cursor: start + limit < all.length ? btoa(String(start + limit)) : null };
    },
    async genres(lid) {
      await latency();
      return genreCounts(db, lid != null ? id(lid) : undefined);
    },
    async browseLanes(lid) {
      await latency();
      need(db.byLibrary.get(id(lid)), "Library");
      enrichSummaries(db);
      return lanes(db, id(lid));
    },
    async pick(lid, filters) {
      await sleep(260 + Math.random() * 200);
      enrichSummaries(db);
      const pool = libraryRecs(db, id(lid)).filter((r) => matches(r, filters));
      if (!pool.length) throw new ApiError(404, "Nothing matches those filters");
      return { ...pool[Math.floor(Math.random() * pool.length)]!.summary };
    },
    async searchAll(q, limit = 30) {
      await sleep(140 + Math.random() * 160);
      let tm: DiscoverCard[] = [];
      try {
        tm = await api.discoverSearch(q);
      } catch {
        /* TMDB off */
      }
      return { ...searchAll(db, q, limit, tm), vod: searchVod(q, limit) };
    },
    async item(iid) {
      await latency();
      const d = need(detail(db, id(iid)), "Item");
      if (d.kind !== "show") return d;
      // Play's episode (#460), as the server picks it without play times: the episode in
      // progress, else the one after the last watched; none before the first or after the last.
      const eps: ItemSummary[] = [];
      const walk = (n: number) =>
        db.byId.get(n)!.childIds.forEach((c) => {
          const r = db.byId.get(c)!;
          if (r.summary.kind === "episode") eps.push(r.summary);
          else walk(c);
        });
      walk(d.id as number);
      let last = -1;
      eps.forEach((e, i) => e.played && (last = i));
      const going = eps.find((e) => !e.played && (e.progress ?? 0) > 0.005);
      const up = going ?? (last >= 0 ? eps[last + 1] : undefined);
      return up ? { ...d, up_next: { ...up } } : d;
    },
    async children(iid) {
      await latency();
      const rec = need(db.byId.get(id(iid)), "Item");
      return rec.childIds.map((c) => {
        const child = db.byId.get(c)!;
        return { ...child.summary, runtime_s: child.runtime_s ?? null };
      });
    },
    async libraryContinue(id) {
      await latency();
      return home(db).continue_watching.filter((item) => db.byId.get(item.id)?.library_id === id);
    },
    async home() {
      await latency();
      return home(db);
    },
    async search(q, limit = 60) {
      await sleep(80 + Math.random() * 120);
      const needle = fold(q.trim());
      if (!needle) return [];
      const out: ItemSummary[] = [];
      db.byId.forEach((r) => {
        if ((r.summary.kind === "movie" || r.summary.kind === "show") && fold(r.summary.title).indexOf(needle) >= 0) out.push(r.summary);
      });
      out.sort((a, b) => Number(fold(b.title).indexOf(needle) === 0) - Number(fold(a.title).indexOf(needle) === 0));
      return out.slice(0, limit);
    },
    // Report a problem (#144). The mock user is an admin: wrong/broken replaces at once.
    async reportProblem(iid, b) {
      await latency();
      const r = need(db.byId.get(id(iid)), "Item");
      if (r.summary.kind !== "movie" && r.summary.kind !== "episode") throw new ApiError(400, "report a movie or an episode, not a whole show or season");
      if (b.reason === "other" && !b.message?.trim()) throw new ApiError(400, "say what's wrong");
      const open = reports.find((x) => x.item_id === r.summary.id && x.reason === b.reason && (x.status === "open" || x.status === "replacing" || x.status === "failed"));
      if (open) return { report: { ...open }, duplicate: true };
      const report: ReportDto = {
        id: nextReport++, item_id: r.summary.id, item_title: r.summary.year ? `${r.summary.title} (${r.summary.year})` : r.summary.title,
        item_kind: r.summary.kind, reason: b.reason, message: b.message ?? null, language: b.language ?? null, status: "open", outcome: null,
        request_id: null, user_id: ADMIN.id, username: ADMIN.username, mine: true, created_at: nowS(), updated_at: nowS(),
      };
      reports.unshift(report);
      if (b.reason === "wrong_file" || b.reason === "broken") replace(report, r);
      return { report: { ...report }, duplicate: false };
    },
    itemReports: async (iid) => (await latency(), reports.filter((x) => x.item_id === id(iid) && (x.status === "open" || x.status === "replacing" || x.status === "failed")).map((x) => ({ ...x }))),
    reports: async () => (await latency(), reports.map((x) => ({ ...x }))),
    async replaceReport(rid) {
      await latency();
      const report = need(reports.find((x) => x.id === rid), "Report");
      if (report.status !== "open" && report.status !== "failed") throw new ApiError(409, "this report is already handled");
      replace(report, need(db.byId.get(report.item_id ?? -1), "Item"));
      return { ...report };
    },
    async closeReport(rid, status, note) {
      await latency();
      const report = need(reports.find((x) => x.id === rid), "Report");
      report.status = status;
      report.outcome = [report.outcome, note ?? (status === "resolved" ? "Fixed by an admin." : "Dismissed by an admin.")].filter(Boolean).join(" ");
      report.updated_at = nowS();
      return { ...report };
    },
    async fixMatch(iid, tmdbId) {
      await latency();
      const r = need(db.byId.get(id(iid)), "Item");
      reports
        .filter((x) => x.item_id === r.summary.id && x.reason === "wrong_match" && x.status === "open")
        .forEach((x) => {
          x.status = "resolved";
          x.outcome = `Matched to TMDB ${tmdbId} by ${ADMIN.username}.`;
        });
    },
    async setPlayed(iid, played) {
      await latency();
      const r = need(db.byId.get(id(iid)), "Item");
      const mark = (x: typeof r) => {
        x.summary.played = played;
        x.summary.progress = null;
        x.childIds.forEach((c) => mark(db.byId.get(c)!));
      };
      mark(r);
    },

    // Playback
    async trickplay() {
      if (!trickplaySettings.enabled) throw new ApiError(404, "Preview unavailable");
      return { interval_s: 10, frame_count: 9, columns: 3, rows: 3, sheets: ["/mock-media/trickplay.jpg"] };
    },
    async decide(fileId, body) {
      await latency();
      const itemId = Math.floor(id(fileId) / 10);
      const d = need(detail(db, itemId), "File");
      const f = need(d.files.find((x) => x.id === id(fileId)), "File");
      if (body.subtitle_index === 999) throw new ApiError(429, "Transcode limit reached (1 of 1 in use)", 60);
      // Automatic track choice from the (mock) preferences; explicit indexes win.
      const forCast = !!(body as { for_cast?: boolean }).for_cast;
      const selected = mockSelected(f, body.audio_index, body.subtitle_index, forCast);
      const sub = f.subtitles.find((s) => s.index === selected.subtitle_index);
      const imageSub = !!sub && /pgs|dvd/.test(sub.codec);
      // Like a browser: HDR/DV and 4K can't play as they are (tone-mapped 1080p transcode).
      const hdr = !!f.video && f.video.hdr !== "none";
      const baseMode: DecideResponse["mode"] = imageSub || hdr ? "transcode" : f.container === "mkv" ? "remux" : f.audio.some((a) => a.codec === "truehd") ? "audio_transcode" : "direct_play";
      const reasons: string[] = [];
      if (f.container === "mkv") reasons.push(`container mkv not supported by ${body.preset ?? body.profile?.name ?? "web"}`);
      if (imageSub) reasons.push("image subtitle (pgs) not renderable by client: burn-in");
      if (hdr) reasons.push(`${f.video!.hdr === "dv" ? "Dv" : "Hdr10"} HDR not supported: tone-mapping to SDR`);
      if (f.video && f.video.width > 1920) reasons.push(`resolution ${f.video.width}x${f.video.height} exceeds client max 1920x1080`);
      const sid = `mock-${Math.random().toString(36).slice(2, 10)}`;
      const decision: DecideResponse["decision"] = {
        mode: baseMode, reasons, audio_index: selected.audio_index ?? f.audio[0]?.index ?? null, subtitle_index: selected.subtitle_index,
        video: baseMode === "transcode" ? { type: "encode", codec: "h264", width: 1920, height: 1080, bitrate_kbps: 8000, tonemap: hdr } : { type: "copy" },
        audio: baseMode === "audio_transcode" || baseMode === "transcode" ? { type: "encode", codec: "aac", channels: 2, bitrate_kbps: 192 } : { type: "copy" },
        subtitle: imageSub ? { type: "burn_in" } : sub ? { type: "sidecar", format: "vtt" } : { type: "none" },
      };
      // Fixture sizes are for the full runtime (the sample clip is only 90 s).
      const secs = d.runtime_s || f.duration_s;
      const kbps = secs && f.size ? Math.round((f.size * 8) / secs / 1000) : null;
      const qd = mockQuality(
        { width: f.video?.width ?? 0, height: f.video?.height ?? 0, hdr: f.video?.hdr ?? "none", kbps },
        forCast ? {} : body,
        decision,
      );
      let mode = qd.mode;
      const res: DecideResponse = {
        session_id: sid, ...qd, audio: f.audio, selected, variants: [],
        skip_markers: detectSkips && d.kind === "episode" ? [
          { kind: "intro", start_s: 2, end_s: 20, source: "chapter", confidence: 1 },
          { kind: "credits", start_s: 72, end_s: 87, source: "chapter", confidence: 1 },
        ] : undefined,
        // Cast receivers get absolute URLs on the LAN base.
        url: forCast ? new URL(SAMPLE_VIDEO, location.href).href : SAMPLE_VIDEO,
        subtitles: f.subtitles.map((s, i) => ({
          index: s.index, stream_id: itemId * 100 + i, language: s.language, title: s.title, forced: s.forced, external: s.external,
          url: /pgs|dvd/.test(s.codec) ? null : `/mock-media/subs.vtt?lang=${s.language ?? "und"}`,
        })),
      };
      // Adaptive players (#111): a multi-variant master; `decision`/`quality` describe the top
      // variant (Auto with no bandwidth hint), whatever quality was asked.
      const top = mockQuality({ width: f.video?.width ?? 0, height: f.video?.height ?? 0, hdr: f.video?.hdr ?? "none", kbps }, {}, res.decision);
      const ad = forCast ? undefined : mockAdaptive(body, top.mode, kbps);
      if (ad) {
        mode = ad.mode;
        const decision = top.mode === "direct_play" ? { ...top.decision, mode, reasons: top.decision.reasons.concat("adaptive: remux with rungs (no fast estimate)") } : top.decision;
        Object.assign(res, { url: ad.url, mode, decision, quality: top.quality, bitrate_kbps: top.bitrate_kbps, variants: ad.variants, start_variant: ad.start_variant });
      }
      playback.set(sid, {
        // Multi-episode files: credit the episode the client says it's watching.
        id: sid, user_id: 1, username: "rafik", item_id: body.item_id ?? f.item_ids?.[0] ?? itemId,
        item_title: body.item_id ? detail(db, body.item_id)?.title ?? d.title : d.title, file_id: f.id, active: true, mode,
        hwaccel: mode === "transcode" ? "vaapi" : "none", encoder: mode === "transcode" ? "h264_vaapi (low power)" : undefined, position_s: body.start_s ?? 0, progress: null,
        bitrate_kbps: null, started_at: nowS(), last_ping: nowS(), device_id: body.device_id, reasons: res.decision.reasons, decision: res.decision,
      });
      return res;
    },
    async progress(sid, b) {
      const s = playback.get(sid);
      // Like the server: a session that was reaped or never existed is a 404.
      if (!s) throw new ApiError(404, "Not found");
      s.position_s = b.position_s;
      s.last_ping = nowS();
      const rec = s.item_id != null ? db.byId.get(s.item_id) : undefined;
      const d = rec?.runtime_s;
      if (rec && d) {
        // The sample clip is short; scale so Continue watching moves visibly.
        const p = Math.min(0.97, Math.max(rec.summary.progress ?? 0, b.position_s / 90));
        rec.summary.progress = p > 0.95 ? null : p;
        if (p > 0.95) rec.summary.played = true;
      }
    },
    async stopPlayback(sid) {
      playback.delete(sid);
    },
    async sessionDebug(sid, positionS) {
      await latency();
      const s = playback.get(sid);
      if (!s) throw new ApiError(404, "Not found");
      return mockDebug(s, positionS);
    },
    async saveDebugReport(sid, client) {
      await sleep(400);
      const s = playback.get(sid);
      const code = Array.from({ length: 4 }, () => "ACDEFGHJKLMNPQRTUVWXY34679"[Math.floor(Math.random() * 26)]).join("");
      debugReports.unshift({
        summary: { code, created_at_ms: Date.now(), user_id: 1, username: "rafik", session_id: sid, title: s?.item_title ?? undefined, has_server: !!s },
        server: s ? mockDebug(s, undefined) : null,
        client,
      });
      return { code };
    },

    // Discover & requests
    async discover(list, media = "all", page = 1) {
      await latency();
      const all = tmdb.filter((c) => c.lists.indexOf(list) >= 0 && (media === "all" || c.media_type === media));
      const per = 20;
      return { page, total_pages: Math.max(1, Math.ceil(all.length / per)), total_results: all.length, results: all.slice((page - 1) * per, page * per).map(cardOf) };
    },
    async discoverLanes() {
      await latency();
      // Sample lanes in the server's order (#474); the sample catalog is small, so titles repeat.
      const lanes: [string, string, "tmdb" | "trakt" | "iptv" | "for_you", (c: TmdbEntry) => boolean][] = [
        ["trending-week", "Trending this week", "tmdb", (c) => c.lists.indexOf("trending") >= 0],
        ["trending-day", "Trending today", "tmdb", (c) => c.lists.indexOf("upcoming") < 0],
        ["trakt-trending", "Hot right now", "trakt", (c) => c.media_type === "tv" || c.tmdb_id % 3 === 0],
        ["service-netflix", "New on Netflix", "tmdb", (c) => c.tmdb_id % 2 === 0],
        ["service-apple", "New on Apple TV+", "tmdb", (c) => c.tmdb_id % 2 === 1],
        ["iptv-new", "New on IPTV", "iptv", (c) => c.status !== "available" && Object.keys(vodIdsFor(c.tmdb_id)).length > 0],
        ["digital", "Out this week · digital", "tmdb", (c) => c.media_type === "movie" && c.lists.indexOf("upcoming") < 0],
        ["new-episodes", "New episodes this week", "tmdb", (c) => c.media_type === "tv"],
        ["because-movie-1", `Because you watched ${tmdb[0]?.title ?? "Dune Sea"}`, "for_you", (c) => c.tmdb_id % 4 !== 0],
        ["coming-soon", "Coming soon", "tmdb", (c) => c.lists.indexOf("upcoming") >= 0],
      ];
      return {
        lanes: lanes
          .map(([id, title, source, keep], i) => {
            const pool = tmdb.filter(keep);
            // Rotate each lane so neighbouring lanes don't open on the same posters.
            const off = pool.length ? (i * 5) % pool.length : 0;
            const cards = pool.slice(off).concat(pool.slice(0, off)).slice(0, 16).map(cardOf);
            return { id, title, source, cards };
          })
          .filter((l) => l.cards.length >= 4),
      };
    },
    async discoverSearch(q, media = "all") {
      await sleep(150 + Math.random() * 150);
      const n = fold(q.trim());
      if (!n) return [];
      const idx = tmdbIndex(db);
      const hits = tmdb.filter((c) => fold(c.title).indexOf(n) >= 0 && (media === "all" || c.media_type === media)).map(cardOf);
      // Library titles also exist on "TMDB".
      db.byId.forEach((r) => {
        if ((r.summary.kind === "movie" || r.summary.kind === "show") && fold(r.summary.title).indexOf(n) >= 0 && !hits.some((h) => h.tmdb_id === r.tmdb_id)) {
          hits.push({
            tmdb_id: r.tmdb_id, media_type: r.summary.kind === "show" ? "tv" : "movie", title: r.summary.title, year: r.summary.year,
            poster_url: r.summary.poster_url, backdrop_url: r.summary.backdrop_url, overview: r.overview, status: idx.has(r.tmdb_id) ? "available" : "none",
            library_item_id: idx.get(r.tmdb_id),
            vote_average: r.rating ?? null, progress: null,
          });
        }
      });
      return hits.slice(0, 30);
    },
    async discoverDetail(media, tid) {
      await latency();
      const c = tmdb.find((x) => x.tmdb_id === tid && x.media_type === media);
      // Every TMDB title has a trailer except every third one (to see the no-trailer state).
      if (c) return { card: cardOf(c), genres: c.genres, runtime_minutes: c.runtime_minutes, seasons: c.seasons, cast: castOfTmdb(c), trailer_youtube_id: tid % 3 ? "aqz-KE-bpKQ" : null };
      const lib = Array.from(db.byId.values()).find((r) => r.tmdb_id === tid);
      if (!lib) throw new ApiError(404, "Not found on TMDB");
      return {
        card: { tmdb_id: tid, media_type: media, title: lib.summary.title, year: lib.summary.year, poster_url: lib.summary.poster_url, backdrop_url: lib.summary.backdrop_url, overview: lib.overview, status: "available", vote_average: lib.rating ?? null, progress: null, library_item_id: lib.summary.id },
        genres: lib.genres, runtime_minutes: lib.runtime_s ? Math.round(lib.runtime_s / 60) : null, seasons: lib.childIds.map((_c, i) => i + 1),
        cast: lib.cast,
        trailer_youtube_id: lib.summary.id % 3 ? "aqz-KE-bpKQ" : null,
      };
    },
    async person(pid) {
      await latency();
      return need(mockPerson(db, tmdb, pid, cardOf), "Person");
    },
    async reviews(media, tid) {
      await sleep(250 + Math.random() * 300);
      const lib = Array.from(db.byId.values()).find((r) => r.tmdb_id === tid);
      const cat = tmdb.find((x) => x.tmdb_id === tid);
      return mockReviews(media, tid, lib?.rating ?? cat?.vote_average);
    },
    async downloads() {
      await sleep(60);
      return downloadList();
    },
    async requests(o = {}) {
      await latency();
      return requests.filter((r) => !o.status || r.status === o.status).map((r) => ({ ...r }));
    },
    async activeRequests() {
      return Array.from(sims.values()).map(progressDto);
    },
    async createRequest(b) {
      await sleep(350);
      const c = tmdb.find((x) => x.tmdb_id === b.tmdb_id && x.media_type === b.media_type);
      if (!c) throw new ApiError(404, "Not found on TMDB");
      if (c.status === "available") throw new ApiError(409, "Already available");
      if (requests.some((r) => r.tmdb_id === b.tmdb_id && r.status !== "declined" && r.status !== "failed" && r.status !== "available")) throw new ApiError(409, "Already requested");
      const s = addRequest(c, { id: 1, name: "rafik" }, "approved");
      if (b.seasons) s.req.seasons = b.seasons;
      s.req.created_at = nowS();
      emit(s);
      return { ...s.req };
    },
    async approveRequest(rid) {
      await latency();
      const r = need(requests.find((x) => x.id === rid), "Request");
      if (r.status !== "requested") throw new ApiError(409, "Not pending");
      const s: Sim = { req: r, progress: 0, t: 0 };
      sims.set(r.id, s);
      setStatus(s, "approved");
      r.approved_by = 1;
      emit(s);
      return { ...r };
    },
    async declineRequest(rid, note) {
      await latency();
      const r = need(requests.find((x) => x.id === rid), "Request");
      r.status = "declined";
      r.note = note ?? null;
      const c = tmdb.find((x) => x.tmdb_id === r.tmdb_id);
      if (c) c.status = "none";
      return { ...r };
    },
    async retryRequest(rid) {
      await latency();
      const r = need(requests.find((x) => x.id === rid), "Request");
      const s: Sim = { req: r, progress: 0, t: 0 };
      sims.set(r.id, s);
      setStatus(s, "searching");
      emit(s);
      return { ...r };
    },

    // Admin
    users: async () => (await latency(), users.map((u) => ({ ...u }))),
    async createUser(b) {
      await latency();
      if (users.some((u) => u.username === b.username)) throw new ApiError(409, "Username taken");
      const u: UserDto = { id: users.length + 1, username: b.username, role: b.role ?? "user", disabled: false, all_libraries: !!b.all_libraries, library_ids: b.all_libraries ? [] : b.library_ids ?? [], created_at: nowS(), permissions: b.permissions ?? permissions(), limits: lim(b.limits ?? {}) };
      users.push(u);
      return u;
    },
    async patchUser(uid, b) {
      await latency();
      const u = need(users.find((x) => x.id === uid), "User");
      if (b.disabled != null) u.disabled = b.disabled;
      if (b.role) u.role = b.role;
      if (b.all_libraries) Object.assign(u, { all_libraries: true, library_ids: [] });
      else if (b.library_ids) Object.assign(u, { all_libraries: false, library_ids: b.library_ids });
      else if (b.all_libraries === false) u.all_libraries = false;
      if (b.limits) u.limits = b.limits;
      if (b.permissions) u.permissions = b.permissions;
      if (b.username) u.username = b.username;
      return { ...u };
    },
    async deleteUser(uid) {
      await latency();
      const i = users.findIndex((x) => x.id === uid);
      if (i >= 0) users.splice(i, 1);
    },
    revokeUserSessions: ok,
    invites: async () => (await latency(), invites.map((i) => ({ ...i }))),
    async createInvite(b) {
      await latency();
      const code = Math.random().toString(36).slice(2, 6).toUpperCase() + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
      const inv: InviteDto = { id: invites.length + 1, code, status: "pending", url: `${location.origin}/invite/${code}`, all_libraries: !!b.all_libraries, library_ids: b.all_libraries ? [] : b.library_ids ?? [], permissions: b.permissions ?? permissions(), limits: lim(b.limits ?? {}), expires_at: b.expires_in_days ? nowS() + b.expires_in_days * 86400 : null };
      invites.unshift(inv);
      return inv;
    },
    async deleteInvite(iid) {
      await latency();
      const i = invites.findIndex((x) => x.id === iid);
      if (i >= 0) invites.splice(i, 1);
    },
    allowedEmails: async () => (await latency(), allowed.map((a) => ({ ...a }))),
    async addAllowedEmail(b) {
      await latency();
      const email = b.email.trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiError(400, "that isn't an email address");
      if (allowed.some((a) => a.email === email)) throw new ApiError(409, "that email is already on the list");
      const a: AllowedEmailDto = { id: Math.max(0, ...allowed.map((x) => x.id)) + 1, email, created_at: nowS(), all_libraries: !!b.all_libraries, library_ids: b.all_libraries ? [] : b.library_ids ?? [], permissions: b.permissions ?? permissions(), limits: lim(b.limits ?? {}), providers: [] };
      allowed.push(a);
      allowed.sort((x, y) => x.email.localeCompare(y.email));
      return { ...a };
    },
    async patchAllowedEmail(aid, b) {
      await latency();
      const a = allowed.find((x) => x.id === aid);
      if (!a) throw new ApiError(404, "not found");
      if (b.all_libraries !== undefined && b.all_libraries !== null) a.all_libraries = b.all_libraries;
      if (b.library_ids) a.library_ids = a.all_libraries ? [] : b.library_ids;
      if (b.limits) a.limits = lim(b.limits);
      if (b.permissions) a.permissions = b.permissions;
      return { ...a };
    },
    async removeAllowedEmail(aid) {
      await latency();
      const i = allowed.findIndex((x) => x.id === aid);
      if (i >= 0) allowed.splice(i, 1);
    },
    arrServers: async () => (await latency(), arr.map((a) => ({ ...a }))),
    async createArrServer(b) {
      await sleep(500);
      if (!/^https?:\/\//.test(b.url)) throw new ApiError(400, "URL must start with http:// or https://");
      const a: ArrServer = { id: arr.length + 1, kind: b.kind, name: b.name, url: b.url, api_key_hint: "••••" + b.api_key.slice(-4), is_4k: !!b.is_4k, default_profile: b.default_profile ?? null, default_root: b.default_root ?? null };
      arr.push(a);
      return a;
    },
    async updateArrServer(aid, b) {
      await latency();
      const a = need(arr.find((x) => x.id === aid), "Server");
      const patch = b as Record<string, unknown>;
      for (const k in patch) if (patch[k] != null && k !== "api_key") (a as unknown as Record<string, unknown>)[k] = patch[k];
      return { ...a };
    },
    async deleteArrServer(aid) {
      const i = arr.findIndex((x) => x.id === aid);
      if (i >= 0) arr.splice(i, 1);
    },
    async arrProfiles(aid) {
      await sleep(600);
      const a = need(arr.find((x) => x.id === aid), "Server");
      if (/fail|bad/.test(a.url)) throw new ApiError(502, "Couldn't reach Radarr: connection refused");
      return {
        quality_profiles: [{ id: 1, name: "Any" }, { id: 4, name: "HD-1080p" }, { id: 5, name: "Ultra-HD" }, { id: 6, name: "HD - 720p/1080p" }],
        root_folders: [{ id: 1, path: a.kind === "sonarr" ? "/media/series" : "/media/films", free_space: 2.4e12 }, { id: 2, path: "/media/4k", free_space: 8.1e11 }],
      };
    },
    downloadClients: async () => (await latency(), dlc.map((d) => ({ ...d }))),
    async createDownloadClient(b) {
      await latency();
      const d: DownloadClient = { id: dlc.length + 1, kind: b.kind, url: b.url, username: b.username ?? null, password_set: !!b.password };
      dlc.push(d);
      return d;
    },
    async deleteDownloadClient(did) {
      const i = dlc.findIndex((x) => x.id === did);
      if (i >= 0) dlc.splice(i, 1);
    },
    notifications: async () => (await latency(), notes.map((n) => ({ ...n }))),
    async createNotification(b) {
      await latency();
      const n: NotificationTarget = { id: notes.length + 1, kind: b.kind, config: b.config, events: b.events ?? [] };
      notes.push(n);
      return n;
    },
    async deleteNotification(nid) {
      const i = notes.findIndex((x) => x.id === nid);
      if (i >= 0) notes.splice(i, 1);
    },
    async testNotification(nid) {
      await sleep(600);
      const n = need(notes.find((x) => x.id === nid), "Target");
      if (n.kind === "webhook") throw new ApiError(502, "Webhook returned HTTP 404");
    },
    sessions: async () => (await latency(), Array.from(playback.values()).map((s) => ({ ...s }))),
    adminDebugReports: async () => (await latency(), debugReports.map((r) => r.summary)),
    async adminDebugReport(code) {
      await latency();
      return need(debugReports.find((r) => r.summary.code === code.toUpperCase()), "Report") as unknown as Record<string, unknown>;
    },
    async killSession(sid) {
      await latency();
      playback.delete(sid);
    },
    async trickplaySettings() { return trickplaySettings; },
    async setTrickplaySettings(settings) {
      trickplaySettings = settings;
      return settings;
    },
    async hwaccel() {
      await latency();
      return {
        selected: { type: "vaapi", device: "/dev/dri/renderD128", low_power: { h264: true, hevc: true }, opencl: true },
        available: [{ type: "vaapi", device: "/dev/dri/renderD128", low_power: { h264: true, hevc: true }, opencl: true }, { type: "qsv", device: "/dev/dri/renderD128" }, { type: "software" }],
        degraded: ["AV1 encode not supported by this GPU"],
        ffmpeg_hwaccels: ["vaapi", "qsv", "drm", "opencl", "vulkan"],
        notes: ["Intel UHD Graphics 770 (iHD driver 24.1)", "HDR → SDR tone mapping via tonemap_vaapi"],
      };
    },
  };
  return api;
}
