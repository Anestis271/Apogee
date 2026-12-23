mod worker;

use apogee_cdp::{
    CdpSession, DiscoveredTarget, HostFsmState, TargetRole, classify_target_with_dev_origin,
    discover_active_endpoint, discover_active_port, list_raw_targets,
};
use apogee_daemon::activity::WindowActivityAggregator;
use apogee_daemon::font_sync::{
    SyncOptions, probe_recommended_fonts_protocol, sync_missing_fonts,
};
use apogee_daemon::fonts::{build_font_manifest_response, build_font_response};
use apogee_daemon::media::build_media_response;
use apogee_daemon::runtime::{CapabilitiesCache, OrderedConfigPersister};
use apogee_daemon::security::{AuthQuery, build_preflight_response, verify_loopback_request};
use apogee_git::compute_repo_file_diff;
use apogee_platform::{
    ForegroundHostWindow, HostPointerSample, HostPointerTracker, config_dir, current_rss_kb,
    fonts_dir, init_process_dpi_awareness, is_safe_media_path, platform_id,
    probe_foreground_host_window, probe_system_terminal_font,
};
use apogee_protocol::{
    AdaptivePalette, ApogeeConfig, ClientMessage, DaemonCapabilities, FontInstallSource,
    FontSyncPhase, FontSyncState, ServerMessage, SurfaceRole, WallpaperConfig, parse_config_json,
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
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock, broadcast, watch};
use tracing::{info, warn};
use worker::{WallpaperSupervisor, WorkerUpdate};

#[derive(Embed)]
#[folder = "embedded-dist/"]
struct EmbeddedAssets;

struct AppState {
    port: u16,
    token: String,
    boot_epoch: u64,
    config_path: PathBuf,
    config: RwLock<ApogeeConfig>,
    config_rev: AtomicU64,
    config_persister: OrderedConfigPersister,
    capabilities_cache: CapabilitiesCache,
    telemetry: Mutex<TelemetryCollector>,
    wallpaper: Mutex<WallpaperSupervisor>,
    latest_adaptive_palette: RwLock<Option<AdaptivePalette>>,
    latest_host_focus: RwLock<Option<ForegroundHostWindow>>,
    pointer_tx: watch::Sender<Option<HostPointerSample>>,
    activity: Mutex<WindowActivityAggregator>,
    broadcast_tx: broadcast::Sender<ServerMessage>,
    dev_assets_dir: Option<PathBuf>,
    fonts_dir: PathBuf,
    font_sync_active: AtomicBool,
    latest_font_sync: RwLock<Option<FontSyncState>>,
}

fn resolve_fonts_dir() -> PathBuf {
    std::env::var_os("APOGEE_FONTS_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            fonts_dir().unwrap_or_else(|_| {
                config_dir()
                    .unwrap_or_else(|_| PathBuf::from("."))
                    .join("fonts")
            })
        })
}

fn has_extractable_media(cfg: &WallpaperConfig) -> bool {
    cfg.source.extractable_media_path().is_some()
}

async fn sync_aggregate_wallpaper_activity(state: &AppState) {
    let wp_cfg = state.config.read().await.wallpaper.clone();
    let mut wp = state.wallpaper.lock().await;
    let effective = state.activity.lock().await.effective_activity(&wp_cfg);
    wp.on_activity(effective, &wp_cfg).await;
}

fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("OS CSPRNG available");
    hex::encode(bytes)
}

fn load_or_default_config(path: &PathBuf) -> ApogeeConfig {
    if let Ok(raw) = std::fs::read_to_string(path) {
        return parse_config_json(&raw);
    }
    ApogeeConfig::default()
}

fn build_capabilities(local_fonts_dir: &Path) -> DaemonCapabilities {
    DaemonCapabilities {
        platform: platform_id().to_string(),
        wallpaper_worker_available: WallpaperSupervisor::worker_binary_path().is_some(),
        we_workshop_supported: false,
        we_live_capture_supported: false,
        pure_rust_diff: true,
        subpanel_attach_supported: true,
        system_terminal_font: probe_system_terminal_font(),
        recommended_fonts: Some(probe_recommended_fonts_protocol(local_fonts_dir)),
    }
}

