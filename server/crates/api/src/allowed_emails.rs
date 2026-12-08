//! Admin: the allowed-email list for provider sign-in (#502). A listed email that a provider
//! vouches for gets an account on its first sign-in, with no invite.

use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use reel_auth::{AllowedEmail, AllowedEmailPatch, LibraryAccess, Limits};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

use crate::{
    AppState,
    auth::{AdminUser, LimitsDto, PermissionsDto},
    error::{ApiResult, ErrorBody},
};

#[derive(Debug, Serialize, ToSchema)]
pub struct AllowedEmailDto {
    pub id: i64,
    pub email: String,
    pub created_at: i64,
    /// Libraries of the account this entry makes (empty: none, unless `all_libraries`).
    pub library_ids: Vec<i64>,
    pub all_libraries: bool,
    pub limits: LimitsDto,
    pub permissions: PermissionsDto,
    /// The account made from this entry, once the person has signed in.
    pub user_id: Option<i64>,
    pub username: Option<String>,
    /// Providers that account signs in with.
    pub providers: Vec<String>,
    /// Its last provider sign-in.
    pub last_used_at: Option<i64>,
}

impl From<AllowedEmail> for AllowedEmailDto {
    fn from(e: AllowedEmail) -> Self {
        Self {
            id: e.id,
            email: e.email,
            created_at: e.created_at,
            library_ids: e.library_ids,
            all_libraries: e.all_libraries,
            limits: e.limits.into(),
            permissions: e.perms.into(),
            user_id: e.user_id,
            username: e.username,
            providers: e.providers,
            last_used_at: e.last_used_at,
        }
    }
}

/// The allowed-email list, by email.
#[utoipa::path(get, path = "/admin/allowed-emails", responses((status = 200, body = Vec<AllowedEmailDto>)))]
pub async fn list(
    State(st): State<AppState>,
    _a: AdminUser,
) -> ApiResult<Json<Vec<AllowedEmailDto>>> {
    Ok(Json(
        st.auth
            .list_allowed_emails()
            .await?
            .into_iter()
            .map(Into::into)
            .collect(),
    ))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateAllowedEmailBody {
    pub email: String,
    /// Libraries of the account this entry makes (empty: none, unless `all_libraries`).
    #[serde(default)]
    pub library_ids: Vec<i64>,
    #[serde(default)]
    pub all_libraries: bool,
    /// Default: the same limits as an invite.
    pub limits: Option<LimitsDto>,
    /// Default: none, as for an invite.
    pub permissions: Option<PermissionsDto>,
}

/// Add an email to the list.
#[utoipa::path(
    post,
    path = "/admin/allowed-emails",
    request_body = CreateAllowedEmailBody,
    responses((status = 201, body = AllowedEmailDto), (status = 400, body = ErrorBody), (status = 409, body = ErrorBody))
)]
pub async fn create(
    State(st): State<AppState>,
    AdminUser(a): AdminUser,
    Json(b): Json<CreateAllowedEmailBody>,
) -> ApiResult<(StatusCode, Json<AllowedEmailDto>)> {
    let e = st
        .auth
        .add_allowed_email(
            a.id(),
            &b.email,
            LibraryAccess::new(b.all_libraries, b.library_ids),
            b.limits
                .map(Into::into)
                .unwrap_or_else(Limits::invite_default),
            b.permissions.map(Into::into).unwrap_or_default(),
        )
        .await?;
    st.audit(
        &a.user,
        "allowed_email_add",
        Some(e.id.to_string()),
        json!({"all_libraries": e.all_libraries, "library_ids": e.library_ids}),
    )
    .await;
    Ok((StatusCode::CREATED, Json(e.into())))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PatchAllowedEmailBody {
    pub library_ids: Option<Vec<i64>>,
    pub all_libraries: Option<bool>,
    pub limits: Option<LimitsDto>,
    pub permissions: Option<PermissionsDto>,
}

/// Change what the account made from an entry gets. An account that already exists keeps its
/// settings; change those under Users.
#[utoipa::path(
    patch,
    path = "/admin/allowed-emails/{id}",
    params(("id" = i64, Path, description = "Entry id")),
    request_body = PatchAllowedEmailBody,
    responses((status = 200, body = AllowedEmailDto), (status = 400, body = ErrorBody), (status = 404, body = ErrorBody))
)]
pub async fn patch(
    State(st): State<AppState>,
    AdminUser(a): AdminUser,
    Path(id): Path<i64>,
    Json(b): Json<PatchAllowedEmailBody>,
) -> ApiResult<Json<AllowedEmailDto>> {
    let access = match (b.all_libraries, b.library_ids) {
        (Some(true), _) => Some(LibraryAccess::All),
        (_, Some(ids)) => Some(LibraryAccess::Only(ids)),
        (Some(false), None) => Some(LibraryAccess::Only(Vec::new())),
        (None, None) => None,
    };
    let e = st
        .auth
        .update_allowed_email(
            id,
            AllowedEmailPatch {
                access,
                limits: b.limits.map(Into::into),
                perms: b.permissions.map(Into::into),
            },
        )
        .await?;
    st.audit(
        &a.user,
        "allowed_email_update",
        Some(id.to_string()),
        Value::Null,
    )
    .await;
    Ok(Json(e.into()))
}

/// Take an email off the list. The account made from it is signed out on every device and can't
/// sign in until the email is listed again; the account and its history stay.
#[utoipa::path(
    delete,
    path = "/admin/allowed-emails/{id}",
    params(("id" = i64, Path, description = "Entry id")),
    responses((status = 204, description = "Removed"), (status = 404, body = ErrorBody))
)]
pub async fn remove(
    State(st): State<AppState>,
    AdminUser(a): AdminUser,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    let signed_out = st.auth.remove_allowed_email(id).await?;
    st.audit(
        &a.user,
        "allowed_email_remove",
        Some(id.to_string()),
        json!({"signed_out_user": signed_out}),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}
