use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use futures_util::{StreamExt, TryStreamExt};
use http_body_util::{BodyExt, Limited, StreamBody};
use hyper::{
    body::{Bytes, Frame, Incoming},
    header::{self, HeaderMap, HeaderValue},
    Method, Request, Response, StatusCode, Uri,
};
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::{
    client::legacy::{connect::HttpConnector, Client},
    rt::{TokioExecutor, TokioTimer},
};
use percent_encoding::percent_decode_str;
use serde_json::Value;
use tokio::time::timeout;

use crate::{
    bridge::{error, full, Body, Reply},
    language::LanguageStore,
    session::{Session, Ticket},
};

const MAINLAND: &str = "cn.summon.jiayan.ink";
const GLOBAL: &str = "global.summon.jiayan.ink";
const REQUEST_HEADERS: &[&str] = &[
    "accept",
    "content-type",
    "content-length",
    "content-disposition",
    "content-range",
    "range",
    "if-range",
    "if-none-match",
    "if-modified-since",
    "last-event-id",
    "x-summon-protocol",
    "x-summon-client-id",
    "x-attachment-name",
];
const RESPONSE_HEADERS: &[&str] = &[
    "content-type",
    "content-length",
    "content-range",
    "content-disposition",
    "accept-ranges",
    "content-encoding",
    "etag",
    "last-modified",
    "retry-after",
    "x-summon-protocol",
    "x-summon-revision",
];

fn node_api(path: &str) -> Option<&str> {
    let (id, api) = path.strip_prefix("/nodes/")?.split_once("/api/")?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return None;
    }
    Some(api)
}

pub fn is_file(path: &str) -> bool {
    let Some(api) = node_api(path) else {
        return false;
    };
    let mut parts = api.split('/');
    matches!(
        (parts.next(), parts.next(), parts.next(), parts.next()),
        (
            Some("attachments"),
            Some(_),
            None | Some("preview" | "view"),
            None
        ) | (Some("files"), Some(_), Some("download"), None)
            | (Some("workspaces"), Some(_), Some("file"), None)
    )
}

fn allowed(path: &str, method: &Method) -> bool {
    node_api(path).is_some()
        || matches!(
            path,
            "/hub/health"
                | "/hub/events"
                | "/hub/auth/me"
                | "/hub/auth/profile"
                | "/hub/auth/avatar"
                | "/hub/auth/login"
                | "/hub/auth/register"
                | "/hub/auth/password"
                | "/hub/auth/logout"
                | "/hub/nodes"
                | "/hub/devices"
        )
        || (path.starts_with("/hub/nodes/") && matches!(*method, Method::PATCH | Method::DELETE))
        || path.starts_with("/hub/devices/")
        || path.starts_with("/hub/admin/")
}

fn select_headers(input: &HeaderMap, names: &[&'static str]) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for &name in names {
        if let Some(value) = input.get(name) {
            headers.insert(name, value.clone());
        }
    }
    headers
}

pub struct Hub {
    client: Client<HttpsConnector<HttpConnector>, Body>,
    session: Mutex<Session>,
    language: Arc<LanguageStore>,
}

