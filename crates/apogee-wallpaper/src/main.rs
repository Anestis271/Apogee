//! `apogee-wallpaper` — Physically isolated OS worker process for Static, Video, and Wallpaper Engine media,
//! plus out-of-process pure-Rust OKLCH dominant color extraction.
//!
//! Design invariants:
//! - Spawned lazily by `apogee-daemon` ONLY when `config.wallpaper.enabled == true`.
//! - Killed cleanly when disabled (`0 B` RAM, `0%` CPU).
//! - Immediately drops to `0 FPS` on receiving `WorkerCommand::Pause` (driven by `PerfGovernor`
//!   during chat streaming, scrolling, or window blur).
//! - Zero renderer main-thread pixel readback: static image / video first-frame OKLCH extraction
//!   runs exclusively inside this worker process via `ffmpeg` (`64×36` RGB24).

use apogee_platform::is_safe_media_path;
use apogee_protocol::{AdaptivePalette, WallpaperConfig, WallpaperSource, WallpaperStatus};
use apogee_wallpaper::oklch::extract_adaptive_palette_from_file;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum WorkerCommand {
    Configure { config: WallpaperConfig },
    Pause { #[allow(dead_code)] reason: String },
    Resume,
    BakeLoop { workshop_id: String, duration_secs: u8 },
    Shutdown,
}

#[derive(Debug, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
enum WorkerEvent {
    Ready { platform: String, live_capture: bool },
    State { status: WallpaperStatus },
    AdaptivePalette { palette: AdaptivePalette },
    Error { message: String },
}

/// Cross-platform wallpaper backend abstraction.
trait WallpaperProvider: Send {
    fn backend_name(&self) -> &'static str;
    fn configure(&mut self, cfg: &WallpaperConfig) -> WallpaperStatus;
    fn set_paused(&mut self, paused: bool) -> WallpaperStatus;
}

struct UnifiedWallpaperProvider {
    config: WallpaperConfig,
    paused: bool,
}

impl UnifiedWallpaperProvider {
    fn new() -> Self {
        Self {
            config: WallpaperConfig::default(),
            paused: true,
        }
    }

    fn build_status(&self) -> WallpaperStatus {
        let (backend, media_url) = match &self.config.source {
            WallpaperSource::None => ("idle".to_string(), None),
            WallpaperSource::StaticImage { path } => (
                "static-image".to_string(),
                Some(format!("/media/file?path={}", url_encode(path))),
            ),
            WallpaperSource::VideoLoop { path } => (
                "video-range-hwdec".to_string(),
                Some(format!("/media/file?path={}", url_encode(path))),
            ),
            WallpaperSource::WallpaperEngineBaked {
                baked_video_path, ..
            } => (
                "we-baked-hwdec".to_string(),
                Some(format!("/media/file?path={}", url_encode(baked_video_path))),
            ),
            WallpaperSource::WallpaperEngineLive { workshop_id, .. } => {
                let platform_backend = if cfg!(target_os = "windows") {
                    "we-live-wgc"
                } else if cfg!(target_os = "linux") {
                    "we-live-linux-we"
                } else {
                    "we-live-sckit"
                };
                (
                    platform_backend.to_string(),
                    Some(format!("/media/live-scene/{workshop_id}")),
                )
            }
            WallpaperSource::OnboardingAmbientGlow => {
                ("procedural-onboarding-glow".to_string(), None)
            }
            WallpaperSource::CharacterSeaRipple => {
                ("procedural-char-sea-ripple".to_string(), None)
            }
        };

        let active_fps = if !self.config.enabled
            || self.paused
            || matches!(
                self.config.source,
                WallpaperSource::None
                    | WallpaperSource::StaticImage { .. }
                    | WallpaperSource::OnboardingAmbientGlow
                    | WallpaperSource::CharacterSeaRipple
            ) {
            0
        } else {
            self.config.max_fps
        };

        WallpaperStatus {
            worker_running: true,
            paused: self.paused || !self.config.enabled,
            active_fps,
            media_url,
            backend,
            last_error: None,
        }
    }
}

impl WallpaperProvider for UnifiedWallpaperProvider {
    fn backend_name(&self) -> &'static str {
        if cfg!(target_os = "windows") {
            "windows-wgc+range"
        } else if cfg!(target_os = "macos") {
            "macos-sckit+range"
        } else {
            "linux-pipewire+range"
        }
    }

    fn configure(&mut self, cfg: &WallpaperConfig) -> WallpaperStatus {
        self.config = cfg.clone();
        if !cfg.enabled {
            self.paused = true;
        }
        self.build_status()
    }

    fn set_paused(&mut self, paused: bool) -> WallpaperStatus {
        self.paused = paused;
        self.build_status()
    }
}

