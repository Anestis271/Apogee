use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{Mutex, Notify, oneshot};
use tokio_tungstenite::tungstenite::Message;

/// Permanent strict CDP method allowlist (zero `Network.*`, `Debugger.*`, `Fetch.*`, `Input.*`).
const ALLOWED_METHODS: &[&str] = &[
    "Target.getTargets",
    "Target.setDiscoverTargets",
    "Target.attachToTarget",
    "Target.detachFromTarget",
    "Page.addScriptToEvaluateOnNewDocument",
    "Page.removeScriptToEvaluateOnNewDocument",
    "Runtime.evaluate",
    "Browser.getVersion",
];

#[derive(Debug, Error)]
pub enum CdpError {
    #[error("CDP method '{0}' is outside the strict allowlist")]
    DisallowedMethod(String),
    #[error("CDP transport error: {0}")]
    Transport(String),
    #[error("CDP request timed out after {0:?}")]
    Timeout(Duration),
    #[error("CDP remote error: {0}")]
    Remote(String),
    #[error("CDP session closed")]
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetRole {
    /// Main workbench window receiving full `@apogee/kernel` + enabled plugins.
    Primary,
    /// Isolated local sub-panel (`webview` / OOPIF `iframe`, e.g., Swarm UI or artifact pane)
    /// receiving lightweight theme/i18n satellite injection only.
    SubPanel,
}

impl TargetRole {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Primary => "primary",
            Self::SubPanel => "sub-panel",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpTarget {
    #[serde(alias = "targetId")]
    pub id: String,
    #[serde(rename = "type")]
    pub target_type: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub web_socket_debugger_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredTarget {
    pub id: String,
    pub target_type: String,
    pub title: String,
    pub url: String,
    pub role: TargetRole,
    pub web_socket_debugger_url: Option<String>,
}

/// Parsed Chromium/Electron `DevToolsActivePort` endpoint (port + optional browser WS path).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivePortEndpoint {
    pub port: u16,
    pub browser_ws_path: Option<String>,
}

impl ActivePortEndpoint {
    pub fn browser_ws_url(&self) -> Option<String> {
        self.browser_ws_path.as_deref().map(|path| {
            let normalized = if path.starts_with('/') {
                path.to_string()
            } else {
                format!("/{path}")
            };
            format!("ws://127.0.0.1:{}{normalized}", self.port)
        })
    }
}

/// Explicit finite state machine for CDP host attachment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostFsmState {
    Idle,
    Discovering,
    Attached,
    Backoff { attempts: u32 },
}

impl HostFsmState {
    pub fn on_discovered(self) -> Self {
        Self::Attached
    }

    pub fn on_failure(self) -> Self {
        match self {
            Self::Backoff { attempts } => Self::Backoff {
                attempts: attempts.saturating_add(1),
            },
            _ => Self::Backoff { attempts: 1 },
        }
    }

    pub fn next_delay(self) -> Duration {
        match self {
            Self::Idle | Self::Discovering => Duration::from_secs(1),
            Self::Attached => Duration::from_secs(3),
            Self::Backoff { attempts } => {
                let secs = 2u64.saturating_pow(attempts.min(5)).min(30);
                Duration::from_secs(secs)
            }
        }
    }
}

pub fn is_method_allowed(method: &str) -> bool {
    ALLOWED_METHODS.contains(&method)
}

fn is_blocked_scheme(url: &str) -> bool {
    url.is_empty()
        || url.starts_with("devtools://")
        || url.starts_with("chrome://")
        || url.starts_with("chrome-extension://")
        || url.starts_with("about:")
        || url.starts_with("data:")
        || url.starts_with("blob:")
}

fn parse_strict_port(raw: &str) -> Option<u16> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u16>().ok().filter(|&port| port > 0)
}