impl Hub {
    pub fn new(language: Arc<LanguageStore>) -> Result<Self, &'static str> {
        let https = HttpsConnectorBuilder::new()
            .with_webpki_roots()
            .https_only()
            .enable_http1()
            .build();
        let client = Client::builder(TokioExecutor::new())
            .pool_timer(TokioTimer::new())
            .pool_idle_timeout(Duration::from_secs(30))
            .retry_canceled_requests(false)
            .build(https);
        let session = Session::restore().map_err(|_| "desktop.lite.credential_read_error")?;
        let restored = session.request();
        language.bind_session(restored.credential.as_ref().map(|c| c.id.as_str()), None);
        Ok(Self {
            client,
            session: Mutex::new(session),
            language,
        })
    }

    fn unreachable(&self) -> Reply {
        error(
            StatusCode::BAD_GATEWAY,
            "hub_unreachable",
            &self.language.t("desktop.lite.hub_unreachable"),
        )
    }

    fn expired(&self) -> Reply {
        error(
            StatusCode::CONFLICT,
            "session_changed",
            &self.language.t("desktop.lite.session_changed"),
        )
    }

    fn storage_error(&self) -> Reply {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "credential_store_error",
            &self.language.t("desktop.lite.credential_write_error"),
        )
    }

    fn clear_error(&self) -> Reply {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "credential_store_error",
            &self.language.t("desktop.lite.credential_clear_error"),
        )
    }

    pub async fn forward(&self, request: Request<Incoming>) -> Reply {
        let path = request.uri().path();
        if !allowed(path, request.method()) {
            return error(
                StatusCode::NOT_FOUND,
                "not_found",
                &self.language.t("desktop.lite.route_not_found"),
            );
        }
        let method = request.method();
        if !matches!(
            *method,
            Method::GET
                | Method::HEAD
                | Method::POST
                | Method::PUT
                | Method::PATCH
                | Method::DELETE
        ) {
            return error(
                StatusCode::METHOD_NOT_ALLOWED,
                "method_not_allowed",
                &self.language.t("desktop.lite.method_not_allowed"),
            );
        }
        let dest = request
            .headers()
            .get("sec-fetch-dest")
            .and_then(|v| v.to_str().ok());
        let file_navigation = dest == Some("document") && method == Method::GET && is_file(path);
        if !file_navigation
            && !matches!(
                dest,
                None | Some("empty" | "image" | "video" | "audio" | "track")
            )
        {
            return error(
                StatusCode::FORBIDDEN,
                "forbidden",
                &self.language.t("desktop.lite.unsupported_dest"),
            );
        }

        // Reserve the login generation before reading a single byte from the page.
        let login =
            method == Method::POST && matches!(path, "/hub/auth/login" | "/hub/auth/register");
        let logout = method == Method::POST && path == "/hub/auth/logout";
        let ticket = {
            let mut state = self.session.lock().unwrap();
            if login {
                state.begin_login()
            } else if logout {
                match state.logout() {
                    Ok(ticket) => {
                        self.language.bind_session(None, None);
                        ticket
                    }
                    Err(()) => return self.clear_error(),
                }
            } else {
                state.request()
            }
        };
        if !login && !logout && ticket.credential.is_none() && path != "/hub/health" {
            return error(
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                &self.language.t("desktop.lite.sign_in_required"),
            );
        }
        let cancelled = ticket.cancelled.clone();
        let mut reply = if logout && ticket.credential.is_none() {
            Response::builder()
                .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
                .body(scoped_body(full(r#"{"ok":true}"#), &ticket))
                .unwrap()
        } else {
            tokio::select! {
                biased;
                _ = cancelled.cancelled() => return self.expired(),
                result = self.exchange(request, ticket, login, logout, file_navigation) => result,
            }
        };
        if logout {
            if cancelled.is_cancelled() {
                return self.expired();
            }
            // Native-only confirmation. Keep the actual hub status, even when offline.
            reply
                .headers_mut()
                .insert("x-summon-lite-local-cleared", HeaderValue::from_static("1"));
        }
        reply
    }

    async fn login_region(&self, region: &str, invite: &str) -> Option<bool> {
        match region {
            "global" => return Some(true),
            "cn" => return Some(false),
            "auto" => (),
            _ => return None,
        }
        let code = invite.trim().to_ascii_uppercase();
        if code.starts_with("SUMMON-") {
            return Some(code.starts_with("SUMMON-GLOBAL-"));
        }
        let probe = async {
            let req = Request::get("https://summon.jiayan.ink/hub/region")
                .body(full(""))
                .ok()?;
            let response = self.client.request(req).await.ok()?;
            if response.status() != StatusCode::OK {
                return None;
            }
            let data = Limited::new(response.into_body(), 4096)
                .collect()
                .await
                .ok()?;
            let result = serde_json::from_slice::<Value>(&data.to_bytes()).ok()?;
            match result.get("region")?.as_str()? {
                "cn" => Some(false),
                "global" => Some(true),
                _ => None,
            }
        };
        timeout(Duration::from_secs(8), probe).await.ok().flatten()
    }

    async fn exchange(
        &self,
        request: Request<Incoming>,
        ticket: Ticket,
        login: bool,
        logout: bool,
        file_navigation: bool,
    ) -> Reply {
        let (parts, body) = request.into_parts();
        let path = parts.uri.path();
        let mut global = ticket.credential.as_ref().is_some_and(|c| c.global);
        let mut headers = select_headers(&parts.headers, REQUEST_HEADERS);
        headers.insert(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("identity"),
        );
        if let Some(credential) = &ticket.credential {
            headers.insert(header::AUTHORIZATION, credential.bearer.clone());
        }
        let body = if login {
            let Ok(data) = Limited::new(body, 65536).collect().await else {
                return error(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "request_too_large",
                    &self.language.t("desktop.lite.login_too_large"),
                );
            };
            let Ok(Value::Object(mut fields)) = serde_json::from_slice(&data.to_bytes()) else {
                return error(
                    StatusCode::BAD_REQUEST,
                    "invalid_json",
                    &self.language.t("desktop.lite.invalid_json"),
                );
            };
            let region = fields.remove("region");
            let invite = if path == "/hub/auth/register" {
                fields
                    .get("inviteCode")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
            } else {
                ""
            };
            let selected = region.as_ref().and_then(Value::as_str).unwrap_or("auto");
            let Some(resolved) = self.login_region(selected, invite).await else {
                return self.unreachable();
            };
            global = resolved;
            fields.remove("hubUrl");
            fields.insert("clientType".into(), "desktop".into());
            fields.insert("deviceLabel".into(), crate::TITLE.into());
            headers.remove(header::CONTENT_LENGTH);
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            );
            full(Value::Object(fields).to_string())
        } else {
            scoped_body(body, &ticket)
        };
        // Never join a page-supplied URL. Copy only the original origin-form path and query.
        let uri = Uri::builder()
            .scheme("https")
            .authority(if global { GLOBAL } else { MAINLAND })
            .path_and_query(parts.uri.path_and_query().unwrap().clone())
            .build()
            .unwrap();
        let mut outbound = Request::new(body);
        *outbound.uri_mut() = uri;
        *outbound.method_mut() = parts.method.clone();
        *outbound.headers_mut() = headers;

        // This deadline only waits for response headers. Hyper does not follow redirects.
        let wait = if logout {
            8
        } else if path.starts_with("/hub/") {
            30
        } else {
            150
        };
        let Ok(Ok(response)) =
            timeout(Duration::from_secs(wait), self.client.request(outbound)).await
        else {
            return self.unreachable();
        };
        let status = response.status();
        if status.is_redirection() && status != StatusCode::NOT_MODIFIED {
            return error(
                status,
                "hub_redirect",
                &self.language.t("desktop.lite.hub_redirect"),
            );
        }
        let self_delete = parts.method == Method::DELETE
            && ticket
                .credential
                .as_ref()
                .is_some_and(|c| path.strip_prefix("/hub/devices/") == Some(c.id.as_str()));
        let account_json = matches!(
            path,
            "/hub/auth/login"
                | "/hub/auth/register"
                | "/hub/auth/me"
                | "/hub/auth/logout"
                | "/hub/auth/password"
        );
        if parts.method != Method::HEAD
            && (account_json || self_delete || status == StatusCode::UNAUTHORIZED)
        {
            return self
                .account_response(response, ticket, login, logout, self_delete, global)
                .await;
        }
        let mut headers = select_headers(response.headers(), RESPONSE_HEADERS);
        if status.is_success() && parts.method == Method::GET && is_file(path) {
            adapt_media(&parts.headers, &mut headers);
        }
        secure_content(&mut headers, file_navigation);
        let mut reply = Response::new(scoped_body(response.into_body(), &ticket));
        *reply.status_mut() = status;
        *reply.headers_mut() = headers;
        reply
    }

    async fn account_response(
        &self,
        response: Response<Incoming>,
        mut ticket: Ticket,
        login: bool,
        logout: bool,
        self_delete: bool,
        global: bool,
    ) -> Reply {
        let (parts, body) = response.into_parts();
        let status = parts.status;
        let read = Limited::new(body, 256 * 1024).collect();
        let Ok(Ok(bytes)) = timeout(Duration::from_secs(15), read).await else {
            return self.unreachable();
        };
        let Ok(Value::Object(mut data)) = serde_json::from_slice(&bytes.to_bytes()) else {
            let status = if status.is_success() {
                StatusCode::BAD_GATEWAY
            } else {
                status
            };
            return error(
                status,
                "invalid_hub_response",
                &self.language.t("desktop.lite.invalid_hub_session"),
            );
        };
        let mut state = self.session.lock().unwrap();
        if ticket.cancelled.is_cancelled() {
            return self.expired();
        }
        let unauthorized = status == StatusCode::UNAUTHORIZED
            && data.get("code").and_then(Value::as_str) == Some("unauthorized");
        if (unauthorized && !login && !logout) || (self_delete && status.is_success()) {
            if state.invalidate().is_err() {
                return self.clear_error();
            }
            self.language.bind_session(None, None);
            ticket = state.request();
        } else if status.is_success() && !logout {
            // Password changes currently keep the active session. Only replace it if the
            // hub actually returns a token. A wrong current password is invalid_credentials.
            if let Some(token) = data.get("token").and_then(Value::as_str) {
                let id = data
                    .get("session")
                    .and_then(|s| s.get("id"))
                    .and_then(Value::as_str)
                    .or_else(|| ticket.credential.as_ref().map(|c| c.id.as_str()))
                    .unwrap_or_default()
                    .to_owned();
                if state.install(&mut ticket, &id, token, global).is_err() {
                    return self.storage_error();
                }
            } else if login {
                return error(
                    StatusCode::BAD_GATEWAY,
                    "invalid_hub_response",
                    &self.language.t("desktop.lite.missing_hub_token"),
                );
            }
            let user = data
                .get("user")
                .and_then(|u| u.get("id"))
                .and_then(Value::as_str);
            if login || user.is_some() {
                self.language
                    .bind_session(ticket.credential.as_ref().map(|c| c.id.as_str()), user);
            }
        }
        drop(state);
        data.retain(|key, _| {
            matches!(
                key.as_str(),
                "user"
                    | "session"
                    | "mode"
                    | "push"
                    | "maxUploadMb"
                    | "protocolVersion"
                    | "hubVersion"
                    | "ok"
                    | "removed"
                    | "code"
                    | "error"
            )
        });
        if let Some(Value::Object(session)) = data.get_mut("session") {
            session.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "id" | "kind" | "label" | "createdAt" | "lastSeenAt" | "expiresAt"
                )
            });
        }
        if let Some(Value::Object(user)) = data.get_mut("user") {
            user.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "id" | "username"
                        | "displayName"
                        | "role"
                        | "disabled"
                        | "avatarVersion"
                        | "avatarUrl"
                        | "createdAt"
                )
            });
        }
        if let Some(Value::Object(push)) = data.get_mut("push") {
            push.retain(|k, _| matches!(k.as_str(), "configured" | "status"));
        }
        let mut reply = Response::new(scoped_body(full(Value::Object(data).to_string()), &ticket));
        *reply.status_mut() = status;
        reply.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json; charset=utf-8"),
        );
        if let Some(retry) = parts.headers.get(header::RETRY_AFTER) {
            reply
                .headers_mut()
                .insert(header::RETRY_AFTER, retry.clone());
        }
        if ticket.cancelled.is_cancelled() {
            self.expired()
        } else {
            reply
        }
    }
}

