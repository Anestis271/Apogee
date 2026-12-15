mod worker;

use apogee_cdp::{
    CdpSession, DiscoveredTarget, HostFsmState, TargetRole, classify_target,
    discover_active_endpoint, discover_active_port, list_discovered_targets,
};
use apogee_git::compute_repo_file_diff;
use apogee_platform::{config_dir, current_rss_kb, is_safe_media_path, platform_id, write_file_atomic};
use apogee_protocol::{
    ApogeeConfig, ClientMessage, DaemonCapabilities, ServerMessage, WallpaperStatus,
};
use apogee_telemetry::TelemetryCollector;
use axum::extract::ws::{Message as WsMessage, WebSocket};
use axum::extract::{Path as AxumPath, Query, State, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use rust_embed::Embed;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock, broadcast, watch};
use tracing::{info, warn};
use worker::WallpaperSupervisor;

#[derive(Embed)]
#[folder = "embedded-dist/"]
struct EmbeddedAssets;

struct AppState {
    token: String,
    boot_epoch: u64,
    config_path: PathBuf,
    config: RwLock<ApogeeConfig>,
    config_rev: AtomicU64,
    telemetry: Mutex<TelemetryCollector>,
    wallpaper: Mutex<WallpaperSupervisor>,
    broadcast_tx: broadcast::Sender<ServerMessage>,
    dev_assets_dir: Option<PathBuf>,
}

fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("OS CSPRNG available");
    hex::encode(bytes)
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, Deserialize, Default)]
struct AuthQuery {
    token: Option<String>,
    path: Option<String>,
}

fn verify_loopback_request(headers: &HeaderMap, query: &AuthQuery, expected_token: &str) -> Result<(), StatusCode> {
    if let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
        let clean = host.split(':').next().unwrap_or("");
        if clean != "127.0.0.1" && clean != "localhost" {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    if let Some(site) = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok())
        && site.eq_ignore_ascii_case("cross-site")
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let provided = headers
        .get("x-apogee-token")
        .and_then(|v| v.to_str().ok())
        .or(query.token.as_deref())
        .unwrap_or("");
    if !constant_time_eq(provided, expected_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}

fn load_or_default_config(path: &PathBuf) -> ApogeeConfig {
    if let Ok(raw) = std::fs::read_to_string(path)
        && let Ok(cfg) = serde_json::from_str::<ApogeeConfig>(&raw)
    {
        return cfg;
    }
    ApogeeConfig::default()
}

fn save_config(path: &PathBuf, cfg: &ApogeeConfig) {
    if let Ok(bytes) = serde_json::to_vec_pretty(cfg)
        && let Err(e) = write_file_atomic(path, &bytes)
    {
        warn!("failed persisting config: {e}");
    }
}

fn build_capabilities() -> DaemonCapabilities {
    DaemonCapabilities {
        platform: platform_id().to_string(),
        wallpaper_worker_available: WallpaperSupervisor::worker_binary_path().is_some(),
        we_live_capture_supported: cfg!(any(target_os = "windows", target_os = "linux", target_os = "macos")),
        pure_rust_diff: true,
        subpanel_attach_supported: true,
    }
}

async fn handle_asset(
    AxumPath(asset_path): AxumPath<String>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    State(state): State<Arc<AppState>>,
) -> Response {
    if let Err(code) = verify_loopback_request(&headers, &query, &state.token) {
        return code.into_response();
    }
    if asset_path.contains("..") || asset_path.starts_with('/') {
        return StatusCode::BAD_REQUEST.into_response();
    }

    // Prefer live dev assets dir when APOGEE_ASSETS_DIR is set; otherwise serve compile-time embedded bytes.
    let bytes: Option<Vec<u8>> = if let Some(dev_dir) = &state.dev_assets_dir {
        tokio::fs::read(dev_dir.join(&asset_path)).await.ok()
    } else {
        EmbeddedAssets::get(&asset_path).map(|f| f.data.into_owned())
    };

    let Some(body) = bytes else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let etag = format!("\"{}\"", hex::encode(Sha256::digest(&body)));
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v == etag)
    {
        return StatusCode::NOT_MODIFIED.into_response();
    }

    let mime = mime_guess::from_path(&asset_path).first_or_octet_stream();
    let mut resp = Response::new(axum::body::Body::from(body));
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    if let Ok(val) = HeaderValue::from_str(&etag) {
        resp.headers_mut().insert(header::ETAG, val);
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    resp.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    resp
}

/// Hardened HTTP 206 Range media streamer for Omni Viewer & dynamic video wallpapers.
async fn handle_media_file(
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    State(state): State<Arc<AppState>>,
) -> Response {
    if let Err(code) = verify_loopback_request(&headers, &query, &state.token) {
        return code.into_response();
    }
    let Some(raw_path) = query.path.as_deref() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let candidate = PathBuf::from(raw_path);
    if !is_safe_media_path(&candidate) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(mut file) = File::open(&candidate).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(meta) = file.metadata().await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let total_len = meta.len();
    let mime = mime_guess::from_path(&candidate).first_or_octet_stream();

    // Parse single HTTP Range header (`bytes=start-end`) capped at 4 MiB per chunk.
    let (start, end, is_partial) = if let Some(range_hdr) = headers.get(header::RANGE).and_then(|v| v.to_str().ok())
        && let Some(spec) = range_hdr.strip_prefix("bytes=")
    {
        let mut parts = spec.splitn(2, '-');
        let s = parts.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        let max_chunk_end = s.saturating_add(4 * 1024 * 1024 - 1).min(total_len.saturating_sub(1));
        let e = parts
            .next()
            .filter(|v| !v.is_empty())
            .and_then(|v| v.parse::<u64>().ok())
            .map(|v| v.min(total_len.saturating_sub(1)))
            .unwrap_or(max_chunk_end);
        if s >= total_len || s > e {
            return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
        }
        (s, e, true)
    } else {
        let e = total_len.saturating_sub(1).min(8 * 1024 * 1024 - 1);
        (0, e, false)
    };

    let read_len = (end.saturating_sub(start) + 1) as usize;
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let mut buf = vec![0u8; read_len];
    if file.read_exact(&mut buf).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }

    let mut resp = Response::new(axum::body::Body::from(buf));
    *resp.status_mut() = if is_partial {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    resp.headers_mut()
        .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if is_partial
        && let Ok(cr) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total_len}"))
    {
        resp.headers_mut().insert(header::CONTENT_RANGE, cr);
    }
    resp
}

