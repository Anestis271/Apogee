use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Current SSOT configuration schema version (Soft Glass & Adaptive OKLCH Palette).
pub const CURRENT_SCHEMA_VERSION: u32 = 3;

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

/// Curated architectural palettes plus OKLCH background-derived adaptive mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum PaletteId {
    #[default]
    ZenithDark,
    GraphiteWarm,
    AlabasterLight,
    PorcelainCool,
    /// OKLCH background-derived adaptive palette pushed from `apogee-wallpaper`.
    Auto,
}

/// Complete semantic color token set for a single color scheme (dark or light).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PaletteTokenSet {
    pub zone_a: String,
    pub zone_b: String,
    pub elevated: String,
    pub ink: String,
    pub ink_muted: String,
    pub accent: String,
    pub on_accent: String,
    pub accent_soft: String,
    pub hairline: String,
    pub hairline_strong: String,
    pub gradient_start: String,
    pub gradient_end: String,
}

/// Dual-scheme adaptive palette computed in pure-Rust OKLCH space by `apogee-wallpaper`.
/// Emits both `dark` and `light` token sets together so host scheme flips are instant (`0 ms`),
/// plus six hue-ordered `#rrggbb` cursor point-light stops for `AutoStage`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AdaptivePalette {
    pub dark: PaletteTokenSet,
    pub light: PaletteTokenSet,
    /// Six harmonious `#rrggbb` stops at `0°, 60°, 120°, 180°, 240°, 300°` sorted around
    /// the OKLCH hue wheel for `GlassPointLightEngine`'s `AutoStage` sectoral LUT.
    #[serde(default)]
    pub light_stops: Vec<String>,
}

/// Cursor point-light gradient preset for Soft Glass (`GlassPointLightEngine`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum LightGradientPreset {
    #[default]
    PrismSectoral,
    AuroraSectoral,
    WarmGoldSolid,
    IceCyanSolid,
    PureWhiteSoftLight,
    AutoStage,
}

/// Minimal exposed controls for Soft Glass (`@apogee/soft-glass`).
/// All optical refraction/blur/rim defaults remain locked; only cursor point-light
/// intensity and palette preset are user-configurable.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct SoftGlassConfig {
    /// Cursor point-light master intensity (`0.0` .. `3.0`, default `1.08`).
    pub master_intensity: f32,
    /// Cursor point-light gradient preset or wallpaper-derived `AutoStage`.
    pub light_palette: LightGradientPreset,
}

impl Default for SoftGlassConfig {
    fn default() -> Self {
        Self {
            master_intensity: 1.08,
            light_palette: LightGradientPreset::PrismSectoral,
        }
    }
}

/// Platform-aware offline-first Variable Font (VF) typography preferences.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct TypographyConfig {
    /// Prefer Noto Sans SC / CJK Variable Fonts on Windows/Linux (macOS preserves native PingFang SC).
    pub prefer_vf_cjk: bool,
    /// Load optional user-placed local font bundles from the daemon `/fonts/*` route.
    pub use_local_fonts: bool,
    /// Primary monospace family for code & tabular-nums telemetry.
    pub mono_family: String,
}

impl Default for TypographyConfig {
    fn default() -> Self {
        Self {
            prefer_vf_cjk: true,
            use_local_fonts: true,
            mono_family: "Maple Mono".to_string(),
        }
    }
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
#[serde(default, rename_all = "camelCase")]
pub struct ThemeConfig {
    pub palette: PaletteId,
    pub follow_host_scheme: bool,
    pub motion: MotionTier,
    pub smooth_caret: bool,
    pub streaming_ink_fade: bool,
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            palette: PaletteId::ZenithDark,
            follow_host_scheme: true,
            motion: MotionTier::Precision,
            smooth_caret: true,
            streaming_ink_fade: true,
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
    /// Clean-room unified volumetric horizon aurora, 3D perspective dot wave,
    /// and 2D damped-wave alphanumeric character matrix stage.
    AuroraRipple,
}

/// Milestone 1+ alias for `WallpaperSource` covering both media and procedural Plane-0 stages.
pub type StageSource = WallpaperSource;

/// Curated color mood presets for the unified `AuroraRipple` Plane-0 stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum AuroraPalettePreset {
    #[default]
    FollowTheme,
    Cobalt,
    Aurora,
    Nebula,
    Amber,
    Monochrome,
}

