use apogee_protocol::{ActivityState, AdaptivePalette, WallpaperConfig, WallpaperSource, WallpaperStatus};
use serde_json::json;
use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::broadcast;
use tracing::{info, warn};

/// Events emitted by the out-of-process `apogee-wallpaper` worker over stdout JSON-lines.
#[derive(Debug, Clone)]
pub enum WorkerUpdate {
    Status(WallpaperStatus),
    AdaptivePalette(AdaptivePalette),
}

/// Supervises the physically isolated `apogee-wallpaper` OS child process.
/// When no media-backed stage is active (`None` or procedural `AuroraRipple`),
/// no worker process exists (`0 B` RAM, `0%` CPU).
pub struct WallpaperSupervisor {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    pub status: WallpaperStatus,
    events_tx: broadcast::Sender<WorkerUpdate>,
}

impl WallpaperSupervisor {
    pub fn new(events_tx: broadcast::Sender<WorkerUpdate>) -> Self {
        Self {
            child: None,
            stdin: None,
            status: WallpaperStatus::default(),
            events_tx,
        }
    }

    pub fn worker_binary_path() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        let name = if cfg!(target_os = "windows") {
            "apogee-wallpaper.exe"
        } else {
            "apogee-wallpaper"
        };
        let sibling = exe.with_file_name(name);
        sibling.exists().then_some(sibling)
    }

    pub async fn sync_config(&mut self, cfg: &WallpaperConfig) {
        if !cfg.source.is_media_backed() {
            let next_status = match cfg.source {
                WallpaperSource::AuroraRipple => WallpaperStatus {
                    worker_running: false,
                    paused: false,
                    active_fps: 0,
                    media_url: None,
                    backend: "procedural-aurora-ripple".to_string(),
                    last_error: None,
                },
                _ => WallpaperStatus::default(),
            };
            self.stop_with_status(next_status).await;
            return;
        }
        if let Some(child) = self.child.as_mut()
            && child.try_wait().ok().flatten().is_some()
        {
            self.child = None;
            self.stdin = None;
        }
        if self.child.is_none()
            && let Err(e) = self.spawn().await
        {
            self.status = WallpaperStatus {
                worker_running: false,
                paused: true,
                active_fps: 0,
                backend: "unavailable".to_string(),
                last_error: Some(e),
                ..WallpaperStatus::default()
            };
            let _ = self.events_tx.send(WorkerUpdate::Status(self.status.clone()));
            return;
        }
        self.send_json(&json!({ "cmd": "configure", "config": cfg })).await;
    }

    pub async fn on_activity(&mut self, state: ActivityState, cfg: &WallpaperConfig) {
        if !cfg.source.is_media_backed() || self.child.is_none() {
            return;
        }
        let should_pause = match state {
            ActivityState::Blurred | ActivityState::Hidden => cfg.pause_on_blur,
            ActivityState::Streaming | ActivityState::Scrolling => cfg.pause_on_streaming,
            _ => false,
        };
        if should_pause {
            self.send_json(&json!({ "cmd": "pause", "reason": format!("{state:?}") }))
                .await;
        } else {
            self.send_json(&json!({ "cmd": "resume" })).await;
        }
    }

    async fn spawn(&mut self) -> Result<(), String> {
        let bin = Self::worker_binary_path()
            .ok_or_else(|| "apogee-wallpaper binary not found alongside apogee-daemon".to_string())?;
        info!(path = %bin.display(), "spawning isolated apogee-wallpaper worker");

        let mut cmd = Command::new(&bin);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| format!("spawn failed: {e}"))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();

        if let Some(out) = stdout {
            let tx = self.events_tx.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(out).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) else {
                        continue;
                    };
                    match val.get("event").and_then(|v| v.as_str()) {
                        Some("state") => {
                            if let Some(st_val) = val.get("status")
                                && let Ok(status) =
                                    serde_json::from_value::<WallpaperStatus>(st_val.clone())
                            {
                                let _ = tx.send(WorkerUpdate::Status(status));
                            }
                        }
                        Some("adaptive_palette") => {
                            if let Some(pal_val) = val.get("palette")
                                && let Ok(palette) =
                                    serde_json::from_value::<AdaptivePalette>(pal_val.clone())
                            {
                                let _ = tx.send(WorkerUpdate::AdaptivePalette(palette));
                            }
                        }
                        _ => {}
                    }
                }
            });
        }

        self.child = Some(child);
        self.stdin = stdin;
        Ok(())
    }

    async fn send_json(&mut self, value: &serde_json::Value) {
        if let Some(stdin) = self.stdin.as_mut()
            && let Ok(mut line) = serde_json::to_string(value)
        {
            line.push('\n');
            if let Err(e) = stdin.write_all(line.as_bytes()).await {
                warn!("failed writing to wallpaper worker: {e}");
            } else {
                let _ = stdin.flush().await;
            }
        }
    }

    async fn stop_with_status(&mut self, next_status: WallpaperStatus) {
        if self.child.is_some() {
            info!("stopping apogee-wallpaper worker (0 B idle policy)");
            self.send_json(&json!({ "cmd": "shutdown" })).await;
            self.stdin = None;
            if let Some(mut child) = self.child.take() {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await;
                let _ = child.kill().await;
            }
        }
        if self.status != next_status {
            self.status = next_status;
            let _ = self.events_tx.send(WorkerUpdate::Status(self.status.clone()));
        }
    }

    pub async fn stop(&mut self) {
        self.stop_with_status(WallpaperStatus::default()).await;
    }
}