// Forward data frames only, with backpressure in both directions. Cancelling the ticket
// also wakes idle EventSources and prevents queued account responses crossing sessions.
fn scoped_body(
    body: impl hyper::body::Body<Data = Bytes, Error = hyper::Error> + Send + 'static,
    ticket: &Ticket,
) -> Body {
    let stream = body
        .into_data_stream()
        .take_until(ticket.cancelled.clone().cancelled_owned())
        .map_ok(Frame::data);
    StreamBody::new(stream).boxed_unsync()
}

// WorkPC sends original files as octet-stream with an RFC 5987 filename. Only adapt
// inert media subresources. Downloads, HEAD, fetch and document requests keep their
// normal disposition and never acquire an executable content type.
fn adapt_media(request: &HeaderMap, headers: &mut HeaderMap) {
    let dest = request.get("sec-fetch-dest").and_then(|v| v.to_str().ok());
    if !matches!(dest, Some("image" | "video" | "audio")) {
        return;
    }
    if !headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v == "application/octet-stream")
    {
        return;
    }
    let Some(name) = headers
        .get(header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            v.split(';')
                .find_map(|p| p.trim().strip_prefix("filename*=UTF-8''"))
        })
    else {
        return;
    };
    let Ok(name) = percent_decode_str(name).decode_utf8() else {
        return;
    };
    let Some((_, ext)) = name.rsplit_once('.') else {
        return;
    };
    let mime = match (dest, ext.to_ascii_lowercase().as_str()) {
        (Some("image"), "jpg" | "jpeg") => "image/jpeg",
        (Some("image"), "png" | "apng") => "image/png",
        (Some("image"), "webp") => "image/webp",
        (Some("image"), "avif") => "image/avif",
        (Some("image"), "gif") => "image/gif",
        (Some("image"), "bmp") => "image/bmp",
        (Some("video"), "mp4" | "m4v") => "video/mp4",
        (Some("video"), "mov") => "video/quicktime",
        (Some("video"), "webm") => "video/webm",
        (Some("audio"), "mp3") => "audio/mpeg",
        (Some("audio"), "m4a") => "audio/mp4",
        (Some("audio"), "ogg") => "audio/ogg",
        (Some("audio"), "flac") => "audio/flac",
        (Some("audio"), "wav") => "audio/wav",
        (Some("audio"), "aac") => "audio/aac",
        _ => return,
    };
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("inline"),
    );
}

fn secure_content(headers: &mut HeaderMap, file_navigation: bool) {
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let inline = matches!(
        mime.as_str(),
        "application/json"
            | "application/x-ndjson"
            | "text/plain"
            | "text/event-stream"
            | "image/png"
            | "image/jpeg"
            | "image/webp"
            | "image/gif"
            | "image/avif"
            | "image/bmp"
            | "image/apng"
    ) || mime.starts_with("video/")
        || mime.starts_with("audio/");
    if !inline {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
    }
    if !inline || file_navigation {
        let disposition = headers
            .get(header::CONTENT_DISPOSITION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split_once(';'))
            .and_then(|(_, parameters)| {
                HeaderValue::from_str(&format!("attachment;{parameters}")).ok()
            })
            .unwrap_or_else(|| HeaderValue::from_static("attachment"));
        headers.insert(header::CONTENT_DISPOSITION, disposition);
    }
}