/// Target presentation frame rate for the unified `AuroraRipple` Plane-0 stage.
/// Controls only the background stage's own refresh cadence (and steady-state
/// Soft Glass backdrop resampling driven by background motion); scrolling, UI
/// animations, and Plane-3 cursor point-light always run at native display rate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
pub enum AuroraFrameRate {
    /// Uncapped 1:1 native display refresh rate (`requestAnimationFrame` every vsync).
    #[default]
    #[serde(rename = "native")]
    Native,
    /// Capped at 60 FPS (smooth 3D dot wave with lower Soft Glass backdrop resampling cost).
    #[serde(rename = "60")]
    Fps60,
    /// Capped at 30 FPS (lowest GPU power while keeping ambient aurora motion active).
    #[serde(rename = "30")]
    Fps30,
}

/// Tuning parameters for the unified `AuroraRipple` Plane-0 procedural stage.
/// Stored on `WallpaperConfig` so switching temporarily to media stages preserves settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct AuroraRippleConfig {
    pub palette: AuroraPalettePreset,
    /// Target presentation cadence (`"native"` | `"60"` | `"30"`, default `"native"`).
    pub frame_rate: AuroraFrameRate,
    /// Volumetric bottom-horizon aurora glow intensity (`0.0..=1.5`, default `1.0`).
    pub aurora_intensity: f32,
    /// 3D perspective dotted particle ocean intensity (`0.0..=1.5`, default `0.9`).
    pub dot_wave_intensity: f32,
    /// Alphanumeric character matrix base opacity (`0.0..=1.0`, default `0.38`).
    pub matrix_opacity: f32,
    /// Ambient aurora drift, dot-wave undulation & idle glyph tick speed (`0.0..=2.0`, default `1.0`).
    pub motion_speed: f32,
    /// Launch 2D physical character ripples & synchronized 3D dot-wave rings on primary clicks.
    pub click_ripple: bool,
    /// Subtle damped cursor parallax on the horizon aurora & gentle 3D dot-wave wake.
    pub interactive_hover: bool,
}

