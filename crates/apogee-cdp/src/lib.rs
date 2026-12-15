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
use tokio::sync::{Mutex, oneshot};
use tokio_tungstenite::tungstenite::Message;

/// Permanent strict CDP method allowlist (zero `Network.*`, `Debugger.*`, `Fetch.*`, `Input.*`).
const ALLOWED_METHODS: &[&str] = &[
    "Target.getTargets",
    "Target.setDiscoverTargets",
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

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpTarget {
    pub id: String,
    #[serde(rename = "type")]
    pub target_type: String,
    pub title: String,
    pub url: String,
    pub web_socket_debugger_url: Option<String>,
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

/// Filter Antigravity main workbench pages while skipping DevTools, data URLs, and plugin iframes.
pub fn is_eligible_target(t: &CdpTarget) -> bool {
    if t.target_type != "page" || t.web_socket_debugger_url.is_none() {
        return false;
    }
    let url = t.url.trim().to_ascii_lowercase();
    if url.is_empty()
        || url.starts_with("devtools://")
        || url.starts_with("chrome://")
        || url.starts_with("chrome-extension://")
        || url.starts_with("about:")
        || url.starts_with("data:")
        || url.starts_with("blob:")
        || url.starts_with("plugin:")
    {
        return false;
    }
    url.starts_with("vscode-file://")
        || url.starts_with("app://")
        || url.starts_with("file://")
        || url.starts_with("http://127.0.0.1")
        || url.starts_with("https://127.0.0.1")
        || url.starts_with("http://localhost")
}

/// Read ephemeral port from Antigravity's `DevToolsActivePort` file if present.
pub fn read_port_file(path: &Path) -> Option<u16> {
    let raw = std::fs::read_to_string(path).ok()?;
    let first = raw.lines().next()?.trim();
    let port: u16 = first.parse().ok()?;
    (port > 0).then_some(port)
}

pub fn discover_active_port() -> Option<u16> {
    if let Ok(env_port) = std::env::var("APOGEE_CDP_PORT")
        && let Ok(port) = env_port.trim().parse::<u16>()
        && port > 0
    {
        return Some(port);
    }
    for candidate in apogee_platform::devtools_port_file_candidates() {
        if let Some(port) = read_port_file(&candidate) {
            return Some(port);
        }
    }
    None
}

/// Minimal zero-TLS HTTP/1.1 loopback GET to `http://127.0.0.1:<port>/json/list`.
pub async fn list_eligible_targets(port: u16) -> Result<Vec<CdpTarget>, CdpError> {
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
    tokio::time::timeout(Duration::from_secs(3), stream.read_to_end(&mut buf))
        .await
        .map_err(|_| CdpError::Timeout(Duration::from_secs(3)))?
        .map_err(|e| CdpError::Transport(e.to_string()))?;

    let split = buf
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| CdpError::Transport("malformed HTTP response from CDP".into()))?;
    let body = &buf[split + 4..];
    let all: Vec<CdpTarget> =
        serde_json::from_slice(body).map_err(|e| CdpError::Transport(e.to_string()))?;
    Ok(all.into_iter().filter(is_eligible_target).collect())
}

/// Generate the `< 2 KB` CDP bootstrap script that mounts `@apogee/kernel` from the local gateway.
/// Zero runtime compiler, zero 450 KB string payloads over CDP.
pub fn build_bootstrap_script(gateway_origin: &str, token: &str, boot_epoch: u64) -> String {
    let origin_json = serde_json::to_string(gateway_origin).expect("serialize origin");
    let token_json = serde_json::to_string(token).expect("serialize token");
    format!(
        r#"(() => {{
  const G = globalThis;
  const CFG = {{ origin: {origin_json}, token: {token_json}, epoch: {boot_epoch} }};
  if (G.__apogeeBootEpoch === CFG.epoch) return;
  if (typeof G.__apogeeTeardown === 'function') {{ try {{ G.__apogeeTeardown(); }} catch {{}} }}
  G.__apogeeBootEpoch = CFG.epoch;
  G.__apogeeBoot = CFG;
  const load = () => {{
    const url = `${{CFG.origin}}/assets/kernel.js?token=${{encodeURIComponent(CFG.token)}}&v=${{CFG.epoch}}`;
    import(url).then((m) => m?.bootApogee?.(CFG)).catch((err) => {{
      console.warn('[Apogee] module import failed, retrying via fetch/blob:', err);
      fetch(url, {{ headers: {{ 'X-Apogee-Token': CFG.token }} }})
        .then((r) => r.text())
        .then((code) => {{
          const blob = new Blob([code], {{ type: 'text/javascript' }});
          const bUrl = URL.createObjectURL(blob);
          return import(bUrl).then((m) => {{ URL.revokeObjectURL(bUrl); m?.bootApogee?.(CFG); }});
        }})
        .catch((e) => console.error('[Apogee] bootstrap failed:', e));
    }});
  }};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load, {{ once: true }});
  else load();
}})();"#
    )
}

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, CdpError>>>>>;

pub struct CdpSession {
    tx: tokio::sync::mpsc::Sender<Message>,
    pending: PendingMap,
    next_id: AtomicU64,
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

        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if sink.send(msg).await.is_err() {
                    break;
                }
            }
        });

        let pending_reader = Arc::clone(&pending);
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
                }
            }
            let mut map = pending_reader.lock().await;
            for (_, ch) in map.drain() {
                let _ = ch.send(Err(CdpError::Closed));
            }
        });

        Ok(Self {
            tx,
            pending,
            next_id: AtomicU64::new(1),
        })
    }

    pub async fn send(&self, method: &str, params: Value) -> Result<Value, CdpError> {
        if !is_method_allowed(method) {
            return Err(CdpError::DisallowedMethod(method.to_string()));
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (otx, orx) = oneshot::channel();
        self.pending.lock().await.insert(id, otx);

        let payload = json!({ "id": id, "method": method, "params": params });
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

    pub async fn inject_bootstrap(
        &self,
        gateway_origin: &str,
        token: &str,
        boot_epoch: u64,
    ) -> Result<(), CdpError> {
        let script = build_bootstrap_script(gateway_origin, token, boot_epoch);
        let _ = self
            .send(
                "Page.addScriptToEvaluateOnNewDocument",
                json!({ "source": script }),
            )
            .await?;
        let _ = self
            .send(
                "Runtime.evaluate",
                json!({ "expression": script, "silent": true }),
            )
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_blocks_sensitive_domains() {
        assert!(is_method_allowed("Page.addScriptToEvaluateOnNewDocument"));
        assert!(is_method_allowed("Runtime.evaluate"));
        assert!(!is_method_allowed("Network.enable"));
        assert!(!is_method_allowed("Debugger.enable"));
        assert!(!is_method_allowed("Input.dispatchKeyEvent"));
    }

    #[test]
    fn bootstrap_payload_is_tiny() {
        let script = build_bootstrap_script("http://127.0.0.1:41234", "deadbeef", 1);
        assert!(script.len() < 1500, "bootstrap should stay < 1.5 KB, got {}", script.len());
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
