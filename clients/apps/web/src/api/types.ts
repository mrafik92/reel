/**
 * Wire types, generated from `server/openapi.json` (`bun run gen:api` in apps/web).
 */
import type { components } from "./openapi";

type S = components["schemas"];

export type Me = S["Me"];
export type Role = S["RoleDto"];
export type Limits = S["LimitsDto"];
export type LoginResponse = S["LoginResponse"];
export type SetupStatus = S["SetupStatus"];
export type InviteInfo = S["InviteInfoDto"];

export type MediaType = S["MediaTypeDto"];
export type DiscoverCard = S["DiscoverCardDto"];
export type DiscoverPage = S["DiscoverPageDto"];
export type DiscoverDetail = S["DiscoverDetailDto"];
export type DiscoverList = "trending" | "popular" | "upcoming";
export type DiscoverLane = S["DiscoverLaneDto"];
export type DiscoverLanes = S["DiscoverLanesDto"];
export type LaneSource = S["LaneSource"];
export type RequestDto = S["RequestDto"];
export type RequestState = S["RequestState"];
export type ProgressDto = S["ProgressDto"];
export type CreateRequest = S["CreateRequestBody"];

export type Quality = S["Quality"];
export type QualityOption = S["QualityOption"];
export type VariantOption = S["VariantOption"];
export type DecideRequest = S["DecideRequest"];
export type DecideResponse = S["DecideResponse"];
export type DeviceProfileWire = S["DeviceProfile"];
export type PlaybackMode = S["PlaybackMode"];
export type PlaybackDecision = S["PlaybackDecision"];
export type SubtitleOption = S["SubtitleOption"];

export type UserDto = S["UserDto"];
export type CreateUser = S["CreateUserBody"];
export type PatchUser = S["PatchUserBody"];
export type InviteDto = S["InviteDto"];
export type CreateInvite = S["CreateInviteBody"];
export type AllowedEmailDto = S["AllowedEmailDto"];
export type CreateAllowedEmail = S["CreateAllowedEmailBody"];
export type PatchAllowedEmail = S["PatchAllowedEmailBody"];
export type ArrServer = S["ArrServerDto"];
export type CreateArrServer = S["CreateArrServer"];
export type UpdateArrServer = S["UpdateArrServer"];
export type ArrProfiles = S["ArrProfiles"];
export type DownloadClient = S["DownloadClientDto"];
export type CreateDownloadClient = S["CreateDownloadClient"];
export type NotificationTarget = S["NotificationDto"];
export type CreateNotification = S["CreateNotification"];
export type AdminSession = S["AdminSession"];
export type HwAccelStatus = S["HwAccelStatus"];
// Stream debugging (#450)
export type SessionDebug = S["SessionDebug"];
export type VariantDebug = S["VariantDebug"];
export type PipelineStep = S["PipelineStep"];
export type DebugEvent = S["DebugEvent"];
export type SourceDebug = S["SourceDebug"];
export type SourceVideo = S["SourceVideo"];
export type DebugReportSummary = S["DebugReportSummary"];
export type SavedDebugReport = S["SavedDebugReport"];
export type HwAccel = S["HwAccel"];
export type CreateLibrary = S["CreateLibrary"];
export type SessionDto = S["SessionDto"];

// ---------------------------------------------------------------------------
// People, reviews, downloads (server round 4).

export type CastCredit = S["CastMember"];
/** Discover detail; `cast` entries without `person_tmdb_id` are local (.nfo) only. */
export type DiscoverDetailWithCast = DiscoverDetail;
/** Discover card shape (incl. `library_item_id`) + role. `role`: "cast" | "crew". */
export type PersonCredit = S["PersonCreditDto"];
export type PersonDetail = S["PersonDto"];

/** Known values; the wire type is a plain string, so UI code keeps a default branch. */
export type RatingSource = "imdb" | "rotten_tomatoes" | "metacritic" | "tmdb";
export type ReviewSource = "tmdb" | "trakt";
export type LinkSource = "imdb" | "rotten_tomatoes" | "letterboxd" | "tmdb" | "trakt";
export type Rating = S["RatingDto"];
/** `created_at` is ISO-8601; `avatar_url` only for TMDB-hosted avatars (else initials). */
export type Review = S["ReviewDto"];
export type ReviewLink = S["ReviewLinkDto"];
export type Reviews = S["ReviewsDto"];

/** queued | downloading | stalled | importing | failed (typed as RequestState on the wire). */
export type DownloadState = RequestState;
/** One Radarr/Sonarr queue entry; `id` is `"{arr_server_id}:{queue_id}"`. */
export type DownloadItem = S["DownloadDto"];
/** Pushed on change, plus a final `items: []` when the queue drains. */
export interface DownloadsEvent {
  type: "downloads";
  items: DownloadItem[];
}