impl Default for AuroraRippleConfig {
    fn default() -> Self {
        Self {
            palette: AuroraPalettePreset::FollowTheme,
            frame_rate: AuroraFrameRate::Native,
            aurora_intensity: 1.0,
            dot_wave_intensity: 0.9,
            matrix_opacity: 0.38,
            motion_speed: 1.0,
            click_ripple: true,
            interactive_hover: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct WallpaperConfig {
    pub enabled: bool,
    pub source: WallpaperSource,
    pub opacity: f32,
    pub max_fps: u8,
    pub pause_on_blur: bool,
    pub pause_on_streaming: bool,
    pub aurora_ripple: AuroraRippleConfig,
}

impl Default for WallpaperConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            source: WallpaperSource::None,
            opacity: 1.0,
            max_fps: 30,
            pause_on_blur: true,
            pause_on_streaming: true,
            aurora_ripple: AuroraRippleConfig::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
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
#[serde(default, rename_all = "camelCase")]
pub struct I18nConfig {
    pub enabled: bool,
    pub locale: String,
    pub localize_swarm: bool,
}

impl Default for I18nConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            locale: "auto".to_string(),
            localize_swarm: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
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
#[serde(default, rename_all = "camelCase")]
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
#[serde(default, rename_all = "camelCase")]
pub struct ApogeeConfig {
    pub schema_version: u32,
    pub theme: ThemeConfig,
    pub soft_glass: SoftGlassConfig,
    pub typography: TypographyConfig,
    pub wallpaper: WallpaperConfig,
    pub mascot: MascotConfig,
    pub i18n: I18nConfig,
    pub telemetry: TelemetryConfig,
    pub workbench: WorkbenchConfig,
}

impl Default for ApogeeConfig {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            theme: ThemeConfig::default(),
            soft_glass: SoftGlassConfig::default(),
            typography: TypographyConfig::default(),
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
    pub soft_glass: Option<SoftGlassConfig>,
    #[ts(optional)]
    pub typography: Option<TypographyConfig>,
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

fn clamp_range(val: f32, min: f32, max: f32, fallback: f32) -> f32 {
    if val.is_nan() {
        fallback
    } else {
        val.clamp(min, max)
    }
}

fn clamp_unit(val: f32, fallback: f32) -> f32 {
    clamp_range(val, 0.0, 1.0, fallback)
}

fn sanitize_i18n_locale(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || trimmed.eq_ignore_ascii_case("auto")
        || trimmed.starts_with('-')
        || trimmed.ends_with('-')
        || trimmed.contains("--")
        || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return "auto".to_string();
    }
    trimmed.to_string()
}

impl ApogeeConfig {
    /// Clamps all numeric bounds and normalizes empty/malformed strings in-place.
    pub fn sanitize(&mut self) {
        let default_soft_glass = SoftGlassConfig::default();
        let default_typography = TypographyConfig::default();
        let default_wallpaper = WallpaperConfig::default();

        self.soft_glass.master_intensity = clamp_range(
            self.soft_glass.master_intensity,
            0.0,
            3.0,
            default_soft_glass.master_intensity,
        );

        let trimmed_mono = self.typography.mono_family.trim();
        if trimmed_mono.is_empty() {
            self.typography.mono_family = default_typography.mono_family;
        } else if trimmed_mono.len() != self.typography.mono_family.len() {
            self.typography.mono_family = trimmed_mono.to_string();
        }

        self.wallpaper.opacity = clamp_unit(self.wallpaper.opacity, default_wallpaper.opacity);
        self.wallpaper.max_fps = self.wallpaper.max_fps.clamp(1, 60);

        let default_aurora = AuroraRippleConfig::default();
        self.wallpaper.aurora_ripple.aurora_intensity = clamp_range(
            self.wallpaper.aurora_ripple.aurora_intensity,
            0.0,
            1.5,
            default_aurora.aurora_intensity,
        );
        self.wallpaper.aurora_ripple.dot_wave_intensity = clamp_range(
            self.wallpaper.aurora_ripple.dot_wave_intensity,
            0.0,
            1.5,
            default_aurora.dot_wave_intensity,
        );
        self.wallpaper.aurora_ripple.matrix_opacity = clamp_unit(
            self.wallpaper.aurora_ripple.matrix_opacity,
            default_aurora.matrix_opacity,
        );
        self.wallpaper.aurora_ripple.motion_speed = clamp_range(
            self.wallpaper.aurora_ripple.motion_speed,
            0.0,
            2.0,
            default_aurora.motion_speed,
        );

        let sanitized_locale = sanitize_i18n_locale(&self.i18n.locale);
        if sanitized_locale != self.i18n.locale {
            self.i18n.locale = sanitized_locale;
        }
    }

    pub fn apply_patch(&mut self, patch: ApogeeConfigPatch) {
        if let Some(theme) = patch.theme {
            self.theme = theme;
        }
        if let Some(soft_glass) = patch.soft_glass {
            self.soft_glass = soft_glass;
        }
        if let Some(typography) = patch.typography {
            self.typography = typography;
        }
        if let Some(wallpaper) = patch.wallpaper {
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
        self.sanitize();
    }
}

fn clamp_json_u8_field(obj: &mut serde_json::Map<String, serde_json::Value>, key: &str) {
    if let Some(val) = obj.get_mut(key) {
        if let Some(n) = val.as_i64() {
            let clamped = n.clamp(0, i64::from(u8::MAX)) as u64;
            *val = serde_json::Value::from(clamped);
        } else if let Some(n) = val.as_u64() {
            let clamped = n.min(u64::from(u8::MAX));
            *val = serde_json::Value::from(clamped);
        } else if let Some(n) = val.as_f64()
            && n.is_finite()
        {
            let clamped = n.round().clamp(0.0, f64::from(u8::MAX)) as u64;
            *val = serde_json::Value::from(clamped);
        }
    }
}

/// Parses and migrates raw `config.json` text into a sanitized `schema_version: 3` [`ApogeeConfig`].
///
/// - Upgrades `schema_version: 1`/`2` (or unversioned) configs cleanly to v3, ignoring removed
///   frosted-glass fields (`material`, `theme.canvasScrimOpacity`, `wallpaper.blurPx`,
///   `wallpaper.sidebarGlass`) while preserving all active sections (`theme`, `softGlass`,
///   `typography`, `wallpaper`, `mascot`, `i18n`, `telemetry`, `workbench`).
/// - Recovers valid sibling sections independently if an unrelated section is malformed, and
///   falls back to [`ApogeeConfig::default`] on non-JSON or non-object input.
pub fn migrate_config_json(raw: &str) -> ApogeeConfig {
    let Ok(serde_json::Value::Object(mut map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return ApogeeConfig::default();
    };

    if let Some(serde_json::Value::Object(wallpaper_map)) = map.get_mut("wallpaper") {
        clamp_json_u8_field(wallpaper_map, "maxFps");
        if let Some(serde_json::Value::Object(source_map)) = wallpaper_map.get_mut("source")
            && let Some(kind) = source_map.get("kind").and_then(|v| v.as_str())
            && matches!(kind, "onboarding-ambient-glow" | "character-sea-ripple")
        {
            source_map.clear();
            source_map.insert(
                "kind".to_string(),
                serde_json::Value::String("aurora-ripple".to_string()),
            );
        }
        if let Some(ar_val) = wallpaper_map.get("auroraRipple")
            && serde_json::from_value::<AuroraRippleConfig>(ar_val.clone()).is_err()
        {
            wallpaper_map.remove("auroraRipple");
        }
    }

    let raw_version = map.get("schemaVersion").and_then(|v| v.as_u64());

    let mut cfg = ApogeeConfig::default();
    cfg.schema_version = match raw_version {
        Some(v) if v >= u64::from(CURRENT_SCHEMA_VERSION) => {
            u32::try_from(v).unwrap_or(CURRENT_SCHEMA_VERSION)
        }
        _ => CURRENT_SCHEMA_VERSION,
    };

    if let Some(theme) = map
        .get("theme")
        .cloned()
        .and_then(|v| serde_json::from_value::<ThemeConfig>(v).ok())
    {
        cfg.theme = theme;
    }
    if let Some(soft_glass) = map
        .get("softGlass")
        .cloned()
        .and_then(|v| serde_json::from_value::<SoftGlassConfig>(v).ok())
    {
        cfg.soft_glass = soft_glass;
    }
    if let Some(typography) = map
        .get("typography")
        .cloned()
        .and_then(|v| serde_json::from_value::<TypographyConfig>(v).ok())
    {
        cfg.typography = typography;
    }
    if let Some(wallpaper) = map
        .get("wallpaper")
        .cloned()
        .and_then(|v| serde_json::from_value::<WallpaperConfig>(v).ok())
    {
        cfg.wallpaper = wallpaper;
    }
    if let Some(mascot) = map
        .get("mascot")
        .cloned()
        .and_then(|v| serde_json::from_value::<MascotConfig>(v).ok())
    {
        cfg.mascot = mascot;
    }
    if let Some(i18n) = map
        .get("i18n")
        .cloned()
        .and_then(|v| serde_json::from_value::<I18nConfig>(v).ok())
    {
        cfg.i18n = i18n;
    }
    if let Some(telemetry) = map
        .get("telemetry")
        .cloned()
        .and_then(|v| serde_json::from_value::<TelemetryConfig>(v).ok())
    {
        cfg.telemetry = telemetry;
    }
    if let Some(workbench) = map
        .get("workbench")
        .cloned()
        .and_then(|v| serde_json::from_value::<WorkbenchConfig>(v).ok())
    {
        cfg.workbench = workbench;
    }

    cfg.sanitize();
    cfg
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
    AdaptivePaletteUpdated {
        palette: AdaptivePalette,
    },
    TelemetrySnapshot {
        snapshot: TelemetrySnapshot,
    },
    HostFocusChanged {
        focused: bool,
        #[serde(default)]
        #[ts(optional)]
        foreground_title: Option<String>,
    },
    HostPointerMoved {
        inside: bool,
        client_x_phys: i32,
        client_y_phys: i32,
        client_w_phys: u32,
        client_h_phys: u32,
        #[serde(default)]
        #[ts(optional)]
        window_title: Option<String>,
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
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert!((cfg.soft_glass.master_intensity - 1.08).abs() < 1e-6);
        assert_eq!(
            cfg.soft_glass.light_palette,
            LightGradientPreset::PrismSectoral
        );
        cfg.apply_patch(ApogeeConfigPatch {
            soft_glass: Some(SoftGlassConfig {
                master_intensity: 9.5,
                light_palette: LightGradientPreset::AutoStage,
            }),
            typography: Some(TypographyConfig {
                mono_family: "   ".to_string(),
                ..TypographyConfig::default()
            }),
            wallpaper: Some(WallpaperConfig {
                enabled: true,
                opacity: -1.0,
                max_fps: 240,
                ..WallpaperConfig::default()
            }),
            ..Default::default()
        });
        assert_eq!(cfg.soft_glass.master_intensity, 3.0);
        assert_eq!(cfg.soft_glass.light_palette, LightGradientPreset::AutoStage);
        assert_eq!(cfg.typography.mono_family, "Maple Mono");
        assert_eq!(cfg.wallpaper.opacity, 0.0);
        assert_eq!(cfg.wallpaper.max_fps, 60);

        cfg.apply_patch(ApogeeConfigPatch {
            soft_glass: Some(SoftGlassConfig {
                master_intensity: f32::NAN,
                light_palette: LightGradientPreset::IceCyanSolid,
            }),
            ..Default::default()
        });
        assert!((cfg.soft_glass.master_intensity - 1.08).abs() < 1e-6);
        assert_eq!(
            cfg.soft_glass.light_palette,
            LightGradientPreset::IceCyanSolid
        );
    }

    #[test]
    fn legacy_v1_and_v2_configs_migrate_to_v3() {
        let v2 = r#"{
            "schemaVersion": 2,
            "theme": {
                "palette": "graphite-warm",
                "followHostScheme": false,
                "canvasScrimOpacity": 0.72
            },
            "material": {
                "wellOpacity": 0.80,
                "shellBlurPx": 28,
                "blurStrategy": "decoupled-backdrop"
            },
            "wallpaper": {
                "enabled": true,
                "sidebarGlass": "native-backdrop",
                "blurPx": 28,
                "maxFps": 45
            },
            "i18n": {
                "enabled": true
            }
        }"#;
        let cfg = migrate_config_json(v2);
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(cfg.theme.palette, PaletteId::GraphiteWarm);
        assert!(!cfg.theme.follow_host_scheme);
        assert_eq!(cfg.soft_glass, SoftGlassConfig::default());
        assert!(cfg.wallpaper.enabled);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert!(cfg.i18n.enabled);
        assert_eq!(cfg.typography, TypographyConfig::default());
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

        // Purge all pre-existing *.ts files before exporting so removed types never linger.
        for entry in fs::read_dir(&out_dir).expect("read generated-types dir for purge") {
            let entry = entry.expect("read dir entry");
            let path = entry.path();
            if path.is_file() && path.extension().and_then(|ext| ext.to_str()) == Some("ts") {
                fs::remove_file(&path).expect("remove stale generated ts file");
            }
        }

        SurfaceRole::export_all_to(&out_dir).expect("export SurfaceRole");
        PluginId::export_all_to(&out_dir).expect("export PluginId");
        PluginTier::export_all_to(&out_dir).expect("export PluginTier");
        PaletteId::export_all_to(&out_dir).expect("export PaletteId");
        PaletteTokenSet::export_all_to(&out_dir).expect("export PaletteTokenSet");
        AdaptivePalette::export_all_to(&out_dir).expect("export AdaptivePalette");
        LightGradientPreset::export_all_to(&out_dir).expect("export LightGradientPreset");
        SoftGlassConfig::export_all_to(&out_dir).expect("export SoftGlassConfig");
        TypographyConfig::export_all_to(&out_dir).expect("export TypographyConfig");
        MotionTier::export_all_to(&out_dir).expect("export MotionTier");
        ThemeConfig::export_all_to(&out_dir).expect("export ThemeConfig");
        WallpaperSource::export_all_to(&out_dir).expect("export WallpaperSource");
        AuroraPalettePreset::export_all_to(&out_dir).expect("export AuroraPalettePreset");
        AuroraFrameRate::export_all_to(&out_dir).expect("export AuroraFrameRate");
        AuroraRippleConfig::export_all_to(&out_dir).expect("export AuroraRippleConfig");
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

        fs::write(
            out_dir.join("StageSource.ts"),
            "// This file was generated by [ts-rs](https://github.com/Aleph-Alpha/ts-rs). Do not edit this file manually.\nimport type { WallpaperSource } from \"./WallpaperSource\";\n\nexport type StageSource = WallpaperSource;\n",
        )
        .expect("write StageSource alias");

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