fn is_strict_loopback_http(url: &str) -> bool {
    let Some(rest) = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
    else {
        return false;
    };
    if rest.is_empty()
        || !rest.bytes().all(|b| b.is_ascii_graphic())
        || rest.contains(['/', '\\', '?', '#', '@'])
    {
        return false;
    }
    let authority = rest;

    let (host, port_part) = if let Some(v6) = authority.strip_prefix('[') {
        let Some((addr, after)) = v6.split_once(']') else {
            return false;
        };
        if addr != "::1" {
            return false;
        }
        match after {
            "" => ("::1", None),
            _ => match after.strip_prefix(':') {
                Some(p) => ("::1", Some(p)),
                None => return false,
            },
        }
    } else if let Some((h, p)) = authority.split_once(':') {
        if p.contains(':') {
            return false;
        }
        (h, Some(p))
    } else {
        (authority, None)
    };

    let host_ok = host == "127.0.0.1" || host == "localhost" || host == "::1";
    if !host_ok {
        return false;
    }
    match port_part {
        None => true,
        Some(p) => parse_strict_port(p).is_some(),
    }
}

fn is_strict_ipv4_loopback_http_with_port(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let Some((host, port_part)) = authority.split_once(':') else {
        return false;
    };
    if host != "127.0.0.1" || port_part.contains(':') {
        return false;
    }
    parse_strict_port(port_part).is_some()
}

fn is_antigravity_workbench_title(title: &str) -> bool {
    let trimmed = title.trim();
    trimmed == "Antigravity" || trimmed.ends_with(" - Antigravity")
}

fn is_local_workbench_url(url: &str) -> bool {
    url.starts_with("vscode-file://") || url.starts_with("app://") || url.starts_with("file://")
}

fn is_allowed_dev_origin(url: &str, dev_host_origin: Option<&str>) -> bool {
    let Some(dev) = dev_host_origin else {
        return false;
    };
    let norm = dev.trim().trim_end_matches('/').to_ascii_lowercase();
    is_strict_loopback_http(&norm) && matches_origin(url, &norm)
}

fn matches_origin(url: &str, origin: &str) -> bool {
    let norm = origin.trim().trim_end_matches('/').to_ascii_lowercase();
    if norm.is_empty() {
        return false;
    }
    match url.strip_prefix(&norm) {
        Some(rest) => {
            rest.is_empty()
                || rest.starts_with('/')
                || rest.starts_with('?')
                || rest.starts_with('#')
        }
        None => false,
    }
}

fn is_local_subpanel_scheme(url: &str) -> bool {
    url.starts_with("vscode-webview://")
        || url.starts_with("webview://")
        || url.starts_with("plugin://")
        || url.starts_with("plugin:")
}