// ---------------------------------------------------------------------------
// Browse / picker / unified search (server round 5).

export type GenreCount = S["GenreCount"];
export type LaneKind = S["LaneKind"];
/** `see_all` only where meaningful; `query` is a query string for `/libraries/{id}/items`. */
export type BrowseLane = S["Lane"];
/** Only people with a TMDB id are returned. */
export type PersonHit = S["PersonHit"];
export type SearchAll = S["SearchAll"];

/** Filters shared by `/libraries/{id}/items` and `/pick` (invalid values → 400). */
export interface LibraryFilters {
  /** AND-combined. */
  genre?: string[];
  year_from?: number;
  year_to?: number;
  min_rating?: number;
  max_runtime_min?: number;
  unwatched?: boolean;
}

// ---- second factor (#146) ----------------------------------------------------------------------
/** `POST /auth/login` answers with this (202) when the account has a second factor. */
export interface MfaChallenge {
  mfa_token: string;
  methods: string[];
  expires_in_s: number;
}
export interface MfaLogin {
  mfa_token: string;
  code?: string;
  recovery_code?: string;
  passkey?: unknown;
}
export interface PasskeyInfo {
  id: number;
  name: string;
  created_at: number;
  last_used_at?: number | null;
}
export interface AccountSecurity {
  totp: boolean;
  passkeys: PasskeyInfo[];
  recovery_codes_left: number;
  passkeys_available: boolean;
  must_enroll: boolean;
}
export interface TotpEnrollment {
  secret: string;
  otpauth_uri: string;
}
export interface RecoveryCodes {
  recovery_codes?: string[] | null;
}
export interface DeviceSession {
  id: number;
  device_id?: string | null;
  device_name?: string | null;
  client?: string | null;
  ip?: string | null;
  last_seen: number;
  expires_at?: number | null;
  current: boolean;
}

// ---- TV sign-in by code (#147) ------------------------------------------------------------------
export interface DevicePairing {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in_s: number;
  interval_s: number;
}
export interface DeviceLinkInfo {
  device_name?: string | null;
  client?: string | null;
  ip?: string | null;
  expires_in_s: number;
}

// ---- provider sign-in (#149) --------------------------------------------------------------------
export interface OidcProviderPublic {
  slug: string;
  name: string;
}
export interface OidcProviderAdmin extends OidcProviderPublic {
  id: number;
  issuer: string;
  client_id: string;
  secret_set: boolean;
  enabled: boolean;
  /** A sign-in without an `email_verified` claim counts as verified for the allowed-email list (#502). */
  trusts_email: boolean;
  redirect_uri?: string | null;
}
export interface CreateOidcProvider {
  preset: string;
  name?: string;
  issuer?: string;
  client_id: string;
  client_secret: string;
}
export interface PatchOidcProvider {
  name?: string;
  client_id?: string;
  client_secret?: string;
  enabled?: boolean;
  trusts_email?: boolean;
}
export interface LinkedIdentity {
  id: number;
  provider: string;
  label?: string | null;
  created_at: number;
  last_used_at?: number | null;
}

// ---- passwordless sign-in (#287) ----------------------------------------------------------------
export interface LoginOptions {
  providers: OidcProviderPublic[];
  /** Some account still signs in with a password, or no provider is configured. */
  password_login: boolean;
  /** Emergency passkey sign-in is available from this address (LAN or Tailscale). */
  passkey_login: boolean;
}

export type TrickplayIndex = S["TrickplayIndex"];
export type TrickplaySettings = S["TrickplaySettings"];

/** "Report a problem" (#144). */
export type ReportReason = S["ReportReason"];
export type ReportStatus = S["ReportStatus"];
export type ReportDto = S["ReportDto"];
export type CreateReport = S["CreateReport"];
export type ReportCreated = S["ReportCreated"];

// Watch together (#376)
export type InvitablePerson = S["InvitablePerson"];
export type CreateRoom = S["CreateRoom"];
export type JoinRoom = S["JoinRoom"];
export type RoomJoined = S["RoomJoined"];
export type RoomInfo = S["RoomInfo"];
export type RoomView = S["RoomView"];
/** A room you host, joined or are invited to (`GET /watch/rooms`, #417). */
export type RoomSummary = S["RoomSummary"];
export type RoomRelation = S["RoomRelation"];
export type RoomPerson = S["RoomPerson"];
/** The `watch_invite` event on `/events` (#386): only the invited user receives it. */
export type WatchInviteEvent = Extract<S["ServerEvent"], { type: "watch_invite" }>;
