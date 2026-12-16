use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Current SSOT configuration schema version (Milestone 1: Dual-Zone Materiality & VF Typography).
pub const CURRENT_SCHEMA_VERSION: u32 = 2;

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
/// Emits both `dark` and `light` token sets together so host scheme flips are instant (`0 ms`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AdaptivePalette {
    pub dark: PaletteTokenSet,
    pub light: PaletteTokenSet,
}

/// Legacy v1 sidebar frosted-glass strategy (retained for backwards-compatible deserialization).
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

/// Material blur strategy for Geometrically Mutually Exclusive Dual-Zone Backdrops.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum BlurStrategy {
    /// One-shot Rust pre-blur for static stages; renderer GPU-to-GPU downsampled canvas blur for dynamic stages.
    #[default]
    GpuDownsampledBlur,
    /// Opt-in `backdrop-filter` strictly on the two static non-scrolling Plane-1 backdrop siblings.
    DecoupledBackdrop,
    /// Pure tinted translucent/opaque surfaces (`0px` blur, lowest GPU cost).
    Flat,
}

fn default_surface_opacity() -> f32 {
    0.72
}

fn default_surface_blur_px() -> u8 {
    12
}

/// Independent opacity & blur controls for Zone A (Canvas Well), Zone B (Chrome Shell),
/// and Zone C (Elevated Surfaces / Cards).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct DualZoneMaterialConfig {
    /// Zone A (Canvas Well) backdrop opacity (`0.0` .. `1.0`).
    pub well_opacity: f32,
    /// Zone A (Canvas Well) blur radius in pixels (`0` .. `48`).
    pub well_blur_px: u8,
    /// Zone B (Chrome Shell) backdrop opacity (`0.0` .. `1.0`).
    pub shell_opacity: f32,
    /// Zone B (Chrome Shell) blur radius in pixels (`0` .. `48`).
    pub shell_blur_px: u8,
    /// Zone C (Elevated Surfaces / Cards) backdrop opacity (`0.0` .. `1.0`).
    #[serde(default = "default_surface_opacity")]
    pub surface_opacity: f32,
    /// Zone C (Elevated Surfaces / Cards) blur radius in pixels (`0` .. `48`).
    #[serde(default = "default_surface_blur_px")]
    pub surface_blur_px: u8,
    /// Blur rendering strategy across material zones.
    pub blur_strategy: BlurStrategy,
}

