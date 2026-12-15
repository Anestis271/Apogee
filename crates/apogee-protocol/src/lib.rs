use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Identifies whether a connected renderer target is a primary workbench window
/// or an isolated sub-panel (`webview` / OOPIF `iframe`, e.g., Swarm UI or artifact pane).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum SurfaceRole {
    #[default]
    Primary,
    SubPanel,
}

/// Stable identifier for decoupled frontend plugins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum PluginId {
    ThemeOptics,
    Console,
    HostI18n,
    TelemetryHud,
    EffortSlider,
    Workbench,
    OmniViewer,
    ChatMode,
    Wallpaper,
    Mascot,
}

/// Plugin scheduling priority tier enforced by `PerfGovernor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum PluginTier {
    /// Core CSS/adapter/event hub; never suspended.
    Core,
    /// Interactive productivity modules; never starved, skips chat body during streaming.
    Workbench,
    /// Heavy ambient visuals (wallpaper, mascot, aura); hard-paused to 0 FPS during streaming/scrolling/blur.
    Ambient,
}

/// Curated architectural palettes (no nested card clutter).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum PaletteId {
    #[default]
    ZenithDark,
    GraphiteWarm,
    AlabasterLight,
    PorcelainCool,
}

/// Sidebar frosted-glass strategy over full-bleed wallpaper.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum GlassStrategy {
    /// Zero real-time backdrop-filter over video: uses pre-blurred low-res backing + crisp hairline + scrim.
    #[default]
    Prebaked,
    /// Opt-in native `backdrop-filter` strictly bounded to the outer sidebar container only.
    NativeBackdrop,
    /// Pure opaque/translucent tonal surface (lowest possible GPU cost).
    Flat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum MotionTier {
    Off,
    Reduced,
    #[default]
    Precision,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThemeConfig {
    pub palette: PaletteId,
    pub follow_host_scheme: bool,
    pub motion: MotionTier,
    pub horizon_aura: bool,
    pub smooth_caret: bool,
    pub streaming_ink_fade: bool,
    /// Main reading canvas scrim opacity over dynamic background (`0.0` .. `1.0`).
    pub canvas_scrim_opacity: f32,
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            palette: PaletteId::ZenithDark,
            follow_host_scheme: true,
            motion: MotionTier::Precision,
            horizon_aura: true,
            smooth_caret: true,
            streaming_ink_fade: true,
            canvas_scrim_opacity: 0.84,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum WallpaperSource {
    #[default]
    None,
    StaticImage {
        path: String,
    },
    VideoLoop {
        path: String,
    },
    WallpaperEngineBaked {
        workshop_id: String,
        baked_video_path: String,
    },
    WallpaperEngineLive {
        workshop_id: String,
        scene_title: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperConfig {
    pub enabled: bool,
    pub source: WallpaperSource,
    pub sidebar_glass: GlassStrategy,
    pub opacity: f32,
    pub blur_px: u8,
    pub max_fps: u8,
    pub pause_on_blur: bool,
    pub pause_on_streaming: bool,
}

impl Default for WallpaperConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            source: WallpaperSource::None,
            sidebar_glass: GlassStrategy::Prebaked,
            opacity: 1.0,
            blur_px: 16,
            max_fps: 30,
            pause_on_blur: true,
            pause_on_streaming: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MascotConfig {
    pub enabled: bool,
    pub variant: String,
    pub stackable: bool,
    pub pause_on_streaming: bool,
}

impl Default for MascotConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            variant: "deepy".to_string(),
            stackable: true,
            pause_on_streaming: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct I18nConfig {
    pub enabled: bool,
    pub locale: String,
    pub localize_swarm: bool,
}

impl Default for I18nConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            locale: "zh-CN".to_string(),
            localize_swarm: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryConfig {
    pub enabled: bool,
    pub show_home_dashboard: bool,
    pub show_quota_bar: bool,
}

impl Default for TelemetryConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            show_home_dashboard: true,
            show_quota_bar: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchConfig {
    pub effort_slider: bool,
    pub inline_diff: bool,
    pub omni_viewer: bool,
    pub chat_mode: bool,
    pub code_folding: bool,
    pub rail_outline: bool,
    pub context_menu_btw: bool,
    pub composer_draft_guard: bool,
    pub project_partitions: bool,
}

impl Default for WorkbenchConfig {
    fn default() -> Self {
        Self {
            effort_slider: true,
            inline_diff: true,
            omni_viewer: true,
            chat_mode: false,
            code_folding: true,
            rail_outline: true,
            context_menu_btw: true,
            composer_draft_guard: true,
            project_partitions: false,
        }
    }
}

/// Root SSOT configuration for Apogee (远地点).
/// Explicitly excludes third-party AI API keys/endpoints, context vial, and 3D keyboard picker.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ApogeeConfig {
    pub schema_version: u32,
    pub theme: ThemeConfig,
    pub wallpaper: WallpaperConfig,
    pub mascot: MascotConfig,
    pub i18n: I18nConfig,
    pub telemetry: TelemetryConfig,
    pub workbench: WorkbenchConfig,
}

impl Default for ApogeeConfig {
    fn default() -> Self {
        Self {
            schema_version: 1,
            theme: ThemeConfig::default(),
            wallpaper: WallpaperConfig::default(),
            mascot: MascotConfig::default(),
            i18n: I18nConfig::default(),
            telemetry: TelemetryConfig::default(),
            workbench: WorkbenchConfig::default(),
        }
    }
}

/// Partial update patch sent from Apogee Console to `apogee-daemon`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct ApogeeConfigPatch {
    #[ts(optional)]
    pub theme: Option<ThemeConfig>,
    #[ts(optional)]
    pub wallpaper: Option<WallpaperConfig>,
    #[ts(optional)]
    pub mascot: Option<MascotConfig>,
    #[ts(optional)]
    pub i18n: Option<I18nConfig>,
    #[ts(optional)]
    pub telemetry: Option<TelemetryConfig>,
    #[ts(optional)]
    pub workbench: Option<WorkbenchConfig>,
}

impl ApogeeConfig {
    pub fn apply_patch(&mut self, patch: ApogeeConfigPatch) {
        if let Some(mut theme) = patch.theme {
            theme.canvas_scrim_opacity = theme.canvas_scrim_opacity.clamp(0.0, 1.0);
            self.theme = theme;
        }
        if let Some(mut wallpaper) = patch.wallpaper {
            wallpaper.opacity = wallpaper.opacity.clamp(0.0, 1.0);
            wallpaper.blur_px = wallpaper.blur_px.min(48);
            wallpaper.max_fps = wallpaper.max_fps.clamp(1, 60);
            self.wallpaper = wallpaper;
        }
        if let Some(mascot) = patch.mascot {
            self.mascot = mascot;
        }
        if let Some(i18n) = patch.i18n {
            self.i18n = i18n;
        }
        if let Some(telemetry) = patch.telemetry {
            self.telemetry = telemetry;
        }
        if let Some(workbench) = patch.workbench {
            self.workbench = workbench;
        }
    }
}

/// Real-time renderer activity reported by `PerfGovernor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum ActivityState {
    #[default]
    Active,
    Typing,
    Scrolling,
    Streaming,
    Idle,
    Blurred,
    Hidden,
}

impl ActivityState {
    /// Whether Tier-2 heavy visuals (dynamic wallpaper, mascot) MUST pause to 0 FPS.
    pub const fn should_suspend_ambient(self) -> bool {
        matches!(
            self,
            Self::Scrolling | Self::Streaming | Self::Blurred | Self::Hidden
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DaemonCapabilities {
    pub platform: String,
    pub wallpaper_worker_available: bool,
    pub we_live_capture_supported: bool,
    pub pure_rust_diff: bool,
    pub subpanel_attach_supported: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperStatus {
    pub worker_running: bool,
    pub paused: bool,
    pub active_fps: u8,
    pub media_url: Option<String>,
    pub preblur_url: Option<String>,
    pub backend: String,
    pub last_error: Option<String>,
}

impl Default for WallpaperStatus {
    fn default() -> Self {
        Self {
            worker_running: false,
            paused: true,
            active_fps: 0,
            media_url: None,
            preblur_url: None,
            backend: "off".to_string(),
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    pub label: String,
    pub used_pct: f32,
    #[ts(type = "number")]
    pub resets_in_secs: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySnapshot {
    #[ts(type = "number")]
    pub context_tokens: u64,
    #[ts(type = "number")]
    pub context_limit: u64,
    pub cache_hit_pct: f32,
    pub active_model: Option<String>,
    pub quota_5h: Option<QuotaWindow>,
    pub quota_weekly: Option<QuotaWindow>,
    #[ts(type = "number")]
    pub daemon_rss_kb: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub tag: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DiffResult {
    pub request_id: String,
    pub file_path: String,
    pub added: u32,
    pub removed: u32,
    pub lines: Vec<DiffLine>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "cmd", rename_all = "kebab-case")]
pub enum WallpaperCommand {
    ScanWorkshop,
    BakeLoop { workshop_id: String, duration_secs: u8 },
    ForcePause,
    ForceResume,
}

/// Messages sent from Renderer Kernel -> Rust Daemon over `/ws`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    Hello {
        window_id: String,
        kernel_version: String,
        #[serde(default)]
        #[ts(optional)]
        surface_role: Option<SurfaceRole>,
    },
    GetConfig,
    PatchConfig {
        patch: ApogeeConfigPatch,
    },
    ActivityChanged {
        state: ActivityState,
    },
    WallpaperCommand {
        command: WallpaperCommand,
    },
    RequestDiff {
        request_id: String,
        repo_root: String,
        file_path: String,
        base_text: String,
    },
    Ping {
        #[ts(type = "number")]
        seq: u64,
    },
}

/// Messages sent from Rust Daemon -> Renderer Kernel over `/ws`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    Welcome {
        daemon_version: String,
        #[ts(type = "number")]
        boot_epoch: u64,
        config: ApogeeConfig,
        capabilities: DaemonCapabilities,
        wallpaper: WallpaperStatus,
    },
    ConfigUpdated {
        config: ApogeeConfig,
        #[ts(type = "number")]
        revision: u64,
    },
    WallpaperState {
        status: WallpaperStatus,
    },
    TelemetrySnapshot {
        snapshot: TelemetrySnapshot,
    },
    DiffResult {
        result: DiffResult,
    },
    Pong {
        #[ts(type = "number")]
        seq: u64,
        #[ts(type = "number")]
        daemon_rss_kb: u64,
    },
    Error {
        code: String,
        message: String,
    },
    Shutdown {
        reason: String,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    #[test]
    fn config_patch_clamps_bounds() {
        let mut cfg = ApogeeConfig::default();
        cfg.apply_patch(ApogeeConfigPatch {
            theme: Some(ThemeConfig {
                canvas_scrim_opacity: 4.5,
                ..ThemeConfig::default()
            }),
            wallpaper: Some(WallpaperConfig {
                enabled: true,
                opacity: -1.0,
                blur_px: 200,
                max_fps: 240,
                ..WallpaperConfig::default()
            }),
            ..Default::default()
        });
        assert_eq!(cfg.theme.canvas_scrim_opacity, 1.0);
        assert_eq!(cfg.wallpaper.opacity, 0.0);
        assert_eq!(cfg.wallpaper.blur_px, 48);
        assert_eq!(cfg.wallpaper.max_fps, 60);
    }

    #[test]
    fn activity_suspension_policy() {
        assert!(!ActivityState::Active.should_suspend_ambient());
        assert!(!ActivityState::Typing.should_suspend_ambient());
        assert!(ActivityState::Scrolling.should_suspend_ambient());
        assert!(ActivityState::Streaming.should_suspend_ambient());
        assert!(ActivityState::Blurred.should_suspend_ambient());
        assert!(ActivityState::Hidden.should_suspend_ambient());
    }

    #[test]
    fn export_bindings() {
        let out_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/generated-types/src");
        fs::create_dir_all(&out_dir).expect("create generated-types dir");

        SurfaceRole::export_all_to(&out_dir).expect("export SurfaceRole");
        PluginId::export_all_to(&out_dir).expect("export PluginId");
        PluginTier::export_all_to(&out_dir).expect("export PluginTier");
        PaletteId::export_all_to(&out_dir).expect("export PaletteId");
        GlassStrategy::export_all_to(&out_dir).expect("export GlassStrategy");
        MotionTier::export_all_to(&out_dir).expect("export MotionTier");
        ThemeConfig::export_all_to(&out_dir).expect("export ThemeConfig");
        WallpaperSource::export_all_to(&out_dir).expect("export WallpaperSource");
        WallpaperConfig::export_all_to(&out_dir).expect("export WallpaperConfig");
        MascotConfig::export_all_to(&out_dir).expect("export MascotConfig");
        I18nConfig::export_all_to(&out_dir).expect("export I18nConfig");
        TelemetryConfig::export_all_to(&out_dir).expect("export TelemetryConfig");
        WorkbenchConfig::export_all_to(&out_dir).expect("export WorkbenchConfig");
        ApogeeConfig::export_all_to(&out_dir).expect("export ApogeeConfig");
        ApogeeConfigPatch::export_all_to(&out_dir).expect("export ApogeeConfigPatch");
        ActivityState::export_all_to(&out_dir).expect("export ActivityState");
        DaemonCapabilities::export_all_to(&out_dir).expect("export DaemonCapabilities");
        WallpaperStatus::export_all_to(&out_dir).expect("export WallpaperStatus");
        QuotaWindow::export_all_to(&out_dir).expect("export QuotaWindow");
        TelemetrySnapshot::export_all_to(&out_dir).expect("export TelemetrySnapshot");
        DiffLine::export_all_to(&out_dir).expect("export DiffLine");
        DiffResult::export_all_to(&out_dir).expect("export DiffResult");
        WallpaperCommand::export_all_to(&out_dir).expect("export WallpaperCommand");
        ClientMessage::export_all_to(&out_dir).expect("export ClientMessage");
        ServerMessage::export_all_to(&out_dir).expect("export ServerMessage");

        let mut exports: Vec<String> = fs::read_dir(&out_dir)
            .expect("read generated-types dir")
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                if name.ends_with(".ts") && name != "index.ts" {
                    Some(name.trim_end_matches(".ts").to_string())
                } else {
                    None
                }
            })
            .collect();
        exports.sort();

        let mut barrel = String::from("// Auto-generated by `cargo test -p apogee-protocol export_bindings`. Do not edit manually.\n");
        for item in exports {
            barrel.push_str(&format!("export type * from './{item}';\n"));
        }
        fs::write(out_dir.join("index.ts"), barrel).expect("write generated-types index.ts");
    }
}