async fn handle_ws_upgrade(
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    State(state): State<Arc<AppState>>,
) -> Response {
    if let Err(code) = verify_loopback_request(&headers, &query, &state.token) {
        return code.into_response();
    }
    ws.on_upgrade(move |socket| serve_ws(socket, state))
}

async fn serve_ws(socket: WebSocket, state: Arc<AppState>) {
    let (mut sink, mut stream) = socket.split();
    let mut rx = state.broadcast_tx.subscribe();

    // Send initial Welcome frame with SSOT config + capabilities + wallpaper status.
    let welcome = {
        let cfg = state.config.read().await.clone();
        let wp = state.wallpaper.lock().await.status.clone();
        ServerMessage::Welcome {
            daemon_version: env!("CARGO_PKG_VERSION").to_string(),
            boot_epoch: state.boot_epoch,
            config: cfg,
            capabilities: build_capabilities(),
            wallpaper: wp,
        }
    };
    if let Ok(text) = serde_json::to_string(&welcome)
        && sink.send(WsMessage::Text(text.into())).await.is_err()
    {
        return;
    }

    let (direct_tx, mut direct_rx) = tokio::sync::mpsc::channel::<ServerMessage>(32);

    let send_task = tokio::spawn(async move {
        loop {
            tokio::select! {
                Ok(msg) = rx.recv() => {
                    if let Ok(t) = serde_json::to_string(&msg)
                        && sink.send(WsMessage::Text(t.into())).await.is_err() {
                        break;
                    }
                }
                Some(msg) = direct_rx.recv() => {
                    if let Ok(t) = serde_json::to_string(&msg)
                        && sink.send(WsMessage::Text(t.into())).await.is_err() {
                        break;
                    }
                }
                else => break,
            }
        }
    });

    while let Some(Ok(frame)) = stream.next().await {
        let WsMessage::Text(text) = frame else {
            continue;
        };
        let Ok(client_msg) = serde_json::from_str::<ClientMessage>(&text) else {
            let _ = direct_tx
                .send(ServerMessage::Error {
                    code: "BAD_MESSAGE".into(),
                    message: "unrecognized client message".into(),
                })
                .await;
            continue;
        };
        match client_msg {
            ClientMessage::Hello {
                window_id,
                kernel_version,
                surface_role,
            } => {
                info!(
                    window_id,
                    kernel_version,
                    role = ?surface_role.unwrap_or_default(),
                    "renderer kernel connected"
                );
                let snap = state.telemetry.lock().await.snapshot();
                let _ = direct_tx
                    .send(ServerMessage::TelemetrySnapshot { snapshot: snap })
                    .await;
            }
            ClientMessage::GetConfig => {
                let cfg = state.config.read().await.clone();
                let rev = state.config_rev.load(Ordering::Relaxed);
                let _ = direct_tx
                    .send(ServerMessage::ConfigUpdated {
                        config: cfg,
                        revision: rev,
                    })
                    .await;
            }
            ClientMessage::PatchConfig { patch } => {
                let (next_cfg, rev) = {
                    let mut guard = state.config.write().await;
                    guard.apply_patch(patch);
                    save_config(&state.config_path, &guard);
                    let rev = state.config_rev.fetch_add(1, Ordering::Relaxed) + 1;
                    (guard.clone(), rev)
                };
                state.wallpaper.lock().await.sync_config(&next_cfg.wallpaper).await;
                let _ = state.broadcast_tx.send(ServerMessage::ConfigUpdated {
                    config: next_cfg,
                    revision: rev,
                });
            }
            ClientMessage::ActivityChanged { state: activity } => {
                let wp_cfg = state.config.read().await.wallpaper.clone();
                state.wallpaper.lock().await.on_activity(activity, &wp_cfg).await;
            }
            ClientMessage::WallpaperCommand { .. } => {
                let wp_status = state.wallpaper.lock().await.status.clone();
                let _ = direct_tx
                    .send(ServerMessage::WallpaperState { status: wp_status })
                    .await;
            }
            ClientMessage::RequestDiff {
                request_id,
                repo_root,
                file_path,
                base_text,
            } => {
                let result = compute_repo_file_diff(
                    request_id,
                    &PathBuf::from(repo_root),
                    &file_path,
                    &base_text,
                );
                let _ = direct_tx.send(ServerMessage::DiffResult { result }).await;
            }
            ClientMessage::Ping { seq } => {
                let _ = direct_tx
                    .send(ServerMessage::Pong {
                        seq,
                        daemon_rss_kb: current_rss_kb(),
                    })
                    .await;
            }
        }
    }

    send_task.abort();
}