/// Classify a CDP target into `Primary` workbench, `SubPanel` local webview/OOPIF, or ineligible.
///
/// Security invariant: NEVER inject the Apogee loopback session token into external internet
/// origins, arbitrary `http(s)://localhost:*` pages (e.g., Antigravity's built-in Browser previewing
/// third-party local dev servers), or DevTools/extension internals. Loopback HTTP origins are only
/// accepted when explicitly allowlisted via `dev_host_origin` (`APOGEE_DEV_HOST_ORIGIN`), OR for
/// live Antigravity primary workbench `page` windows served on strict IPv4 `http://127.0.0.1:<port>/...`
/// whose window title is `"Antigravity"` or ends with `" - Antigravity"`.
pub fn classify_target_with_dev_origin(
    t: &CdpTarget,
    gateway_origin: Option<&str>,
    dev_host_origin: Option<&str>,
) -> Option<TargetRole> {
    let url = t.url.trim().to_ascii_lowercase();
    if is_blocked_scheme(&url) {
        return None;
    }
    if let Some(origin) = gateway_origin
        && matches_origin(&url, origin)
    {
        return None;
    }

    let trusted_workbench =
        is_local_workbench_url(&url) || is_allowed_dev_origin(&url, dev_host_origin);
    let live_antigravity_page =
        is_strict_ipv4_loopback_http_with_port(&url) && is_antigravity_workbench_title(&t.title);

    match t.target_type.as_str() {
        "page" => {
            if is_local_subpanel_scheme(&url) {
                Some(TargetRole::SubPanel)
            } else if trusted_workbench || live_antigravity_page {
                Some(TargetRole::Primary)
            } else {
                None
            }
        }
        "webview" | "iframe" => {
            if is_local_subpanel_scheme(&url) || trusted_workbench {
                Some(TargetRole::SubPanel)
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn classify_target(t: &CdpTarget, gateway_origin: Option<&str>) -> Option<TargetRole> {
    classify_target_with_dev_origin(t, gateway_origin, None)
}

/// Filter attachable Antigravity pages and local sub-panels exposed with direct WS debugger URLs.
pub fn is_eligible_target(t: &CdpTarget) -> bool {
    t.web_socket_debugger_url.is_some() && classify_target(t, None).is_some()
}

/// Read port + optional browser WebSocket path from Antigravity's `DevToolsActivePort` file.
pub fn read_active_port_endpoint(path: &Path) -> Option<ActivePortEndpoint> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut lines = raw.lines().map(str::trim).filter(|l| !l.is_empty());
    let port = parse_strict_port(lines.next()?)?;
    let browser_ws_path = lines.next().map(ToString::to_string);
    Some(ActivePortEndpoint {
        port,
        browser_ws_path,
    })
}

/// Read ephemeral port from Antigravity's `DevToolsActivePort` file if present.
pub fn read_port_file(path: &Path) -> Option<u16> {
    read_active_port_endpoint(path).map(|ep| ep.port)
}

pub fn discover_active_endpoint() -> Option<ActivePortEndpoint> {
    if let Ok(env_port) = std::env::var("APOGEE_CDP_PORT")
        && let Some(port) = parse_strict_port(env_port.trim())
    {
        return Some(ActivePortEndpoint {
            port,
            browser_ws_path: std::env::var("APOGEE_CDP_BROWSER_PATH").ok(),
        });
    }
    for candidate in apogee_platform::devtools_port_file_candidates() {
        if let Some(ep) = read_active_port_endpoint(&candidate) {
            return Some(ep);
        }
    }
    None
}

pub fn discover_active_port() -> Option<u16> {
    discover_active_endpoint().map(|ep| ep.port)
}

fn parse_content_length(headers: &[u8]) -> Option<usize> {
    let text = std::str::from_utf8(headers).ok()?;
    for line in text.split("\r\n").skip(1) {
        if let Some((name, value)) = line.split_once(':')
            && name.trim().eq_ignore_ascii_case("content-length")
        {
            return value.trim().parse::<usize>().ok();
        }
    }
    None
}

/// Minimal zero-TLS HTTP/1.1 loopback GET to `http://127.0.0.1:<port>/json/list`.
/// Stops reading immediately once `Content-Length` bytes of body are received so Chromium's
/// keep-alive CDP HTTP server never stalls on EOF.
async fn fetch_json_list(port: u16) -> Result<Vec<CdpTarget>, CdpError> {
    let mut stream = tokio::time::timeout(
        Duration::from_secs(2),
        TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    .map_err(|_| CdpError::Timeout(Duration::from_secs(2)))?
    .map_err(|e| CdpError::Transport(e.to_string()))?;

    let req = format!(
        "GET /json/list HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| CdpError::Transport(e.to_string()))?;

    let mut buf = Vec::with_capacity(8192);
    let mut tmp = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut content_length: Option<usize> = None;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);

    loop {
        if let (Some(body_start), Some(len)) = (header_end, content_length)
            && buf.len() >= body_start.saturating_add(len)
        {
            break;
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Err(CdpError::Timeout(Duration::from_secs(3)));
        }
        let remaining = deadline - now;
        let n = tokio::time::timeout(remaining, stream.read(&mut tmp))
            .await
            .map_err(|_| CdpError::Timeout(Duration::from_secs(3)))?
            .map_err(|e| CdpError::Transport(e.to_string()))?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
        if header_end.is_none()
            && let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n")
        {
            content_length = parse_content_length(&buf[..pos]);
            header_end = Some(pos + 4);
        }
    }

    let body_start =
        header_end.ok_or_else(|| CdpError::Transport("malformed HTTP response from CDP".into()))?;
    let body = match content_length {
        Some(len) => {
            let end = body_start.saturating_add(len);
            if buf.len() < end {
                return Err(CdpError::Transport("truncated HTTP response from CDP".into()));
            }
            &buf[body_start..end]
        }
        None => &buf[body_start..],
    };
    serde_json::from_slice(body).map_err(|e| CdpError::Transport(e.to_string()))
}

pub async fn list_raw_targets(port: u16) -> Result<Vec<CdpTarget>, CdpError> {
    fetch_json_list(port).await
}

pub async fn list_eligible_targets(port: u16) -> Result<Vec<CdpTarget>, CdpError> {
    let all = fetch_json_list(port).await?;
    Ok(all.into_iter().filter(is_eligible_target).collect())
}

pub async fn list_discovered_targets_with_dev_origin(
    port: u16,
    gateway_origin: Option<&str>,
    dev_host_origin: Option<&str>,
) -> Result<Vec<DiscoveredTarget>, CdpError> {
    let all = fetch_json_list(port).await?;
    Ok(all
        .into_iter()
        .filter_map(|t| {
            let role = classify_target_with_dev_origin(&t, gateway_origin, dev_host_origin)?;
            Some(DiscoveredTarget {
                id: t.id,
                target_type: t.target_type,
                title: t.title,
                url: t.url,
                role,
                web_socket_debugger_url: t.web_socket_debugger_url,
            })
        })
        .collect())
}

pub async fn list_discovered_targets(
    port: u16,
    gateway_origin: Option<&str>,
) -> Result<Vec<DiscoveredTarget>, CdpError> {
    list_discovered_targets_with_dev_origin(port, gateway_origin, None).await
}

/// Generate the `< 1.5 KB` CDP bootstrap script that mounts `@apogee/kernel` from the local gateway.
/// Supports both `Primary` workbench windows and `SubPanel` local webview/OOPIF surfaces.
pub fn build_bootstrap_script_for_role(
    gateway_origin: &str,
    token: &str,
    boot_epoch: u64,
    role: TargetRole,
) -> String {
    let origin_json = serde_json::to_string(gateway_origin).expect("serialize origin");
    let token_json = serde_json::to_string(token).expect("serialize token");
    let role_json = serde_json::to_string(role.as_str()).expect("serialize role");
    format!(
        r#"(() => {{
  const G = globalThis;
  const CFG = {{ origin: {origin_json}, token: {token_json}, epoch: {boot_epoch}, role: {role_json} }};
  if (G.__apogeeBootEpoch === CFG.epoch) return;
  if (typeof G.__apogeeTeardown === 'function') {{ try {{ G.__apogeeTeardown(); }} catch {{}} }}
  G.__apogeeBootEpoch = CFG.epoch;
  G.__apogeeBoot = CFG;
  const load = () => {{
    const url = `${{CFG.origin}}/assets/kernel.js?token=${{encodeURIComponent(CFG.token)}}&v=${{CFG.epoch}}`;
    import(url)
      .catch((err) => {{
        console.warn('[Apogee] module import failed, retrying via fetch/blob:', err);
        return fetch(url, {{ headers: {{ 'X-Apogee-Token': CFG.token }} }})
          .catch(() => fetch(url))
          .then((r) => {{ if (!r.ok) throw new Error(`HTTP ${{r.status}}`); return r.text(); }})
          .then((code) => {{
            const bUrl = URL.createObjectURL(new Blob([code], {{ type: 'text/javascript' }}));
            return import(bUrl).finally(() => URL.revokeObjectURL(bUrl));
          }});
      }})
      .then((m) => m?.bootApogee?.(CFG))
      .catch((e) => console.error('[Apogee] bootstrap failed:', e));
  }};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load, {{ once: true }});
  else load();
}})();"#
    )
}