async fn get_cached_capabilities(state: &AppState) -> DaemonCapabilities {
    let dir = state.fonts_dir.clone();
    state
        .capabilities_cache
        .get_or_build(move || build_capabilities(&dir))
        .await
}

async fn refresh_cached_capabilities(state: &AppState) -> DaemonCapabilities {
    let dir = state.fonts_dir.clone();
    state
        .capabilities_cache
        .refresh(move || build_capabilities(&dir))
        .await
}

struct FontSyncFlagGuard {
    state: Arc<AppState>,
}

impl Drop for FontSyncFlagGuard {
    fn drop(&mut self) {
        self.state.font_sync_active.store(false, Ordering::Release);
    }
}

fn font_source_label(source: FontInstallSource) -> &'static str {
    match source {
        FontInstallSource::System => "system",
        FontInstallSource::LocalDir => "local-dir",
        FontInstallSource::NotNeeded => "not-needed",
        FontInstallSource::Missing => "missing",
    }
}

fn run_fonts_cli(args: &[String]) {
    let local_fonts = resolve_fonts_dir();
    match args.get(2).map(|s| s.as_str()) {
        Some("status") => {
            let as_json = args[3..].iter().any(|a| a == "--json");
            let statuses = probe_recommended_fonts_protocol(&local_fonts);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "platform": platform_id(),
                        "fontsDir": local_fonts,
                        "recommendedFonts": statuses,
                    }))
                    .unwrap()
                );
            } else {
                println!("Apogee recommended fonts (local dir: {})", local_fonts.display());
                println!("{:<20} {:<20} {:<12} {:>8}", "ID", "FAMILY", "STATUS", "SIZE");
                for font in &statuses {
                    let size_str = if font.source == FontInstallSource::NotNeeded {
                        "-".to_string()
                    } else {
                        format!("~{} MB", font.download_mb)
                    };
                    println!(
                        "{:<20} {:<20} {:<12} {:>8}",
                        font.id,
                        font.family,
                        font_source_label(font.source),
                        size_str
                    );
                }
            }
        }
        Some("sync") => {
            let mut mirror: Option<String> = None;
            let mut force = false;
            let mut idx = 3;
            while idx < args.len() {
                let arg = args[idx].as_str();
                if arg == "--force" {
                    force = true;
                    idx += 1;
                } else if arg == "--mirror" {
                    let Some(val) = args.get(idx + 1) else {
                        eprintln!("error: --mirror requires an https:// URL argument");
                        std::process::exit(2);
                    };
                    mirror = Some(val.clone());
                    idx += 2;
                } else if let Some(val) = arg.strip_prefix("--mirror=") {
                    mirror = Some(val.to_string());
                    idx += 1;
                } else {
                    eprintln!("error: unknown argument '{arg}'");
                    eprintln!("usage: apogee-daemon fonts sync [--mirror <https-url>] [--force]");
                    std::process::exit(2);
                }
            }

            let mut last_phase: Option<(FontSyncPhase, Option<String>)> = None;
            let res = sync_missing_fonts(
                &local_fonts,
                SyncOptions { mirror, force },
                |st| {
                    let key = (st.phase, st.active_font_id.clone());
                    match st.phase {
                        FontSyncPhase::Downloading => {
                            let pct = if st.bytes_total > 0 {
                                (st.bytes_downloaded.saturating_mul(100)) / st.bytes_total
                            } else {
                                0
                            };
                            let id = st.active_font_id.as_deref().unwrap_or("fonts");
                            eprintln!(
                                "[fonts] downloading {id}: {:.1} / {:.1} MiB ({pct}%)",
                                st.bytes_downloaded as f64 / (1024.0 * 1024.0),
                                st.bytes_total as f64 / (1024.0 * 1024.0),
                            );
                        }
                        FontSyncPhase::Verifying if last_phase.as_ref() != Some(&key) => {
                            let id = st.active_font_id.as_deref().unwrap_or("fonts");
                            eprintln!("[fonts] verifying SHA-256 for {id}...");
                        }
                        FontSyncPhase::Extracting if last_phase.as_ref() != Some(&key) => {
                            let id = st.active_font_id.as_deref().unwrap_or("fonts");
                            eprintln!("[fonts] extracting allowlisted weights for {id}...");
                        }
                        _ => {}
                    }
                    last_phase = Some(key);
                },
            );

            match res {
                Ok(final_state) => {
                    if final_state.bytes_total == 0 {
                        println!("All recommended fonts are already satisfied (0 bytes downloaded).");
                    } else {
                        println!(
                            "Font sync completed ({:.1} MiB verified & installed into {}).",
                            final_state.bytes_downloaded as f64 / (1024.0 * 1024.0),
                            local_fonts.display()
                        );
                    }
                    for font in &final_state.fonts {
                        println!("  - {:<18} {}", font.id, font_source_label(font.source));
                    }
                }
                Err(err) => {
                    eprintln!("Font sync failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        _ => {
            eprintln!("usage: apogee-daemon fonts <status [--json] | sync [--mirror <https-url>] [--force]>");
            std::process::exit(2);
        }
    }
}

async fn handle_cors_preflight(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
) -> Response {
    build_preflight_response(&headers, state.port)
}

async fn handle_asset(
    AxumPath(asset_path): AxumPath<String>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    State(state): State<Arc<AppState>>,
) -> Response {
    if let Err(code) = verify_loopback_request(&headers, &query, &state.token, state.port) {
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

/// List available external local font bundles (`GET /fonts`).
async fn handle_fonts_manifest(
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    State(state): State<Arc<AppState>>,
) -> Response {
    if let Err(code) = verify_loopback_request(&headers, &query, &state.token, state.port) {
        return code.into_response();
    }
    build_font_manifest_response(&state.fonts_dir).await
}

/// Hardened constant-memory streaming local font handler (`GET /fonts/{*name}`).
async fn handle_font_file(
    AxumPath(name): AxumPath<String>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    State(state): State<Arc<AppState>>,
) -> Response {
    if let Err(code) = verify_loopback_request(&headers, &query, &state.token, state.port) {
        return code.into_response();
    }
    let if_none_match = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok());
    build_font_response(&state.fonts_dir, &name, if_none_match).await
}

/// Hardened HTTP 206 Range media streamer for Omni Viewer & dynamic video wallpapers.
async fn handle_media_file(
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    State(state): State<Arc<AppState>>,
) -> Response {
    if let Err(code) = verify_loopback_request(&headers, &query, &state.token, state.port) {
        return code.into_response();
    }
    let Some(raw_path) = query.path.as_deref() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let candidate = PathBuf::from(raw_path);
    if !is_safe_media_path(&candidate) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let range_hdr = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    build_media_response(&candidate, range_hdr).await
}

async fn handle_ws_upgrade(
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    State(state): State<Arc<AppState>>,
) -> Response {
    if let Err(code) = verify_loopback_request(&headers, &query, &state.token, state.port) {
        return code.into_response();
    }
    ws.on_upgrade(move |socket| serve_ws(socket, state))
}

async fn serve_ws(socket: WebSocket, state: Arc<AppState>) {
    let (mut sink, mut stream) = socket.split();
    let mut rx = state.broadcast_tx.subscribe();

    // Send initial Welcome frame with SSOT config + cached capabilities + wallpaper status.
    let welcome = {
        let cfg = state.config.read().await.clone();
        let wp = state.wallpaper.lock().await.status.clone();
        let capabilities = get_cached_capabilities(&state).await;
        ServerMessage::Welcome {
            daemon_version: env!("CARGO_PKG_VERSION").to_string(),
            boot_epoch: state.boot_epoch,
            config: cfg,
            capabilities,
            wallpaper: wp,
        }
    };
    if let Ok(text) = serde_json::to_string(&welcome)
        && sink.send(WsMessage::Text(text.into())).await.is_err()
    {
        return;
    }

    let (direct_tx, mut direct_rx) = tokio::sync::mpsc::channel::<ServerMessage>(32);
    let (is_primary_tx, mut is_primary_rx) = watch::channel(false);
    let mut pointer_rx = state.pointer_tx.subscribe();

    let send_task = tokio::spawn(async move {
        let mut is_primary = false;
        loop {
            tokio::select! {
                res = rx.recv() => {
                    match res {
                        Ok(msg) => {
                            if let Ok(t) = serde_json::to_string(&msg)
                                && sink.send(WsMessage::Text(t.into())).await.is_err()
                            {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
                Some(msg) = direct_rx.recv() => {
                    if let Ok(t) = serde_json::to_string(&msg)
                        && sink.send(WsMessage::Text(t.into())).await.is_err() {
                        break;
                    }
                }
                Ok(()) = is_primary_rx.changed() => {
                    is_primary = *is_primary_rx.borrow_and_update();
                    if is_primary {
                        let _ = pointer_rx.borrow_and_update();
                    }
                }
                Ok(()) = pointer_rx.changed(), if is_primary => {
                    let sample_opt = pointer_rx.borrow_and_update().clone();
                    if let Some(sample) = sample_opt {
                        let msg = ServerMessage::HostPointerMoved {
                            inside: sample.inside,
                            client_x_phys: sample.client_x_phys,
                            client_y_phys: sample.client_y_phys,
                            client_w_phys: sample.client_w_phys,
                            client_h_phys: sample.client_h_phys,
                            window_title: sample.window_title,
                        };
                        if let Ok(t) = serde_json::to_string(&msg)
                            && sink.send(WsMessage::Text(t.into())).await.is_err()
                        {
                            break;
                        }
                    }
                }
                else => break,
            }
        }
    });

    let mut registered_window: Option<(String, SurfaceRole, u64)> = None;

    while let Some(Ok(frame)) = stream.next().await {
        let text = match frame {
            WsMessage::Text(text) => text,
            WsMessage::Close(_) => break,
            _ => continue,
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
                let role = surface_role.unwrap_or_default();
                info!(
                    window_id,
                    kernel_version,
                    role = ?role,
                    "renderer kernel connected"
                );
                {
                    let mut agg = state.activity.lock().await;
                    if let Some((prev_id, prev_role, prev_gen)) = registered_window.take()
                        && prev_role == SurfaceRole::Primary
                    {
                        agg.remove_window_generation(&prev_id, prev_gen);
                    }
                    let generation = agg.register_window(window_id.clone(), role);
                    registered_window = Some((window_id, role, generation));
                }
                sync_aggregate_wallpaper_activity(&state).await;
                let snap = state.telemetry.lock().await.snapshot();
                let _ = direct_tx
                    .send(ServerMessage::TelemetrySnapshot { snapshot: snap })
                    .await;
                if let Some(palette) = state.latest_adaptive_palette.read().await.clone() {
                    let _ = direct_tx
                        .send(ServerMessage::AdaptivePaletteUpdated { palette })
                        .await;
                }
                let _ = is_primary_tx.send(role == SurfaceRole::Primary);
                if role == SurfaceRole::Primary {
                    if let Some(probed) = probe_foreground_host_window() {
                        *state.latest_host_focus.write().await = Some(probed.clone());
                        let _ = direct_tx
                            .send(ServerMessage::HostFocusChanged {
                                focused: probed.focused,
                                foreground_title: probed.title,
                            })
                            .await;
                    }
                    if HostPointerTracker::is_supported() {
                        let initial_ptr = state
                            .pointer_tx
                            .borrow()
                            .clone()
                            .unwrap_or_else(HostPointerSample::outside);
                        let _ = direct_tx
                            .send(ServerMessage::HostPointerMoved {
                                inside: initial_ptr.inside,
                                client_x_phys: initial_ptr.client_x_phys,
                                client_y_phys: initial_ptr.client_y_phys,
                                client_w_phys: initial_ptr.client_w_phys,
                                client_h_phys: initial_ptr.client_h_phys,
                                window_title: initial_ptr.window_title,
                            })
                            .await;
                    }
                }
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
                let wallpaper_patched = patch.wallpaper.is_some();
                let (prev_media_path, next_cfg, rev) = {
                    let mut guard = state.config.write().await;
                    let prev_media_path = if wallpaper_patched {
                        guard
                            .wallpaper
                            .source
                            .extractable_media_path()
                            .map(str::to_string)
                    } else {
                        None
                    };
                    guard.apply_patch(patch);
                    let rev = state.config_rev.fetch_add(1, Ordering::Relaxed) + 1;
                    (prev_media_path, guard.clone(), rev)
                };
                if wallpaper_patched {
                    let next_media_path = next_cfg
                        .wallpaper
                        .source
                        .extractable_media_path()
                        .map(str::to_string);
                    let should_clear_adaptive =
                        !has_extractable_media(&next_cfg.wallpaper) || next_media_path != prev_media_path;
                    if should_clear_adaptive {
                        let had_palette = state.latest_adaptive_palette.write().await.take().is_some();
                        if had_palette {
                            let _ = state.broadcast_tx.send(ServerMessage::AdaptivePaletteCleared);
                        }
                    }
                    let mut wp = state.wallpaper.lock().await;
                    wp.sync_config(&next_cfg.wallpaper).await;
                    let effective = state
                        .activity
                        .lock()
                        .await
                        .effective_activity(&next_cfg.wallpaper);
                    wp.on_activity(effective, &next_cfg.wallpaper).await;
                }
                let _ = state.broadcast_tx.send(ServerMessage::ConfigUpdated {
                    config: next_cfg.clone(),
                    revision: rev,
                });
                // Persist off the Tokio async worker thread AFTER releasing `state.config.write()`,
                // serialized strictly by monotonic `rev` so older snapshots never clobber newer ones.
                state
                    .config_persister
                    .persist_ordered(state.config_path.clone(), next_cfg, rev)
                    .await;
            }
            ClientMessage::ActivityChanged { state: activity } => {
                let updated =
                    if let Some((ref win_id, SurfaceRole::Primary, generation)) = registered_window
                    {
                        state
                            .activity
                            .lock()
                            .await
                            .update_activity_generation(win_id, generation, activity)
                    } else {
                        false
                    };
                if updated {
                    sync_aggregate_wallpaper_activity(&state).await;
                }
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
                let tx = direct_tx.clone();
                tokio::spawn(async move {
                    let req_id_log = request_id.clone();
                    match tokio::task::spawn_blocking(move || {
                        compute_repo_file_diff(
                            request_id,
                            &PathBuf::from(repo_root),
                            &file_path,
                            &base_text,
                        )
                    })
                    .await
                    {
                        Ok(result) => {
                            let _ = tx.send(ServerMessage::DiffResult { result }).await;
                        }
                        Err(join_err) => {
                            warn!(request_id = %req_id_log, "diff worker task panicked: {join_err}");
                            let _ = tx
                                .send(ServerMessage::Error {
                                    code: "DIFF_INTERNAL".into(),
                                    message: "internal diff worker failure".into(),
                                })
                                .await;
                        }
                    }
                });
            }
            ClientMessage::Ping { seq } => {
                let _ = direct_tx
                    .send(ServerMessage::Pong {
                        seq,
                        daemon_rss_kb: current_rss_kb(),
                    })
                    .await;
            }
            ClientMessage::SyncFonts { mirror } => {
                if state
                    .font_sync_active
                    .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                    .is_err()
                {
                    let existing = state.latest_font_sync.read().await.clone();
                    let current = match existing {
                        Some(st) => st,
                        None => {
                            let cached_fonts = get_cached_capabilities(&state)
                                .await
                                .recommended_fonts
                                .unwrap_or_default();
                            FontSyncState {
                                phase: FontSyncPhase::Downloading,
                                active_font_id: None,
                                bytes_downloaded: 0,
                                bytes_total: 0,
                                error: None,
                                fonts: cached_fonts,
                            }
                        }
                    };
                    let _ = direct_tx
                        .send(ServerMessage::FontSyncStatus(current))
                        .await;
                    continue;
                }

                let state_sync = Arc::clone(&state);
                let fonts_dir = state.fonts_dir.clone();
                tokio::spawn(async move {
                    let _flag_guard = FontSyncFlagGuard {
                        state: Arc::clone(&state_sync),
                    };
                    let (prog_tx, mut prog_rx) =
                        tokio::sync::mpsc::unbounded_channel::<FontSyncState>();

                    let state_fwd = Arc::clone(&state_sync);
                    let forward_handle = tokio::spawn(async move {
                        while let Some(sync_state) = prog_rx.recv().await {
                            if !sync_state.fonts.is_empty() {
                                state_fwd
                                    .capabilities_cache
                                    .update_recommended_fonts(sync_state.fonts.clone())
                                    .await;
                            }
                            *state_fwd.latest_font_sync.write().await = Some(sync_state.clone());
                            let _ = state_fwd
                                .broadcast_tx
                                .send(ServerMessage::FontSyncStatus(sync_state));
                        }
                    });

                    let blocking_res = tokio::task::spawn_blocking(move || {
                        sync_missing_fonts(
                            &fonts_dir,
                            SyncOptions {
                                mirror,
                                force: false,
                            },
                            move |sync_state| {
                                let _ = prog_tx.send(sync_state);
                            },
                        )
                    })
                    .await;

                    let _ = forward_handle.await;

                    // Refresh cached capabilities off-thread after sync completes/fails so new
                    // primary and sub-panel WS connections observe the updated font state.
                    let refreshed_caps = refresh_cached_capabilities(&state_sync).await;

                    if let Err(join_err) = blocking_res {
                        warn!("font sync worker task panicked: {join_err}");
                        let failed = FontSyncState {
                            phase: FontSyncPhase::Failed,
                            active_font_id: None,
                            bytes_downloaded: 0,
                            bytes_total: 0,
                            error: Some("internal font sync worker failure".to_string()),
                            fonts: refreshed_caps.recommended_fonts.unwrap_or_default(),
                        };
                        *state_sync.latest_font_sync.write().await = Some(failed.clone());
                        let _ = state_sync
                            .broadcast_tx
                            .send(ServerMessage::FontSyncStatus(failed));
                    }
                });
            }
        }
    }

    send_task.abort();
    if let Some((win_id, SurfaceRole::Primary, generation)) = registered_window.take() {
        let removed = state
            .activity
            .lock()
            .await
            .remove_window_generation(&win_id, generation);
        if removed {
            sync_aggregate_wallpaper_activity(&state).await;
        }
    }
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
    let dev_host_origin = std::env::var("APOGEE_DEV_HOST_ORIGIN").ok();
    let mut logged_unmatched_port: Option<u16> = None;
    let mut last_event_wake: Option<tokio::time::Instant> = None;

    loop {
        if *shutdown_rx.borrow() {
            break;
        }

        if let Some(endpoint) = discover_active_endpoint() {
            let mut merged: HashMap<String, DiscoveredTarget> = HashMap::new();
            let mut discovery_ok = false;
            let mut seen_raw_ids: HashSet<String> = HashSet::new();
            let mut unmatched_samples: Vec<String> = Vec::new();

            if let Ok(direct_raw) = list_raw_targets(endpoint.port).await {
                discovery_ok = true;
                for raw in direct_raw {
                    let is_new = seen_raw_ids.insert(raw.id.clone());
                    if let Some(role) = classify_target_with_dev_origin(
                        &raw,
                        Some(&gateway_origin),
                        dev_host_origin.as_deref(),
                    ) {
                        merged.insert(
                            raw.id.clone(),
                            DiscoveredTarget {
                                id: raw.id,
                                target_type: raw.target_type,
                                title: raw.title,
                                url: raw.url,
                                role,
                                web_socket_debugger_url: raw.web_socket_debugger_url,
                            },
                        );
                    } else if is_new && unmatched_samples.len() < 4 {
                        unmatched_samples.push(format!(
                            "[{}] {:?} ({})",
                            raw.target_type, raw.title, raw.url
                        ));
                    }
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
                            if let Err(e) = arc.set_discover_targets(true).await {
                                warn!("Target.setDiscoverTargets failed (polling fallback active): {e}");
                            }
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
                                let is_new = seen_raw_ids.insert(raw.id.clone());
                                if let Some(role) = classify_target_with_dev_origin(
                                    &raw,
                                    Some(&gateway_origin),
                                    dev_host_origin.as_deref(),
                                ) {
                                    merged.entry(raw.id.clone()).or_insert(DiscoveredTarget {
                                        id: raw.id,
                                        target_type: raw.target_type,
                                        title: raw.title,
                                        url: raw.url,
                                        role,
                                        web_socket_debugger_url: raw.web_socket_debugger_url,
                                    });
                                } else if is_new && unmatched_samples.len() < 4 {
                                    unmatched_samples.push(format!(
                                        "[{}] {:?} ({})",
                                        raw.target_type, raw.title, raw.url
                                    ));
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
                if merged.is_empty() && !seen_raw_ids.is_empty() {
                    if logged_unmatched_port != Some(endpoint.port) {
                        info!(
                            port = endpoint.port,
                            raw_targets = seen_raw_ids.len(),
                            sample = %unmatched_samples.join("; "),
                            "CDP targets discovered on port, but 0 matched attach allowlist"
                        );
                        logged_unmatched_port = Some(endpoint.port);
                    }
                } else if !merged.is_empty() {
                    logged_unmatched_port = None;
                }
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
                logged_unmatched_port = None;
                fsm = fsm.on_failure();
            }
        } else {
            attached_targets.lock().await.clear();
            browser_conn = None;
            logged_unmatched_port = None;
            fsm = fsm.on_failure();
        }

        let target_notify = browser_conn
            .as_ref()
            .map(|(_, s)| s.target_change_notifier());
        tokio::select! {
            _ = tokio::time::sleep(fsm.next_delay()) => {}
            _ = async {
                if let Some(ref notify) = target_notify {
                    notify.notified().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                // Coalesce bursty Target.targetCreated/InfoChanged events (30ms settle,
                // >= 150ms pacing between event-triggered rescans) for < 50ms sub-panel attach.
                let now = tokio::time::Instant::now();
                let mut wait = std::time::Duration::from_millis(30);
                if let Some(prev) = last_event_wake {
                    let min_gap = std::time::Duration::from_millis(150);
                    let elapsed = now.saturating_duration_since(prev);
                    if elapsed < min_gap {
                        wait = wait.max(min_gap - elapsed);
                    }
                }
                tokio::select! {
                    _ = tokio::time::sleep(wait) => {
                        last_event_wake = Some(tokio::time::Instant::now());
                    }
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                }
            }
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
    init_process_dpi_awareness();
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
            let local_fonts = resolve_fonts_dir();
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "platform": platform_id(),
                    "configDir": cfg_dir,
                    "fontsDir": local_fonts,
                    "activeCdpPort": discover_active_port(),
                    "daemonRssKb": current_rss_kb(),
                    "capabilities": build_capabilities(&local_fonts),
                }))
                .unwrap()
            );
            return;
        }
        Some("fonts") => {
            run_fonts_cli(&args);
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
    let (pointer_tx, _) = watch::channel::<Option<HostPointerSample>>(None);
    let (wp_tx, mut wp_rx) = broadcast::channel::<WorkerUpdate>(32);

    let mut supervisor = WallpaperSupervisor::new(wp_tx);
    supervisor.sync_config(&initial_cfg.wallpaper).await;

    let dev_assets_dir = std::env::var("APOGEE_ASSETS_DIR").ok().map(PathBuf::from);
    let local_fonts_dir = resolve_fonts_dir();
    let state = Arc::new(AppState {
        port: local_addr.port(),
        token: token.clone(),
        boot_epoch,
        config_path: cfg_path,
        config: RwLock::new(initial_cfg),
        config_rev: AtomicU64::new(1),
        config_persister: OrderedConfigPersister::new(),
        capabilities_cache: CapabilitiesCache::new(),
        telemetry: Mutex::new(TelemetryCollector::new(512_000)),
        wallpaper: Mutex::new(supervisor),
        latest_adaptive_palette: RwLock::new(None),
        latest_host_focus: RwLock::new(None),
        pointer_tx: pointer_tx.clone(),
        activity: Mutex::new(WindowActivityAggregator::new()),
        broadcast_tx: broadcast_tx.clone(),
        dev_assets_dir,
        fonts_dir: local_fonts_dir,
        font_sync_active: AtomicBool::new(false),
        latest_font_sync: RwLock::new(None),
    });

    // Warm capabilities cache off Tokio async workers before accepting WS connections.
    let _ = get_cached_capabilities(&state).await;

    // Forward worker wallpaper status & adaptive palette updates to all connected renderer windows.
    let state_wp = Arc::clone(&state);
    tokio::spawn(async move {
        loop {
            match wp_rx.recv().await {
                Ok(WorkerUpdate::Status(status)) => {
                    state_wp.wallpaper.lock().await.status = status.clone();
                    let _ = state_wp
                        .broadcast_tx
                        .send(ServerMessage::WallpaperState { status });
                }
                Ok(WorkerUpdate::AdaptivePalette(palette)) => {
                    let should_broadcast = {
                        let mut guard = state_wp.latest_adaptive_palette.write().await;
                        let changed = guard.as_ref() != Some(&palette);
                        *guard = Some(palette.clone());
                        changed
                    };
                    if should_broadcast {
                        let _ = state_wp
                            .broadcast_tx
                            .send(ServerMessage::AdaptivePaletteUpdated { palette });
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    let attached_targets: AttachedTargetMap = Arc::new(Mutex::new(HashMap::new()));
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    // Lightweight OS foreground-window tracker (only active while >= 1 primary window is connected).
    // Allows renderers to distinguish clicks inside sibling Electron `WebContentsView` surfaces
    // (such as Antigravity's Built-in Browser) from true OS window blur.
    let state_focus = Arc::clone(&state);
    let mut focus_shutdown_rx = shutdown_rx.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_millis(200));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = focus_shutdown_rx.changed() => {
                    if *focus_shutdown_rx.borrow() {
                        break;
                    }
                }
                _ = interval.tick() => {
                    if state_focus.activity.lock().await.primary_window_count() == 0 {
                        continue;
                    }
                    let Some(fw) = probe_foreground_host_window() else {
                        break;
                    };
                    let changed = {
                        let mut guard = state_focus.latest_host_focus.write().await;
                        let is_diff = guard.as_ref() != Some(&fw);
                        if is_diff {
                            *guard = Some(fw.clone());
                        }
                        is_diff
                    };
                    if changed {
                        let _ = state_focus.broadcast_tx.send(ServerMessage::HostFocusChanged {
                            focused: fw.focused,
                            foreground_title: fw.title,
                        });
                    }
                }
            }
        }
    });

    // Adaptive OS-level host window pointer stream (Windows Win32 FFI; parked at 0 Hz when no
    // primary window is connected, 30 Hz low-power idle check, 120 Hz while actively moving inside
    // an unoccluded Antigravity window — focused or unfocused — with delta-only watch coalescing).
    if HostPointerTracker::is_supported() {
        let state_ptr = Arc::clone(&state);
        let mut ptr_shutdown_rx = shutdown_rx.clone();
        tokio::spawn(async move {
            let mut tracker = HostPointerTracker::new();
            let mut last_emitted: Option<HostPointerSample> = None;
            let mut last_active_move = std::time::Instant::now()
                .checked_sub(std::time::Duration::from_secs(10))
                .unwrap_or_else(std::time::Instant::now);

            loop {
                let primary_count = state_ptr.activity.lock().await.primary_window_count();
                let sleep_dur = if primary_count == 0 {
                    std::time::Duration::from_millis(200)
                } else {
                    let Some(sample) = tracker.poll() else {
                        break;
                    };
                    let changed = last_emitted.as_ref() != Some(&sample);
                    if changed {
                        if sample.inside {
                            last_active_move = std::time::Instant::now();
                        }
                        last_emitted = Some(sample.clone());
                        let _ = state_ptr.pointer_tx.send(Some(sample));
                    }
                    let is_active = last_emitted.as_ref().is_some_and(|s| s.inside)
                        && last_active_move.elapsed() < std::time::Duration::from_millis(300);
                    if is_active {
                        std::time::Duration::from_millis(8)
                    } else {
                        std::time::Duration::from_millis(33)
                    }
                };

                tokio::select! {
                    _ = ptr_shutdown_rx.changed() => {
                        if *ptr_shutdown_rx.borrow() {
                            break;
                        }
                    }
                    _ = tokio::time::sleep(sleep_dur) => {}
                }
            }
        });
    }

    // Background CDP attachment supervisor (primary workbenches + isolated local sub-panels).
    let supervisor_handle = tokio::spawn(run_cdp_supervisor(
        gateway_origin.clone(),
        token.clone(),
        boot_epoch,
        Arc::clone(&attached_targets),
        shutdown_rx,
    ));

    let router = Router::new()
        .route("/assets/{*path}", get(handle_asset).options(handle_cors_preflight))
        .route("/fonts", get(handle_fonts_manifest).options(handle_cors_preflight))
        .route("/fonts/{*name}", get(handle_font_file).options(handle_cors_preflight))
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