fn extractable_media_path(cfg: &WallpaperConfig) -> Option<&str> {
    if !cfg.enabled {
        return None;
    }
    match &cfg.source {
        WallpaperSource::StaticImage { path } | WallpaperSource::VideoLoop { path } => {
            Some(path.as_str())
        }
        WallpaperSource::WallpaperEngineBaked {
            baked_video_path, ..
        } => Some(baked_video_path.as_str()),
        WallpaperSource::None
        | WallpaperSource::WallpaperEngineLive { .. }
        | WallpaperSource::OnboardingAmbientGlow
        | WallpaperSource::CharacterSeaRipple => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct MediaFingerprint {
    canonical_path: PathBuf,
    len: u64,
    modified_nanos: u128,
}

fn media_fingerprint(raw: &str) -> Option<MediaFingerprint> {
    let candidate = Path::new(raw);
    if !is_safe_media_path(candidate) {
        return None;
    }
    let canonical_path = std::fs::canonicalize(candidate).ok()?;
    let meta = std::fs::metadata(&canonical_path).ok()?;
    let modified_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some(MediaFingerprint {
        canonical_path,
        len: meta.len(),
        modified_nanos,
    })
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{b:02X}"));
            }
        }
    }
    out
}

async fn emit(stdout: &mut tokio::io::Stdout, event: &WorkerEvent) {
    if let Ok(mut line) = serde_json::to_string(event) {
        line.push('\n');
        let _ = stdout.write_all(line.as_bytes()).await;
        let _ = stdout.flush().await;
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut stdout = tokio::io::stdout();
    let stdin = tokio::io::stdin();
    let mut lines = BufReader::new(stdin).lines();
    let mut provider = UnifiedWallpaperProvider::new();

    let (palette_tx, mut palette_rx) = mpsc::channel::<(u64, MediaFingerprint, AdaptivePalette)>(4);
    let mut extraction_gen: u64 = 0;
    let mut in_flight: Option<JoinHandle<()>> = None;
    let mut last_emitted: Option<MediaFingerprint> = None;

    emit(
        &mut stdout,
        &WorkerEvent::Ready {
            platform: apogee_platform::platform_id().to_string(),
            live_capture: cfg!(any(target_os = "windows", target_os = "linux", target_os = "macos")),
        },
    )
    .await;

    loop {
        tokio::select! {
            maybe_palette = palette_rx.recv() => {
                if let Some((generation, fp, palette)) = maybe_palette
                    && generation == extraction_gen
                {
                    last_emitted = Some(fp);
                    emit(&mut stdout, &WorkerEvent::AdaptivePalette { palette }).await;
                }
            }
            next_line = lines.next_line() => {
                let Ok(Some(line)) = next_line else {
                    break;
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                match serde_json::from_str::<WorkerCommand>(trimmed) {
                    Ok(WorkerCommand::Configure { config }) => {
                        let status = provider.configure(&config);
                        emit(&mut stdout, &WorkerEvent::State { status }).await;

                        if let Some(raw_path) = extractable_media_path(&config) {
                            if let Some(fp) = media_fingerprint(raw_path) {
                                if last_emitted.as_ref() != Some(&fp) {
                                    if let Some(handle) = in_flight.take() {
                                        handle.abort();
                                    }
                                    extraction_gen = extraction_gen.wrapping_add(1);
                                    let generation = extraction_gen;
                                    let tx = palette_tx.clone();
                                    in_flight = Some(tokio::spawn(async move {
                                        if let Ok(palette) =
                                            extract_adaptive_palette_from_file(&fp.canonical_path)
                                                .await
                                        {
                                            let _ = tx.send((generation, fp, palette)).await;
                                        }
                                    }));
                                }
                            } else {
                                if let Some(handle) = in_flight.take() {
                                    handle.abort();
                                }
                                extraction_gen = extraction_gen.wrapping_add(1);
                                last_emitted = None;
                            }
                        } else {
                            if let Some(handle) = in_flight.take() {
                                handle.abort();
                            }
                            extraction_gen = extraction_gen.wrapping_add(1);
                            last_emitted = None;
                        }
                    }
                    Ok(WorkerCommand::Pause { .. }) => {
                        // Hard pause: capture/decode halts immediately (0 FPS) when host is streaming/scrolling/blurred.
                        let status = provider.set_paused(true);
                        emit(&mut stdout, &WorkerEvent::State { status }).await;
                    }
                    Ok(WorkerCommand::Resume) => {
                        let status = provider.set_paused(false);
                        emit(&mut stdout, &WorkerEvent::State { status }).await;
                    }
                    Ok(WorkerCommand::BakeLoop {
                        workshop_id,
                        duration_secs,
                    }) => {
                        let _ = (workshop_id, duration_secs, provider.backend_name());
                        let status = provider.build_status();
                        emit(&mut stdout, &WorkerEvent::State { status }).await;
                    }
                    Ok(WorkerCommand::Shutdown) => break,
                    Err(e) => {
                        emit(
                            &mut stdout,
                            &WorkerEvent::Error {
                                message: format!("invalid worker command: {e}"),
                            },
                        )
                        .await;
                    }
                }
            }
        }
    }

    if let Some(handle) = in_flight.take() {
        handle.abort();
    }
}
