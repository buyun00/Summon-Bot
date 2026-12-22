use std::{
    convert::Infallible,
    io,
    net::TcpListener,
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full};
use hyper::{
    body::{Bytes, Incoming},
    header::{self, HeaderValue},
    server::conn::http1,
    service::service_fn,
    Method, Request, Response, StatusCode,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use percent_encoding::percent_decode_str;
use socket2::{Domain, Socket, Type};
use subtle::ConstantTimeEq;
use tauri::{Assets, Url, Wry};

use crate::{hub, updates::Updater};

const ADDRESS: &str = "127.0.0.1:43871";
pub const ORIGIN: &str = "http://127.0.0.1:43871";
pub const COOKIE_NAME: &str = "summon_lite_window";
const CANVAS_FRAME_PATH: &str = "/__canvas_frame";

pub type Body = UnsyncBoxBody<Bytes, hyper::Error>;
pub type Reply = Response<Body>;

pub fn random_key() -> Result<String, &'static str> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "无法创建 Lite 窗口授权。")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn local(url: &Url) -> bool {
    url.username().is_empty()
        && url.password().is_none()
        && url.origin().ascii_serialization() == ORIGIN
}

pub fn allow_navigation(url: &Url) -> bool {
    // WKWebView also sends subframe navigations through the window policy.
    // The bridge separately checks the bootstrap request's method and destination.
    url.as_str() == "about:blank"
        || (local(url)
            && url.query().is_none()
            && (url.path() == "/"
                || (url.path() == CANVAS_FRAME_PATH && url.fragment().is_none())))
}

pub fn bind() -> io::Result<TcpListener> {
    let socket = Socket::new(Domain::IPV4, Type::STREAM, None)?;
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawSocket;
        use windows_sys::Win32::Networking::WinSock::{
            setsockopt, SOCKET, SOCKET_ERROR, SOL_SOCKET, SO_EXCLUSIVEADDRUSE,
        };
        // Windows otherwise lets another process bind with SO_REUSEADDR.
        let yes = 1i32.to_ne_bytes();
        let result = unsafe {
            setsockopt(
                socket.as_raw_socket() as SOCKET,
                SOL_SOCKET,
                SO_EXCLUSIVEADDRUSE,
                yes.as_ptr(),
                yes.len() as i32,
            )
        };
        if result == SOCKET_ERROR {
            return Err(io::Error::last_os_error());
        }
    }
    socket.bind(&ADDRESS.parse::<std::net::SocketAddr>().unwrap().into())?;
    socket.listen(128)?;
    socket.set_nonblocking(true)?;
    Ok(socket.into())
}

pub fn full(data: impl Into<Bytes>) -> Body {
    Full::new(data.into())
        .map_err(|never| match never {})
        .boxed_unsync()
}

pub fn error(status: StatusCode, code: &str, message: &str) -> Reply {
    let json = serde_json::json!({ "code": code, "error": message });
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .body(full(json.to_string()))
        .unwrap()
}

pub struct Bridge {
    assets: Box<dyn Assets<Wry>>,
    bootstrap: Mutex<Option<String>>,
    secret: String,
    hub: hub::Hub,
    updater: Arc<Updater>,
}