pub fn build_bootstrap_script(gateway_origin: &str, token: &str, boot_epoch: u64) -> String {
    build_bootstrap_script_for_role(gateway_origin, token, boot_epoch, TargetRole::Primary)
}

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, CdpError>>>>>;

/// Inspects an unsolicited CDP event frame (no `"id"`) and returns `true` when it represents
/// an attachable target lifecycle change (`Target.targetCreated`, `Target.targetInfoChanged`
/// for non-blocked `page`/`iframe`/`webview` targets, or `Target.targetDestroyed`).
pub fn is_notifiable_target_event(val: &Value) -> bool {
    if val.get("id").is_some() {
        return false;
    }
    let Some(method) = val.get("method").and_then(|v| v.as_str()) else {
        return false;
    };
    match method {
        "Target.targetDestroyed" => true,
        "Target.targetCreated" | "Target.targetInfoChanged" => {
            let Some(info) = val.get("params").and_then(|p| p.get("targetInfo")) else {
                return false;
            };
            let target_type = info.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if !matches!(target_type, "page" | "iframe" | "webview") {
                return false;
            }
            let url = info
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            !is_blocked_scheme(&url)
        }
        _ => false,
    }
}

pub struct CdpSession {
    tx: tokio::sync::mpsc::Sender<Message>,
    pending: PendingMap,
    next_id: AtomicU64,
    target_notify: Arc<Notify>,
}