impl Default for DualZoneMaterialConfig {
    fn default() -> Self {
        Self {
            well_opacity: 0.86,
            well_blur_px: 8,
            shell_opacity: 0.78,
            shell_blur_px: 20,
            surface_opacity: default_surface_opacity(),
            surface_blur_px: default_surface_blur_px(),
            blur_strategy: BlurStrategy::GpuDownsampledBlur,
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
    pub horizon_aura: bool,
    pub smooth_caret: bool,
    pub streaming_ink_fade: bool,
    /// Legacy v1 reading canvas scrim opacity (`0.0` .. `1.0`); migrated into `material.well_opacity`.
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
    /// Clean-room atmospheric light & anti-banded tonal wave stage.
    OnboardingAmbientGlow,
    /// Clean-room `OffscreenCanvas` typographic/ASCII wave-ripple stage.
    CharacterSeaRipple,
}

/// Milestone 1+ alias for `WallpaperSource` covering both media and procedural Plane-0 stages.
pub type StageSource = WallpaperSource;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct WallpaperConfig {
    pub enabled: bool,
    pub source: WallpaperSource,
    /// Legacy v1 sidebar frosted-glass strategy; migrated into `material.blur_strategy`.
    pub sidebar_glass: GlassStrategy,
    pub opacity: f32,
    /// Legacy v1 sidebar blur radius (`0` .. `48`); migrated into `material.shell_blur_px`.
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
            enabled: false,
            locale: "zh-CN".to_string(),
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
    pub material: DualZoneMaterialConfig,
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
            material: DualZoneMaterialConfig::default(),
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
    pub material: Option<DualZoneMaterialConfig>,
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

fn clamp_unit(val: f32, fallback: f32) -> f32 {
    if val.is_nan() {
        fallback
    } else {
        val.clamp(0.0, 1.0)
    }
}

fn map_legacy_glass_strategy(glass: GlassStrategy) -> BlurStrategy {
    match glass {
        GlassStrategy::Prebaked => BlurStrategy::GpuDownsampledBlur,
        GlassStrategy::NativeBackdrop => BlurStrategy::DecoupledBackdrop,
        GlassStrategy::Flat => BlurStrategy::Flat,
    }
}

impl ApogeeConfig {
    /// Clamps all numeric bounds and normalizes empty strings in-place.
    pub fn sanitize(&mut self) {
        let default_theme = ThemeConfig::default();
        let default_material = DualZoneMaterialConfig::default();
        let default_typography = TypographyConfig::default();
        let default_wallpaper = WallpaperConfig::default();

        self.theme.canvas_scrim_opacity = clamp_unit(
            self.theme.canvas_scrim_opacity,
            default_theme.canvas_scrim_opacity,
        );
        self.material.well_opacity = clamp_unit(
            self.material.well_opacity,
            default_material.well_opacity,
        );
        self.material.well_blur_px = self.material.well_blur_px.min(48);
        self.material.shell_opacity = clamp_unit(
            self.material.shell_opacity,
            default_material.shell_opacity,
        );
        self.material.shell_blur_px = self.material.shell_blur_px.min(48);
        self.material.surface_opacity = clamp_unit(
            self.material.surface_opacity,
            default_material.surface_opacity,
        );
        self.material.surface_blur_px = self.material.surface_blur_px.min(48);

        let trimmed_mono = self.typography.mono_family.trim();
        if trimmed_mono.is_empty() {
            self.typography.mono_family = default_typography.mono_family;
        } else if trimmed_mono.len() != self.typography.mono_family.len() {
            self.typography.mono_family = trimmed_mono.to_string();
        }

        self.wallpaper.opacity = clamp_unit(self.wallpaper.opacity, default_wallpaper.opacity);
        self.wallpaper.blur_px = self.wallpaper.blur_px.min(48);
        self.wallpaper.max_fps = self.wallpaper.max_fps.clamp(1, 60);
    }

    pub fn apply_patch(&mut self, patch: ApogeeConfigPatch) {
        if let Some(theme) = patch.theme {
            self.theme = theme;
        }
        if let Some(material) = patch.material {
            self.material = material;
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

/// Parses and migrates raw `config.json` text into a sanitized `schema_version: 2` [`ApogeeConfig`].
///
/// - Upgrades `schema_version: 1` (or unversioned) configs cleanly without wiping valid user settings,
///   mapping legacy `theme.canvasScrimOpacity`, `wallpaper.blurPx`, and `wallpaper.sidebarGlass`
///   into `material` whenever the corresponding `material.*` key is not explicitly set.
/// - Recovers valid sibling sections if an unrelated section is malformed, and falls back to
///   [`ApogeeConfig::default`] on non-JSON or non-object input.
pub fn migrate_config_json(raw: &str) -> ApogeeConfig {
    let Ok(serde_json::Value::Object(mut map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return ApogeeConfig::default();
    };

    if let Some(serde_json::Value::Object(material_map)) = map.get_mut("material") {
        clamp_json_u8_field(material_map, "wellBlurPx");
        clamp_json_u8_field(material_map, "shellBlurPx");
        clamp_json_u8_field(material_map, "surfaceBlurPx");
    }
    if let Some(serde_json::Value::Object(wallpaper_map)) = map.get_mut("wallpaper") {
        clamp_json_u8_field(wallpaper_map, "blurPx");
        clamp_json_u8_field(wallpaper_map, "maxFps");
    }

    let raw_version = map.get("schemaVersion").and_then(|v| v.as_u64());
    let is_legacy_v1 = raw_version.is_none_or(|v| v < u64::from(CURRENT_SCHEMA_VERSION));

    let mut cfg = ApogeeConfig::default();
    cfg.schema_version = match raw_version {
        Some(v) if v >= u64::from(CURRENT_SCHEMA_VERSION) => {
            u32::try_from(v).unwrap_or(CURRENT_SCHEMA_VERSION)
        }
        _ => CURRENT_SCHEMA_VERSION,
    };

    let theme_parsed = map
        .get("theme")
        .cloned()
        .and_then(|v| serde_json::from_value::<ThemeConfig>(v).ok());
    if let Some(theme) = &theme_parsed {
        cfg.theme = theme.clone();
    }
    if let Some(material) = map
        .get("material")
        .cloned()
        .and_then(|v| serde_json::from_value::<DualZoneMaterialConfig>(v).ok())
    {
        cfg.material = material;
    }
    if let Some(typography) = map
        .get("typography")
        .cloned()
        .and_then(|v| serde_json::from_value::<TypographyConfig>(v).ok())
    {
        cfg.typography = typography;
    }
    let wallpaper_parsed = map
        .get("wallpaper")
        .cloned()
        .and_then(|v| serde_json::from_value::<WallpaperConfig>(v).ok());
    if let Some(wallpaper) = &wallpaper_parsed {
        cfg.wallpaper = wallpaper.clone();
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

    if is_legacy_v1 {
        let material_obj = map.get("material").and_then(|v| v.as_object());
        let theme_obj = map.get("theme").and_then(|v| v.as_object());
        let wallpaper_obj = map.get("wallpaper").and_then(|v| v.as_object());

        if material_obj.is_none_or(|m| !m.contains_key("wellOpacity"))
            && let Some(raw_scrim) = theme_obj.and_then(|t| t.get("canvasScrimOpacity"))
        {
            if theme_parsed.is_some() {
                cfg.material.well_opacity = cfg.theme.canvas_scrim_opacity;
            } else if let Some(val) = raw_scrim.as_f64() {
                cfg.material.well_opacity = val as f32;
            }
        }

        if material_obj.is_none_or(|m| !m.contains_key("shellBlurPx"))
            && let Some(raw_blur) = wallpaper_obj.and_then(|w| w.get("blurPx"))
        {
            if wallpaper_parsed.is_some() {
                cfg.material.shell_blur_px = cfg.wallpaper.blur_px;
            } else if let Some(val) = raw_blur.as_u64() {
                cfg.material.shell_blur_px = u8::try_from(val).unwrap_or(u8::MAX);
            }
        }

        if material_obj.is_none_or(|m| !m.contains_key("blurStrategy"))
            && let Some(raw_glass) = wallpaper_obj.and_then(|w| w.get("sidebarGlass"))
        {
            if wallpaper_parsed.is_some() {
                cfg.material.blur_strategy = map_legacy_glass_strategy(cfg.wallpaper.sidebar_glass);
            } else if let Ok(glass) = serde_json::from_value::<GlassStrategy>(raw_glass.clone()) {
                cfg.material.blur_strategy = map_legacy_glass_strategy(glass);
            }
        }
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
    AdaptivePaletteUpdated {
        palette: AdaptivePalette,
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
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        cfg.apply_patch(ApogeeConfigPatch {
            theme: Some(ThemeConfig {
                canvas_scrim_opacity: 4.5,
                ..ThemeConfig::default()
            }),
            material: Some(DualZoneMaterialConfig {
                well_opacity: -0.5,
                well_blur_px: 120,
                shell_opacity: 2.0,
                shell_blur_px: 99,
                surface_opacity: 1.8,
                surface_blur_px: 88,
                blur_strategy: BlurStrategy::DecoupledBackdrop,
            }),
            typography: Some(TypographyConfig {
                mono_family: "   ".to_string(),
                ..TypographyConfig::default()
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
        assert_eq!(cfg.material.well_opacity, 0.0);
        assert_eq!(cfg.material.well_blur_px, 48);
        assert_eq!(cfg.material.shell_opacity, 1.0);
        assert_eq!(cfg.material.shell_blur_px, 48);
        assert_eq!(cfg.material.surface_opacity, 1.0);
        assert_eq!(cfg.material.surface_blur_px, 48);
        assert_eq!(cfg.material.blur_strategy, BlurStrategy::DecoupledBackdrop);
        assert_eq!(cfg.typography.mono_family, "Maple Mono");
        assert_eq!(cfg.wallpaper.opacity, 0.0);
        assert_eq!(cfg.wallpaper.blur_px, 48);
        assert_eq!(cfg.wallpaper.max_fps, 60);
    }

    #[test]
    fn v1_config_migrates_to_v2() {
        let v1 = r#"{
            "schemaVersion": 1,
            "theme": {
                "palette": "graphite-warm",
                "followHostScheme": false,
                "canvasScrimOpacity": 0.72
            },
            "wallpaper": {
                "enabled": true,
                "sidebarGlass": "native-backdrop",
                "blurPx": 28
            },
            "i18n": {
                "enabled": true
            }
        }"#;
        let cfg = migrate_config_json(v1);
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(cfg.theme.palette, PaletteId::GraphiteWarm);
        assert!(!cfg.theme.follow_host_scheme);
        assert_eq!(cfg.material.well_opacity, 0.72);
        assert_eq!(cfg.material.shell_blur_px, 28);
        assert_eq!(cfg.material.blur_strategy, BlurStrategy::DecoupledBackdrop);
        assert_eq!(cfg.material.well_blur_px, 8);
        assert_eq!(cfg.material.shell_opacity, 0.78);
        assert!(cfg.wallpaper.enabled);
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

        SurfaceRole::export_all_to(&out_dir).expect("export SurfaceRole");
        PluginId::export_all_to(&out_dir).expect("export PluginId");
        PluginTier::export_all_to(&out_dir).expect("export PluginTier");
        PaletteId::export_all_to(&out_dir).expect("export PaletteId");
        PaletteTokenSet::export_all_to(&out_dir).expect("export PaletteTokenSet");
        AdaptivePalette::export_all_to(&out_dir).expect("export AdaptivePalette");
        GlassStrategy::export_all_to(&out_dir).expect("export GlassStrategy");
        BlurStrategy::export_all_to(&out_dir).expect("export BlurStrategy");
        DualZoneMaterialConfig::export_all_to(&out_dir).expect("export DualZoneMaterialConfig");
        TypographyConfig::export_all_to(&out_dir).expect("export TypographyConfig");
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