impl Bridge {
    pub fn new(assets: Box<dyn Assets<Wry>>, bootstrap: String, updater: Arc<Updater>) -> Result<Self, &'static str> {
        if !assets.iter().any(|(name, _)| name == "/index.html") {
            return Err("安装包缺少 Lite 前端。");
        }
        Ok(Self {
            assets,
            bootstrap: Mutex::new(Some(bootstrap)),
            secret: random_key()?,
            hub: hub::Hub::new()?,
            updater,
        })
    }

    pub async fn serve(self, listener: Arc<tokio::net::TcpListener>) {
        let bridge = Arc::new(self);
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            };
            let bridge = bridge.clone();
            tokio::spawn(async move {
                let service = service_fn(|request| async {
                    Ok::<_, Infallible>(bridge.handle(request).await)
                });
                // Half-close is disabled so a disconnected tab also drops a pending hub request.
                let _ = http1::Builder::new()
                    .timer(TokioTimer::new())
                    .header_read_timeout(Duration::from_secs(10))
                    .half_close(false)
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            });
        }
    }

    fn authorized(&self, request: &Request<Incoming>) -> bool {
        let headers = request.headers();
        let uri = request.uri();
        if uri.scheme().is_some()
            || uri.authority().is_some()
            || headers.get_all(header::HOST).iter().count() != 1
            || headers[header::HOST] != ADDRESS
            || headers.contains_key(header::UPGRADE)
        {
            return false;
        }
        if headers.get_all(header::ORIGIN).iter().any(|v| v != ORIGIN)
            || (!matches!(*request.method(), Method::GET | Method::HEAD)
                && !headers.contains_key(header::ORIGIN))
            || headers
                .get("sec-fetch-site")
                .is_some_and(|v| v != "same-origin" && v != "none")
        {
            return false;
        }
        headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|value| value.split(';'))
            .filter_map(|pair| pair.trim().split_once('='))
            .filter(|(name, _)| *name == COOKIE_NAME)
            .any(|(_, value)| {
                let matches = |key: &str| bool::from(value.as_bytes().ct_eq(key.as_bytes()));
                // Only a single GET of the exact entry point can exchange the native bootstrap.
                matches(&self.secret)
                    || (request.method() == Method::GET
                        && uri.path() == "/"
                        && uri.query().is_none()
                        && self
                            .bootstrap
                            .lock()
                            .unwrap()
                            .take_if(|key| matches(key))
                            .is_some())
            })
    }

    async fn handle(&self, request: Request<Incoming>) -> Reply {
        let path = request.uri().path();
        let mut reply = if is_canvas_frame_request(&request) {
            self.canvas_frame()
        } else if !self.authorized(&request) {
            error(StatusCode::FORBIDDEN, "forbidden", "仅允许 Lite 窗口访问")
        } else if !valid_path(path) {
            error(StatusCode::BAD_REQUEST, "invalid_path", "路径无效")
        } else if path == "/lite/open-link" {
            open_message_link(&request).await
        } else if path.starts_with("/lite/update/") {
            // All operations, including status, require the exchanged window session,
            // an explicit same-origin fetch, and an empty body. Never proxy this namespace.
            let headers = request.headers();
            if request.method() != Method::POST
                || request.uri().query().is_some()
                || headers.get_all(header::ORIGIN).iter().count() != 1
                || headers.get("sec-fetch-site").is_some_and(|v| v != "same-origin")
                || headers.get_all("x-summon-lite-update").iter().count() != 1
                || headers["x-summon-lite-update"] != "1"
                || headers.contains_key(header::TRANSFER_ENCODING)
                || !hyper::body::Body::is_end_stream(request.body())
            {
                error(StatusCode::FORBIDDEN, "forbidden", "仅允许 Lite 窗口直接操作本机更新")
            } else {
                self.updater.handle(path)
            }
        } else if path.starts_with("/hub/") || path.starts_with("/nodes/") {
            self.hub.forward(request).await
        } else if matches!(*request.method(), Method::GET | Method::HEAD) {
            self.asset(path)
                .unwrap_or_else(|| error(StatusCode::NOT_FOUND, "not_found", "资源不存在"))
        } else {
            error(StatusCode::NOT_FOUND, "not_found", "路径不存在")
        };
        let headers = reply.headers_mut();
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store, no-transform"),
        );
        headers.insert(
            "x-content-type-options",
            HeaderValue::from_static("nosniff"),
        );
        headers
            .entry("x-frame-options")
            .or_insert(HeaderValue::from_static("DENY"));
        headers.insert("referrer-policy", HeaderValue::from_static("same-origin"));
        headers.insert(
            "cross-origin-resource-policy",
            HeaderValue::from_static("same-origin"),
        );
        headers.entry("content-security-policy").or_insert(HeaderValue::from_static(
            "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        ));
        reply
    }

    fn asset(&self, path: &str) -> Option<Reply> {
        if path == "/" {
            let bytes = self.assets.get(&"index.html".into())?;
            let nonce = random_key().ok()?;
            // Only the trusted embedded index gets an executable document policy.
            let index = std::str::from_utf8(&bytes)
                .ok()?
                .replace("<script>", &format!(r#"<script nonce="{nonce}">"#));
            let policy = format!(
                "default-src 'none'; script-src 'self' 'nonce-{nonce}'; script-src-attr 'none'; \
                 style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; \
                 font-src 'self' data:; connect-src 'self'; worker-src 'none'; frame-src 'self'; \
                 frame-ancestors 'none'; form-action 'none'; object-src 'none'; base-uri 'none'"
            );
            // Replace the one-use native value with a host-only session cookie before
            // any script runs. The upstream is never allowed to supply Set-Cookie.
            let mut cookie = HeaderValue::from_str(&format!(
                "{COOKIE_NAME}={}; Path=/; HttpOnly; SameSite=Strict",
                self.secret
            ))
            .ok()?;
            cookie.set_sensitive(true);
            return Response::builder()
                .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
                .header(header::SET_COOKIE, cookie)
                .header("content-security-policy", policy)
                .body(full(index))
                .ok();
        }
        if path.starts_with("/api/") || path.contains('%') {
            return None;
        }
        let mime = match path.rsplit_once('.')?.1 {
            "js" | "mjs" => "text/javascript; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            "woff2" => "font/woff2",
            "txt" => "text/plain; charset=utf-8",
            _ => return None,
        };
        let bytes = self.assets.get(&path.into())?;
        Response::builder()
            .header(header::CONTENT_TYPE, mime)
            .body(full(bytes.into_owned()))
            .ok()
    }

    fn canvas_frame(&self) -> Reply {
        const CANVAS_FRAME_HTML: &str = "<!doctype html><html><head><meta charset=\"utf-8\"></head><body><script>\
if(window.parent!==window){\
window.addEventListener('message',function onBoot(ev){\
if(ev.origin!=='http://127.0.0.1:43871'||ev.source!==window.parent)return;\
if(!ev.data||typeof ev.data.summonCanvasHtml!=='string')return;\
window.removeEventListener('message',onBoot);\
document.open();document.write(ev.data.summonCanvasHtml);document.close();\
});\
window.parent.postMessage({summonCanvasFrameReady:true},'http://127.0.0.1:43871');\
}\
</script></body></html>";
        const CANVAS_FRAME_CSP: &str = "sandbox allow-scripts; default-src 'none'; \
script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline' blob:; \
img-src data: blob:; media-src blob:; font-src data: blob:; connect-src 'none'; \
form-action 'none'; frame-ancestors 'self'";
        Response::builder()
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header("x-frame-options", "SAMEORIGIN")
            .header("content-security-policy", CANVAS_FRAME_CSP)
            .body(full(CANVAS_FRAME_HTML))
            .unwrap()
    }
}

// Sandboxed iframes without allow-same-origin have an opaque origin, so WebView2 / WKWebView
// omit SameSite=Strict session cookies when loading /__canvas_frame. This route only serves
// an inert static bootstrap locked down by sandbox CSP and frame-ancestors 'self'.
fn is_canvas_frame_request(request: &Request<Incoming>) -> bool {
    let headers = request.headers();
    let uri = request.uri();
    *request.method() == Method::GET
        && uri.scheme().is_none()
        && uri.authority().is_none()
        && uri.path() == CANVAS_FRAME_PATH
        && uri.query().is_none()
        && headers.get_all(header::HOST).iter().count() == 1
        && headers[header::HOST] == ADDRESS
        && !headers.contains_key(header::UPGRADE)
        && headers.get_all(header::ORIGIN).iter().all(|v| v == ORIGIN)
        && headers
            .get("sec-fetch-dest")
            .map_or(true, |v| v == "iframe")
        && headers
            .get("sec-fetch-mode")
            .map_or(true, |v| v == "navigate")
}

async fn open_message_link(request: &Request<Incoming>) -> Reply {
    // authorized() already requires the window cookie and matching Origin.
    // No proxy, WebView navigation, arbitrary scheme or file path is involved.
    let headers = request.headers();
    if request.method() != Method::POST
        || request.uri().query().is_some()
        || headers.get_all(header::ORIGIN).iter().count() != 1
        || headers.get("sec-fetch-site").is_some_and(|v| v != "same-origin")
        || headers.get_all("x-summon-lite-link").iter().count() != 1
        || headers.contains_key(header::TRANSFER_ENCODING)
        || !hyper::body::Body::is_end_stream(request.body())
    {
        return error(StatusCode::FORBIDDEN, "forbidden", "仅允许 Lite 窗口打开链接");
    }
    let url = headers["x-summon-lite-link"]
        .to_str()
        .ok()
        .and_then(|s| Url::parse(s).ok())
        .filter(|url| {
            matches!(url.scheme(), "https" | "http")
                && url.username().is_empty()
                && url.password().is_none()
                && url.host_str().is_some_and(|host| {
                    !matches!(host, "localhost" | "[::1]") && !host.starts_with("127.")
                })
        });
    let Some(url) = url else {
        return error(StatusCode::BAD_REQUEST, "invalid_link", "无法打开此链接");
    };
    match tokio::task::spawn_blocking(move || open::that_detached(url.as_str())).await {
        Ok(Ok(())) => Response::builder().status(StatusCode::NO_CONTENT).body(full("")).unwrap(),
        _ => error(StatusCode::BAD_GATEWAY, "open_failed", "无法启动系统浏览器"),
    }
}

fn valid_path(path: &str) -> bool {
    path == "/"
        || path.strip_prefix('/').is_some_and(|tail| {
            tail.split('/').all(|part| {
                percent_decode_str(part).decode_utf8().is_ok_and(|v| {
                    !matches!(v.as_ref(), "" | "." | "..")
                        && !v.contains(['/', '\\'])
                        && !v.chars().any(char::is_control)
                })
            })
        })
}