impl CdpSession {
    pub async fn connect(ws_url: &str) -> Result<Self, CdpError> {
        let (ws_stream, _) = tokio::time::timeout(
            Duration::from_secs(4),
            tokio_tungstenite::connect_async(ws_url),
        )
        .await
        .map_err(|_| CdpError::Timeout(Duration::from_secs(4)))?
        .map_err(|e| CdpError::Transport(e.to_string()))?;

        let (mut sink, mut stream) = ws_stream.split();
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Message>(64);
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let target_notify = Arc::new(Notify::new());

        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if sink.send(msg).await.is_err() {
                    break;
                }
            }
        });

        let pending_reader = Arc::clone(&pending);
        let target_notify_reader = Arc::clone(&target_notify);
        tokio::spawn(async move {
            while let Some(frame) = stream.next().await {
                let Ok(Message::Text(text)) = frame else {
                    continue;
                };
                let Ok(val) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
                    let waiter = pending_reader.lock().await.remove(&id);
                    if let Some(ch) = waiter {
                        if let Some(err) = val.get("error") {
                            let _ = ch.send(Err(CdpError::Remote(err.to_string())));
                        } else {
                            let _ = ch.send(Ok(val.get("result").cloned().unwrap_or(Value::Null)));
                        }
                    }
                } else if is_notifiable_target_event(&val) {
                    target_notify_reader.notify_one();
                }
            }
            let mut map = pending_reader.lock().await;
            for (_, ch) in map.drain() {
                let _ = ch.send(Err(CdpError::Closed));
            }
            target_notify_reader.notify_one();
        });

        Ok(Self {
            tx,
            pending,
            next_id: AtomicU64::new(1),
            target_notify,
        })
    }

    pub async fn send_in_session(
        &self,
        session_id: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<Value, CdpError> {
        if !is_method_allowed(method) {
            return Err(CdpError::DisallowedMethod(method.to_string()));
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (otx, orx) = oneshot::channel();
        self.pending.lock().await.insert(id, otx);

        let payload = if let Some(sid) = session_id {
            json!({ "id": id, "sessionId": sid, "method": method, "params": params })
        } else {
            json!({ "id": id, "method": method, "params": params })
        };
        self.tx
            .send(Message::Text(payload.to_string().into()))
            .await
            .map_err(|_| CdpError::Closed)?;

        match tokio::time::timeout(Duration::from_secs(5), orx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err(CdpError::Closed),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(CdpError::Timeout(Duration::from_secs(5)))
            }
        }
    }

    pub async fn send(&self, method: &str, params: Value) -> Result<Value, CdpError> {
        self.send_in_session(None, method, params).await
    }

    /// Enumerate all browser targets (including OOPIF `iframe` and `<webview>` surfaces)
    /// via a browser-level CDP session.
    pub async fn get_targets(&self) -> Result<Vec<CdpTarget>, CdpError> {
        let res = self.send("Target.getTargets", json!({})).await?;
        let Some(infos) = res.get("targetInfos") else {
            return Ok(Vec::new());
        };
        serde_json::from_value(infos.clone()).map_err(|e| CdpError::Transport(e.to_string()))
    }

    /// Subscribe or unsubscribe to Chromium target lifecycle push events
    /// (`Target.targetCreated` / `Target.targetInfoChanged` / `Target.targetDestroyed`)
    /// using the allowlisted `Target.setDiscoverTargets` method.
    pub async fn set_discover_targets(&self, discover: bool) -> Result<(), CdpError> {
        let _ = self
            .send("Target.setDiscoverTargets", json!({ "discover": discover }))
            .await?;
        Ok(())
    }

    /// Returns a `Notify` handle signaled whenever an attachable target lifecycle event arrives
    /// (or when the underlying browser WebSocket disconnects).
    pub fn target_change_notifier(&self) -> Arc<Notify> {
        Arc::clone(&self.target_notify)
    }

    /// Attach a flat multiplexed CDP session to any target (supports OOPIF `iframe` & `webview`).
    pub async fn attach_to_target(&self, target_id: &str) -> Result<String, CdpError> {
        let res = self
            .send(
                "Target.attachToTarget",
                json!({ "targetId": target_id, "flatten": true }),
            )
            .await?;
        res.get("sessionId")
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
            .ok_or_else(|| CdpError::Transport("missing sessionId from Target.attachToTarget".into()))
    }

    pub async fn detach_from_target(&self, session_id: &str) -> Result<(), CdpError> {
        let _ = self
            .send("Target.detachFromTarget", json!({ "sessionId": session_id }))
            .await?;
        Ok(())
    }

    /// Inject Apogee bootstrap into a direct target session or a flat browser-attached session.
    /// Returns the registered `Page.addScriptToEvaluateOnNewDocument` identifier for clean removal.
    pub async fn inject_bootstrap_in_session(
        &self,
        session_id: Option<&str>,
        gateway_origin: &str,
        token: &str,
        boot_epoch: u64,
        role: TargetRole,
    ) -> Result<Option<String>, CdpError> {
        let script = build_bootstrap_script_for_role(gateway_origin, token, boot_epoch, role);
        let reg_res = self
            .send_in_session(
                session_id,
                "Page.addScriptToEvaluateOnNewDocument",
                json!({ "source": script }),
            )
            .await;

        let script_identifier = match reg_res {
            Ok(val) => val
                .get("identifier")
                .and_then(|v| v.as_str())
                .map(ToString::to_string),
            // Some Chromium OOPIF iframe targets reject Page.addScriptToEvaluateOnNewDocument
            // while still permitting Runtime.evaluate on the live document.
            Err(CdpError::Remote(_)) if role == TargetRole::SubPanel => None,
            Err(e) => return Err(e),
        };

        let _ = self
            .send_in_session(
                session_id,
                "Runtime.evaluate",
                json!({ "expression": script, "silent": true }),
            )
            .await?;

        Ok(script_identifier)
    }

    pub async fn inject_bootstrap(
        &self,
        gateway_origin: &str,
        token: &str,
        boot_epoch: u64,
    ) -> Result<Option<String>, CdpError> {
        self.inject_bootstrap_in_session(
            None,
            gateway_origin,
            token,
            boot_epoch,
            TargetRole::Primary,
        )
        .await
    }

    /// Zero-residue teardown: unregisters `addScriptToEvaluateOnNewDocument`, invokes renderer
    /// `__apogeeTeardown()`, and detaches any flat session.
    pub async fn teardown_in_session(
        &self,
        session_id: Option<&str>,
        script_identifier: Option<&str>,
    ) -> Result<(), CdpError> {
        if let Some(id) = script_identifier {
            let _ = self
                .send_in_session(
                    session_id,
                    "Page.removeScriptToEvaluateOnNewDocument",
                    json!({ "identifier": id }),
                )
                .await;
        }
        let _ = self
            .send_in_session(
                session_id,
                "Runtime.evaluate",
                json!({
                    "expression": "if(typeof globalThis.__apogeeTeardown==='function'){try{globalThis.__apogeeTeardown();}catch{}}delete globalThis.__apogeeBootEpoch;",
                    "silent": true
                }),
            )
            .await;
        if let Some(sid) = session_id {
            let _ = self.detach_from_target(sid).await;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_target(target_type: &str, url: &str, with_ws: bool) -> CdpTarget {
        CdpTarget {
            id: "t-1".to_string(),
            target_type: target_type.to_string(),
            title: "Test".to_string(),
            url: url.to_string(),
            web_socket_debugger_url: with_ws.then(|| "ws://127.0.0.1:9222/devtools/page/t-1".to_string()),
        }
    }

    #[test]
    fn allowlist_blocks_sensitive_domains() {
        assert!(is_method_allowed("Page.addScriptToEvaluateOnNewDocument"));
        assert!(is_method_allowed("Page.removeScriptToEvaluateOnNewDocument"));
        assert!(is_method_allowed("Runtime.evaluate"));
        assert!(is_method_allowed("Target.getTargets"));
        assert!(is_method_allowed("Target.attachToTarget"));
        assert!(is_method_allowed("Target.detachFromTarget"));
        assert!(!is_method_allowed("Network.enable"));
        assert!(!is_method_allowed("Debugger.enable"));
        assert!(!is_method_allowed("Fetch.enable"));
        assert!(!is_method_allowed("Input.dispatchKeyEvent"));
    }

    #[test]
    fn bootstrap_payload_is_tiny() {
        for role in [TargetRole::Primary, TargetRole::SubPanel] {
            let script = build_bootstrap_script_for_role("http://127.0.0.1:41234", "deadbeef", 1, role);
            assert!(
                script.len() < 1500,
                "bootstrap ({role:?}) should stay < 1.5 KB, got {}",
                script.len()
            );
            assert!(script.contains(role.as_str()));
        }
    }

    #[test]
    fn target_classification_handles_primary_subpanel_and_blocks_external() {
        assert_eq!(
            classify_target(
                &mk_target("page", "vscode-file://vscode-app/out/workbench.html", true),
                Some("http://127.0.0.1:45678")
            ),
            Some(TargetRole::Primary)
        );
        assert_eq!(
            classify_target(
                &mk_target("iframe", "vscode-webview://swarm-ui-123/index.html", false),
                Some("http://127.0.0.1:45678")
            ),
            Some(TargetRole::SubPanel)
        );
        assert_eq!(
            classify_target(
                &mk_target("webview", "app://antigravity/swarm-panel.html", true),
                Some("http://127.0.0.1:45678")
            ),
            Some(TargetRole::SubPanel)
        );
        assert_eq!(
            classify_target(
                &mk_target("webview", "https://github.com/openai", true),
                Some("http://127.0.0.1:45678")
            ),
            None
        );
        assert_eq!(
            classify_target(
                &mk_target("page", "devtools://devtools/bundled/inspector.html", true),
                None
            ),
            None
        );
        assert_eq!(
            classify_target(
                &mk_target("page", "http://127.0.0.1:45678/assets/kernel.js", true),
                Some("http://127.0.0.1:45678")
            ),
            None
        );
    }

    #[test]
    fn parses_devtools_active_port_endpoint() {
        let dir = std::env::temp_dir().join(format!("apogee-cdp-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let p = dir.join("DevToolsActivePort");
        std::fs::write(&p, "52024\n/devtools/browser/abc-123\n").expect("write port file");

        let ep = read_active_port_endpoint(&p).expect("parse endpoint");
        assert_eq!(ep.port, 52024);
        assert_eq!(
            ep.browser_ws_url().as_deref(),
            Some("ws://127.0.0.1:52024/devtools/browser/abc-123")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deserializes_both_json_list_and_target_info_shapes() {
        let from_list: CdpTarget = serde_json::from_value(json!({
            "id": "page-1",
            "type": "page",
            "title": "Antigravity",
            "url": "vscode-file://vscode-app/index.html",
            "webSocketDebuggerUrl": "ws://127.0.0.1:52024/devtools/page/page-1"
        }))
        .expect("parse /json/list item");
        assert_eq!(from_list.id, "page-1");

        let from_get_targets: CdpTarget = serde_json::from_value(json!({
            "targetId": "iframe-9",
            "type": "iframe",
            "title": "Swarm UI",
            "url": "vscode-webview://swarm-ui/index.html"
        }))
        .expect("parse Target.getTargets TargetInfo");
        assert_eq!(from_get_targets.id, "iframe-9");
        assert_eq!(classify_target(&from_get_targets, None), Some(TargetRole::SubPanel));
    }

    #[test]
    fn fsm_backoff_caps_at_30s() {
        let mut s = HostFsmState::Idle;
        for _ in 0..10 {
            s = s.on_failure();
        }
        assert_eq!(s.next_delay(), Duration::from_secs(30));
    }
}