struct AttachedTarget {
    session: Arc<CdpSession>,
    session_id: Option<String>,
    script_identifier: Option<String>,
    role: TargetRole,
}

type AttachedTargetMap = Arc<Mutex<HashMap<String, AttachedTarget>>>;

async fn teardown_all_attached_targets(attached: &AttachedTargetMap) {
    let entries: Vec<(String, AttachedTarget)> = {
        let mut guard = attached.lock().await;
        guard.drain().collect()
    };
    if entries.is_empty() {
        return;
    }
    info!(count = entries.len(), "running zero-residue CDP teardown across attached targets");
    let mut handles = Vec::with_capacity(entries.len());
    for (target_id, entry) in entries {
        handles.push(tokio::spawn(async move {
            let res = tokio::time::timeout(
                std::time::Duration::from_millis(1500),
                entry
                    .session
                    .teardown_in_session(entry.session_id.as_deref(), entry.script_identifier.as_deref()),
            )
            .await;
            if res.is_err() {
                warn!(target = %target_id, role = ?entry.role, "CDP teardown timed out");
            }
        }));
    }
    for handle in handles {
        let _ = handle.await;
    }
}

async fn run_cdp_supervisor(
    gateway_origin: String,
    token: String,
    boot_epoch: u64,
    attached_targets: AttachedTargetMap,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let mut fsm = HostFsmState::Idle;
    let mut browser_conn: Option<(String, Arc<CdpSession>)> = None;

    loop {
        if *shutdown_rx.borrow() {
            break;
        }

        if let Some(endpoint) = discover_active_endpoint() {
            let mut merged: HashMap<String, DiscoveredTarget> = HashMap::new();
            let mut discovery_ok = false;

            if let Ok(direct_targets) =
                list_discovered_targets(endpoint.port, Some(&gateway_origin)).await
            {
                discovery_ok = true;
                for t in direct_targets {
                    merged.insert(t.id.clone(), t);
                }
            }

            // Also enumerate via browser-level `Target.getTargets` to discover isolated OOPIF
            // `iframe` and `<webview>` panels (e.g., Swarm UI) omitted from `/json/list`.
            let mut active_browser_session: Option<Arc<CdpSession>> = None;
            if let Some(browser_url) = endpoint.browser_ws_url() {
                let reuse = browser_conn
                    .as_ref()
                    .filter(|(url, _)| url == &browser_url)
                    .map(|(_, s)| Arc::clone(s));
                let session = match reuse {
                    Some(s) => Some(s),
                    None => match CdpSession::connect(&browser_url).await {
                        Ok(s) => {
                            let arc = Arc::new(s);
                            browser_conn = Some((browser_url, Arc::clone(&arc)));
                            Some(arc)
                        }
                        Err(e) => {
                            warn!("browser-level CDP connect failed: {e}");
                            browser_conn = None;
                            None
                        }
                    },
                };

                if let Some(bs) = session {
                    match bs.get_targets().await {
                        Ok(raw_targets) => {
                            discovery_ok = true;
                            active_browser_session = Some(Arc::clone(&bs));
                            for raw in raw_targets {
                                if let Some(role) = classify_target(&raw, Some(&gateway_origin)) {
                                    merged.entry(raw.id.clone()).or_insert(DiscoveredTarget {
                                        id: raw.id,
                                        target_type: raw.target_type,
                                        title: raw.title,
                                        url: raw.url,
                                        role,
                                        web_socket_debugger_url: raw.web_socket_debugger_url,
                                    });
                                }
                            }
                        }
                        Err(e) => {
                            warn!("Target.getTargets failed; resetting browser CDP session: {e}");
                            browser_conn = None;
                        }
                    }
                }
            }

            if discovery_ok {
                fsm = fsm.on_discovered();
                let live_ids: HashSet<String> = merged.keys().cloned().collect();
                {
                    let mut guard = attached_targets.lock().await;
                    guard.retain(|id, _| live_ids.contains(id));
                }

                for target in merged.into_values() {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                    if attached_targets.lock().await.contains_key(&target.id) {
                        continue;
                    }

                    if let Some(ws_url) = target.web_socket_debugger_url.as_deref() {
                        match CdpSession::connect(ws_url).await {
                            Ok(session) => {
                                let session = Arc::new(session);
                                match session
                                    .inject_bootstrap_in_session(
                                        None,
                                        &gateway_origin,
                                        &token,
                                        boot_epoch,
                                        target.role,
                                    )
                                    .await
                                {
                                    Ok(script_identifier) => {
                                        info!(
                                            target = %target.id,
                                            role = target.role.as_str(),
                                            title = %target.title,
                                            "attached Apogee kernel (direct WS)"
                                        );
                                        attached_targets.lock().await.insert(
                                            target.id,
                                            AttachedTarget {
                                                session,
                                                session_id: None,
                                                script_identifier,
                                                role: target.role,
                                            },
                                        );
                                    }
                                    Err(e) => {
                                        warn!(target = %target.id, "bootstrap inject failed: {e}");
                                    }
                                }
                            }
                            Err(e) => warn!(target = %target.id, "CDP connect failed: {e}"),
                        }
                    } else if let Some(bs) = active_browser_session.as_ref() {
                        match bs.attach_to_target(&target.id).await {
                            Ok(session_id) => {
                                match bs
                                    .inject_bootstrap_in_session(
                                        Some(&session_id),
                                        &gateway_origin,
                                        &token,
                                        boot_epoch,
                                        target.role,
                                    )
                                    .await
                                {
                                    Ok(script_identifier) => {
                                        info!(
                                            target = %target.id,
                                            role = target.role.as_str(),
                                            title = %target.title,
                                            "attached Apogee kernel (flat browser session)"
                                        );
                                        attached_targets.lock().await.insert(
                                            target.id,
                                            AttachedTarget {
                                                session: Arc::clone(bs),
                                                session_id: Some(session_id),
                                                script_identifier,
                                                role: target.role,
                                            },
                                        );
                                    }
                                    Err(e) => {
                                        warn!(
                                            target = %target.id,
                                            role = target.role.as_str(),
                                            "flat-session bootstrap inject failed: {e}"
                                        );
                                        let _ = bs.detach_from_target(&session_id).await;
                                    }
                                }
                            }
                            Err(e) => {
                                warn!(target = %target.id, "Target.attachToTarget failed: {e}");
                            }
                        }
                    }
                }
            } else {
                attached_targets.lock().await.clear();
                browser_conn = None;
                fsm = fsm.on_failure();
            }
        } else {
            attached_targets.lock().await.clear();
            browser_conn = None;
            fsm = fsm.on_failure();
        }

        tokio::select! {
            _ = tokio::time::sleep(fsm.next_delay()) => {}
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    break;
                }
            }
        }
    }
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(|s| s.as_str()) {
        Some("version") | Some("--version") => {
            println!("apogee-daemon {} ({})", env!("CARGO_PKG_VERSION"), platform_id());
            return;
        }
        Some("status") => {
            let cfg_dir = config_dir().unwrap_or_else(|_| PathBuf::from("."));
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "platform": platform_id(),
                    "configDir": cfg_dir,
                    "activeCdpPort": discover_active_port(),
                    "daemonRssKb": current_rss_kb(),
                    "capabilities": build_capabilities(),
                }))
                .unwrap()
            );
            return;
        }
        _ => {}
    }

    let bind_port: u16 = std::env::var("APOGEE_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], bind_port)))
        .await
        .expect("bind loopback gateway");
    let local_addr = listener.local_addr().expect("gateway local addr");
    let gateway_origin = format!("http://127.0.0.1:{}", local_addr.port());
    let token = std::env::var("APOGEE_DEV_TOKEN").unwrap_or_else(|_| generate_session_token());
    let boot_epoch = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(1);

    let cfg_path = config_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("config.json");
    let initial_cfg = load_or_default_config(&cfg_path);
    let (broadcast_tx, _) = broadcast::channel::<ServerMessage>(64);
    let (wp_tx, mut wp_rx) = broadcast::channel::<WallpaperStatus>(16);

    let mut supervisor = WallpaperSupervisor::new(wp_tx);
    supervisor.sync_config(&initial_cfg.wallpaper).await;

    let dev_assets_dir = std::env::var("APOGEE_ASSETS_DIR").ok().map(PathBuf::from);
    let state = Arc::new(AppState {
        token: token.clone(),
        boot_epoch,
        config_path: cfg_path,
        config: RwLock::new(initial_cfg),
        config_rev: AtomicU64::new(1),
        telemetry: Mutex::new(TelemetryCollector::new(512_000)),
        wallpaper: Mutex::new(supervisor),
        broadcast_tx: broadcast_tx.clone(),
        dev_assets_dir,
    });

    // Forward worker wallpaper status updates to all connected renderer windows.
    let state_wp = Arc::clone(&state);
    tokio::spawn(async move {
        while let Ok(status) = wp_rx.recv().await {
            state_wp.wallpaper.lock().await.status = status.clone();
            let _ = state_wp
                .broadcast_tx
                .send(ServerMessage::WallpaperState { status });
        }
    });

    let attached_targets: AttachedTargetMap = Arc::new(Mutex::new(HashMap::new()));
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    // Background CDP attachment supervisor (primary workbenches + isolated local sub-panels).
    let supervisor_handle = tokio::spawn(run_cdp_supervisor(
        gateway_origin.clone(),
        token.clone(),
        boot_epoch,
        Arc::clone(&attached_targets),
        shutdown_rx,
    ));

    let router = Router::new()
        .route("/assets/{*path}", get(handle_asset))
        .route("/media/file", get(handle_media_file))
        .route("/ws", get(handle_ws_upgrade))
        .with_state(Arc::clone(&state));

    info!(
        origin = %gateway_origin,
        rss_kb = current_rss_kb(),
        "Apogee (远地点) daemon listening on loopback"
    );

    let shutdown_targets = Arc::clone(&attached_targets);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let _ = tokio::signal::ctrl_c().await;
            info!("Apogee daemon received shutdown signal; tearing down surfaces");
            let _ = shutdown_tx.send(true);
            let _ = state.broadcast_tx.send(ServerMessage::Shutdown {
                reason: "daemon_stopping".to_string(),
            });
            let _ = tokio::time::timeout(std::time::Duration::from_secs(1), supervisor_handle).await;
            teardown_all_attached_targets(&shutdown_targets).await;
            state.wallpaper.lock().await.stop().await;
        })
        .await
        .expect("serve loopback gateway");
}
