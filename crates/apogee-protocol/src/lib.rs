use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Current SSOT configuration schema version (Unified Color Scheme & Stage System).
pub const CURRENT_SCHEMA_VERSION: u32 = 4;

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

/// Unified built-in color themes driving semantic accents, UI gradients,
/// Plane-3 cursor point-light, and the procedural `AuroraRipple` horizon stage.
/// Dark/light neutral base surfaces always follow Antigravity's native scheme setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum ColorThemePreset {
    /// Classic Antigravity cobalt accent paired with full 6-stop prism spectrum.
    #[default]
    Prism,
    /// Polar teal-cyan accent paired with teal → azure → violet aurora spectrum.
    Aurora,
    /// Electric cobalt accent paired with monochromatic deep-cobalt → ice-cyan spectrum.
    Cobalt,
    /// Indigo-violet accent paired with indigo → magenta → dusk-peach nebula spectrum.
    Nebula,
    /// Warm solar-amber accent paired with warm-gold → copper-amber spectrum.
    Amber,
    /// Restrained titanium monochrome accent paired with quiet silver-white light.
    Mono,
}

/// Selects whether Apogee's unified color system uses a built-in preset,
/// extracts accents and spectrum stops automatically from the active media background,
/// or follows Antigravity's native `/theme` / preset palette seamlessly.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum ColorThemeMode {
    #[default]
    Preset,
    /// Automatically derive accent + UI gradient + luminous stops from active media stages
    /// (`StaticImage`, `VideoLoop`, `WallpaperEngineBaked`, `WallpaperEngineLive`).
    /// When the active stage is `None` or `AuroraRipple`, runtime deterministically falls back
    /// to `ColorSchemeConfig::preset` without circular color dependency.
    FollowBackground,
    /// Yield host UI accent overrides to Antigravity's active native preset / `/theme` plugin
    /// and derive harmonious 6-stop OKLCH lighting + Aurora Ripple palettes directly from the
    /// host's live `--primary`, `--link`, and semantic status CSS variables.
    FollowHost,
}

/// Unified color scheme preference pairing mode selection with the user's retained built-in preset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct ColorSchemeConfig {
    pub mode: ColorThemeMode,
    pub preset: ColorThemePreset,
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
    /// WCAG AA calibrated semantic status & text accent tokens (`>= 3.0:1` status / `>= 4.5:1` text).
    #[serde(default)]
    pub success: String,
    #[serde(default)]
    pub warning: String,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub link: String,
    #[serde(default)]
    pub code_foreground: String,
    /// Six scheme-calibrated `#rrggbb` gradient stops for UI controls (Effort Slider, tracks, badges).
    #[serde(default)]
    pub ui_gradient_stops: Vec<String>,
}

/// Dual-scheme adaptive palette computed in pure-Rust OKLCH space by `apogee-wallpaper`.
/// Emits both `dark` and `light` token sets together so host scheme flips are instant (`0 ms`),
/// plus six luminous hue-ordered `#rrggbb` stops for Plane-3 cursor point-light and emissive layers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AdaptivePalette {
    pub dark: PaletteTokenSet,
    pub light: PaletteTokenSet,
    /// Six harmonious luminous `#rrggbb` stops at `0°, 60°, 120°, 180°, 240°, 300°` sorted around
    /// the OKLCH hue wheel for `GlassPointLightEngine`'s sectoral LUT.
    #[serde(default)]
    pub light_stops: Vec<String>,
    /// True when the sampled media had no salient chromatic clusters (grayscale/monochrome image).
    #[serde(default)]
    pub is_monochrome: bool,
}

/// Minimal exposed controls for Soft Glass (`@apogee/soft-glass`).
/// All 37 optical refraction/blur/rim defaults remain locked; cursor light tint automatically
/// follows the unified color scheme unless `pure_white_light` is enabled.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct SoftGlassConfig {
    /// Cursor point-light master intensity (`0.0` .. `3.0`, default `1.65`).
    pub master_intensity: f32,
    /// Use pure neutral soft white (`#fffdf7`) for Plane-3 cursor point-light instead of the active color scheme gradient.
    pub pure_white_light: bool,
}

impl Default for SoftGlassConfig {
    fn default() -> Self {
        Self {
            master_intensity: 1.65,
            pure_white_light: false,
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
    /// Optional explicit terminal font family override (`None` = automatic seamless OS terminal match).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub terminal_font_family: Option<String>,
}

impl Default for TypographyConfig {
    fn default() -> Self {
        Self {
            prefer_vf_cjk: true,
            use_local_fonts: true,
            mono_family: "Maple Mono".to_string(),
            terminal_font_family: None,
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
    pub color_scheme: ColorSchemeConfig,
    pub motion: MotionTier,
    pub smooth_caret: bool,
    pub streaming_ink_fade: bool,
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            color_scheme: ColorSchemeConfig::default(),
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
    /// and 2D damped-wave alphanumeric character matrix stage following the active color scheme.
    AuroraRipple,
}

impl WallpaperSource {
    /// True when any Plane-0 full-bleed stage (procedural or media) is active.
    pub const fn is_active(&self) -> bool {
        !matches!(self, Self::None)
    }

    /// True when the stage is backed by external media (StaticImage, VideoLoop, Wallpaper Engine)
    /// rather than solid (`None`) or the color-scheme-driven `AuroraRipple` stage.
    pub const fn is_media_backed(&self) -> bool {
        matches!(
            self,
            Self::StaticImage { .. }
                | Self::VideoLoop { .. }
                | Self::WallpaperEngineBaked { .. }
                | Self::WallpaperEngineLive { .. }
        )
    }

    /// True when `ColorThemeMode::FollowBackground` is eligible for this stage source.
    pub const fn supports_follow_background(&self) -> bool {
        self.is_media_backed()
    }

    /// Returns the local media file path suitable for out-of-process OKLCH extraction, if any.
    pub fn extractable_media_path(&self) -> Option<&str> {
        let raw = match self {
            Self::StaticImage { path } | Self::VideoLoop { path } => path.as_str(),
            Self::WallpaperEngineBaked {
                baked_video_path, ..
            } => baked_video_path.as_str(),
            Self::None | Self::AuroraRipple | Self::WallpaperEngineLive { .. } => return None,
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }
}

/// Milestone 1+ alias for `WallpaperSource` covering both media and procedural Plane-0 stages.
pub type StageSource = WallpaperSource;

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
/// Colors are always derived from `ThemeConfig::color_scheme`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct AuroraRippleConfig {
    /// Target presentation cadence (`"native"` | `"60"` | `"30"`, default `"native"`).
    pub frame_rate: AuroraFrameRate,
    /// Volumetric aurora glow intensity (`0.0..=1.5`, default `0.30`).
    pub aurora_intensity: f32,
    /// Conformal perspective halftone dot matrix intensity (`0.0..=1.5`, default `0.35`).
    pub dot_wave_intensity: f32,
    /// Alphanumeric character matrix base opacity (`0.0..=1.0`, default `0.40`).
    pub matrix_opacity: f32,
    /// Ambient aurora drift, halftone wave/rise speed & idle glyph tick speed (`0.0..=2.0`, default `1.0`).
    pub motion_speed: f32,
    /// Render compact flowing aurora bands along the left sidebar & top titlebar behind Region A Soft Glass (`false` by default).
    pub edge_aurora: bool,
    /// Launch 2D physical character ripples & synchronized aurora optical refraction on primary clicks.
    pub click_ripple: bool,
    /// Subtle damped cursor silk draft on the aurora & halftone lattice.
    pub interactive_hover: bool,
}

impl Default for AuroraRippleConfig {
    fn default() -> Self {
        Self {
            frame_rate: AuroraFrameRate::Native,
            aurora_intensity: 0.30,
            dot_wave_intensity: 0.35,
            matrix_opacity: 0.40,
            motion_speed: 1.0,
            edge_aurora: false,
            click_ripple: true,
            interactive_hover: true,
        }
    }
}

/// Remembers per-kind local media paths and Wallpaper Engine fields across stage source switches.
/// Stored as a sibling field on `WallpaperConfig` (like `aurora_ripple`) so switching temporarily
/// to `None`, `AuroraRipple`, or another media kind preserves previously entered paths and IDs.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct RememberedStageSources {
    pub static_image_path: String,
    pub video_loop_path: String,
    pub we_workshop_id: String,
    pub we_baked_video_path: String,
    pub we_scene_title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct WallpaperConfig {
    pub source: WallpaperSource,
    /// Optional background-tinted readability veil (`0.0..=0.85`, default `0.0`) applied ONLY to
    /// external media stages (`StaticImage`, `VideoLoop`, `WallpaperEngineBaked`, `WallpaperEngineLive`)
    /// to protect text contrast over bright or busy wallpapers without dimming `AuroraRipple`.
    pub readability_veil: f32,
    /// Relative readability veil reduction (`0.0..=0.50`, default `0.0`) applied exclusively to
    /// Tier-1 Soft Glass media refraction/blur (`effective_glass_veil = max(0, readability_veil - glass_veil_relief)`),
    /// keeping bare Plane-0 reading backgrounds legible while preserving vivid glass optics.
    pub glass_veil_relief: f32,
    /// Nearest-neighbor pixel-art scaling (`image-rendering: pixelated` + WebGL `GL_NEAREST`)
    /// for external media stages (`false` by default).
    pub pixelated: bool,
    pub max_fps: u8,
    pub pause_on_blur: bool,
    pub pause_on_streaming: bool,
    pub aurora_ripple: AuroraRippleConfig,
    #[serde(default)]
    pub remembered_sources: RememberedStageSources,
}

impl WallpaperConfig {
    /// True when the full-bleed Plane-0 stage and Soft Glass are active (`source != None`).
    pub const fn is_stage_active(&self) -> bool {
        self.source.is_active()
    }
}

impl Default for WallpaperConfig {
    fn default() -> Self {
        Self {
            source: WallpaperSource::None,
            readability_veil: 0.0,
            glass_veil_relief: 0.0,
            pixelated: false,
            max_fps: 30,
            pause_on_blur: false,
            pause_on_streaming: false,
            aurora_ripple: AuroraRippleConfig::default(),
            remembered_sources: RememberedStageSources::default(),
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

/// Root SSOT configuration for Apogee.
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

const MAX_REMEMBERED_STAGE_FIELD_BYTES: usize = 4096;

fn sanitize_remembered_stage_field(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_REMEMBERED_STAGE_FIELD_BYTES
        || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return String::new();
    }
    trimmed.to_string()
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

        self.typography.terminal_font_family =
            self.typography.terminal_font_family.as_deref().and_then(|raw| {
                let trimmed = raw.trim();
                if trimmed.is_empty()
                    || trimmed.chars().count() > 512
                    || trimmed.chars().any(|c| c.is_control())
                {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            });

        self.wallpaper.readability_veil = clamp_range(
            self.wallpaper.readability_veil,
            0.0,
            0.85,
            default_wallpaper.readability_veil,
        );
        self.wallpaper.glass_veil_relief = clamp_range(
            self.wallpaper.glass_veil_relief,
            0.0,
            0.50,
            default_wallpaper.glass_veil_relief,
        );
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

        let rem = &mut self.wallpaper.remembered_sources;
        rem.static_image_path = sanitize_remembered_stage_field(&rem.static_image_path);
        rem.video_loop_path = sanitize_remembered_stage_field(&rem.video_loop_path);
        rem.we_workshop_id = sanitize_remembered_stage_field(&rem.we_workshop_id);
        rem.we_baked_video_path = sanitize_remembered_stage_field(&rem.we_baked_video_path);
        rem.we_scene_title = sanitize_remembered_stage_field(&rem.we_scene_title);

        match &self.wallpaper.source {
            WallpaperSource::StaticImage { path } => {
                let sanitized = sanitize_remembered_stage_field(path);
                if !sanitized.is_empty() {
                    rem.static_image_path = sanitized;
                }
            }
            WallpaperSource::VideoLoop { path } => {
                let sanitized = sanitize_remembered_stage_field(path);
                if !sanitized.is_empty() {
                    rem.video_loop_path = sanitized;
                }
            }
            WallpaperSource::WallpaperEngineBaked {
                workshop_id,
                baked_video_path,
            } => {
                let wid = sanitize_remembered_stage_field(workshop_id);
                if !wid.is_empty() {
                    rem.we_workshop_id = wid;
                }
                let baked = sanitize_remembered_stage_field(baked_video_path);
                if !baked.is_empty() {
                    rem.we_baked_video_path = baked;
                }
            }
            WallpaperSource::WallpaperEngineLive {
                workshop_id,
                scene_title,
            } => {
                let wid = sanitize_remembered_stage_field(workshop_id);
                if !wid.is_empty() {
                    rem.we_workshop_id = wid;
                }
                let title = sanitize_remembered_stage_field(scene_title);
                if !title.is_empty() {
                    rem.we_scene_title = title;
                }
            }
            WallpaperSource::None | WallpaperSource::AuroraRipple => {}
        }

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

/// Parses raw Schema v4 `config.json` text into a sanitized [`ApogeeConfig`].
///
/// Recovers valid sibling sections independently when a single section is malformed,
/// clamps out-of-range numeric bounds, and falls back to [`ApogeeConfig::default`] on
/// non-JSON or non-object input.
pub fn parse_config_json(raw: &str) -> ApogeeConfig {
    let Ok(serde_json::Value::Object(mut map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return ApogeeConfig::default();
    };

    if let Some(serde_json::Value::Object(wallpaper_map)) = map.get_mut("wallpaper") {
        clamp_json_u8_field(wallpaper_map, "maxFps");
        for float_key in ["readabilityVeil", "glassVeilRelief"] {
            if let Some(v) = wallpaper_map.get(float_key)
                && !v.is_number()
            {
                wallpaper_map.remove(float_key);
            }
        }
        if let Some(ar_val) = wallpaper_map.get("auroraRipple")
            && serde_json::from_value::<AuroraRippleConfig>(ar_val.clone()).is_err()
        {
            wallpaper_map.remove("auroraRipple");
        }
        if let Some(rem_val) = wallpaper_map.get_mut("rememberedSources") {
            if let serde_json::Value::Object(rem_obj) = rem_val {
                for key in [
                    "staticImagePath",
                    "videoLoopPath",
                    "weWorkshopId",
                    "weBakedVideoPath",
                    "weSceneTitle",
                ] {
                    if let Some(v) = rem_obj.get(key)
                        && !v.is_string()
                    {
                        rem_obj.remove(key);
                    }
                }
            }
            if serde_json::from_value::<RememberedStageSources>(rem_val.clone()).is_err() {
                wallpaper_map.remove("rememberedSources");
            }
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

/// Installation source/status of a recommended Apogee typography family.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum FontInstallSource {
    System,
    LocalDir,
    NotNeeded,
    Missing,
}

/// Detection result for a single recommended font family.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RecommendedFontStatus {
    pub id: String,
    pub family: String,
    pub source: FontInstallSource,
    pub download_mb: u32,
}

/// Execution phase of an explicit, user-triggered missing font sync operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum FontSyncPhase {
    #[default]
    Idle,
    Downloading,
    Verifying,
    Extracting,
    Completed,
    Failed,
}

/// Live progress and completion state for explicit on-demand recommended font syncing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FontSyncState {
    pub phase: FontSyncPhase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub active_font_id: Option<String>,
    #[ts(type = "number")]
    pub bytes_downloaded: u64,
    #[ts(type = "number")]
    pub bytes_total: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    pub fonts: Vec<RecommendedFontStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DaemonCapabilities {
    pub platform: String,
    pub wallpaper_worker_available: bool,
    pub we_workshop_supported: bool,
    pub we_live_capture_supported: bool,
    pub pure_rust_diff: bool,
    pub subpanel_attach_supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub system_terminal_font: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub recommended_fonts: Option<Vec<RecommendedFontStatus>>,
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
    SyncFonts {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        mirror: Option<String>,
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
    AdaptivePaletteCleared,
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
    FontSyncStatus(FontSyncState),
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
        assert!((cfg.soft_glass.master_intensity - 1.65).abs() < 1e-6);
        assert!(!cfg.soft_glass.pure_white_light);
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::Preset);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Prism);
        assert!(!cfg.wallpaper.is_stage_active());

        cfg.apply_patch(ApogeeConfigPatch {
            theme: Some(ThemeConfig {
                color_scheme: ColorSchemeConfig {
                    mode: ColorThemeMode::FollowBackground,
                    preset: ColorThemePreset::Aurora,
                },
                ..ThemeConfig::default()
            }),
            soft_glass: Some(SoftGlassConfig {
                master_intensity: 9.5,
                pure_white_light: true,
            }),
            typography: Some(TypographyConfig {
                mono_family: "   ".to_string(),
                ..TypographyConfig::default()
            }),
            wallpaper: Some(WallpaperConfig {
                source: WallpaperSource::AuroraRipple,
                readability_veil: 1.5,
                pixelated: true,
                max_fps: 240,
                ..WallpaperConfig::default()
            }),
            ..Default::default()
        });
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowBackground);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Aurora);
        assert_eq!(cfg.soft_glass.master_intensity, 3.0);
        assert!(cfg.soft_glass.pure_white_light);
        assert_eq!(cfg.typography.mono_family, "Maple Mono");
        assert!(cfg.wallpaper.is_stage_active());
        assert!((cfg.wallpaper.readability_veil - 0.85).abs() < 1e-6);
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 60);

        cfg.apply_patch(ApogeeConfigPatch {
            soft_glass: Some(SoftGlassConfig {
                master_intensity: f32::NAN,
                pure_white_light: false,
            }),
            ..Default::default()
        });
        assert!((cfg.soft_glass.master_intensity - 1.65).abs() < 1e-6);
        assert!(!cfg.soft_glass.pure_white_light);
    }

    #[test]
    fn parse_v4_config_recovers_valid_sections_and_clamps() {
        let v4 = r#"{
            "schemaVersion": 4,
            "theme": {
                "colorScheme": {
                    "mode": "follow-background",
                    "preset": "amber"
                },
                "motion": "reduced"
            },
            "softGlass": {
                "masterIntensity": 1.8,
                "pureWhiteLight": true
            },
            "wallpaper": {
                "source": { "kind": "static-image", "path": "C:\\wall.png" },
                "maxFps": 45
            },
            "i18n": {
                "enabled": true
            }
        }"#;
        let cfg = parse_config_json(v4);
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowBackground);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Amber);
        assert_eq!(cfg.theme.motion, MotionTier::Reduced);
        assert!((cfg.soft_glass.master_intensity - 1.8).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);
        assert!(cfg.wallpaper.is_stage_active());
        assert!(cfg.wallpaper.source.supports_follow_background());
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert!(cfg.i18n.enabled);
        assert_eq!(cfg.typography, TypographyConfig::default());
        assert_eq!(
            cfg.wallpaper.remembered_sources.static_image_path,
            "C:\\wall.png"
        );
    }

    #[test]
    fn remembered_stage_sources_sanitizes_mirrors_clears_and_isolates_faults() {
        // 1. Existing config auto-mirrors active source and trims/rejects malformed remembered slots
        let raw = r#"{
            "schemaVersion": 4,
            "wallpaper": {
                "source": {
                    "kind": "wallpaper-engine-baked",
                    "workshop_id": "  2918341201  ",
                    "baked_video_path": "  D:\\WE\\2918341201.mp4  "
                },
                "rememberedSources": {
                    "staticImagePath": "  C:\\Wallpapers\\bg.avif  ",
                    "videoLoopPath": "C:\\bad\u0000clip.mp4",
                    "weSceneTitle": "Cyber\u007fCity"
                }
            }
        }"#;
        let mut cfg = parse_config_json(raw);
        assert_eq!(
            cfg.wallpaper.remembered_sources.static_image_path,
            "C:\\Wallpapers\\bg.avif"
        );
        assert_eq!(cfg.wallpaper.remembered_sources.video_loop_path, "");
        assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "2918341201");
        assert_eq!(
            cfg.wallpaper.remembered_sources.we_baked_video_path,
            "D:\\WE\\2918341201.mp4"
        );
        assert_eq!(cfg.wallpaper.remembered_sources.we_scene_title, "");

        // 2. Over-length (> 4096 bytes) slot is cleared to ""
        let oversized = "a".repeat(4097);
        cfg.wallpaper.remembered_sources.video_loop_path = oversized;
        cfg.sanitize();
        assert_eq!(cfg.wallpaper.remembered_sources.video_loop_path, "");

        // 3. Explicit clear to "" along with empty active source succeeds
        cfg.apply_patch(ApogeeConfigPatch {
            wallpaper: Some(WallpaperConfig {
                source: WallpaperSource::StaticImage {
                    path: String::new(),
                },
                remembered_sources: RememberedStageSources {
                    static_image_path: String::new(),
                    ..cfg.wallpaper.remembered_sources.clone()
                },
                ..cfg.wallpaper.clone()
            }),
            ..Default::default()
        });
        assert_eq!(cfg.wallpaper.remembered_sources.static_image_path, "");
        assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "2918341201");

        // 4. Corrupt rememberedSources in JSON recovers cleanly without dropping sibling wallpaper fields
        let corrupt = r#"{
            "schemaVersion": 4,
            "wallpaper": {
                "source": { "kind": "video-loop", "path": "D:\\loop.mp4" },
                "readabilityVeil": 0.45,
                "pixelated": true,
                "maxFps": 45,
                "rememberedSources": "not-an-object"
            }
        }"#;
        let recovered = parse_config_json(corrupt);
        assert!((recovered.wallpaper.readability_veil - 0.45).abs() < 1e-6);
        assert!(recovered.wallpaper.pixelated);
        assert_eq!(recovered.wallpaper.max_fps, 45);
        assert_eq!(
            recovered.wallpaper.remembered_sources.video_loop_path,
            "D:\\loop.mp4"
        );
        assert_eq!(recovered.wallpaper.remembered_sources.static_image_path, "");
    }

    #[test]
    fn terminal_font_protocol_sanitization_and_optional_wire_format() {
        let def = TypographyConfig::default();
        assert_eq!(def.terminal_font_family, None);
        let def_json = serde_json::to_value(&def).expect("serialize default typography");
        assert!(def_json.get("terminalFontFamily").is_none());

        let mut cfg = parse_config_json(
            r#"{
                "schemaVersion": 4,
                "typography": {
                    "monoFamily": "Maple Mono",
                    "terminalFontFamily": "   "
                }
            }"#,
        );
        assert_eq!(cfg.typography.terminal_font_family, None);

        cfg.apply_patch(ApogeeConfigPatch {
            typography: Some(TypographyConfig {
                terminal_font_family: Some("  Maple Mono NF CN  ".to_string()),
                ..TypographyConfig::default()
            }),
            ..Default::default()
        });
        assert_eq!(
            cfg.typography.terminal_font_family.as_deref(),
            Some("Maple Mono NF CN")
        );

        cfg.apply_patch(ApogeeConfigPatch {
            typography: Some(TypographyConfig {
                terminal_font_family: Some("Bad\nFont".to_string()),
                ..TypographyConfig::default()
            }),
            ..Default::default()
        });
        assert_eq!(cfg.typography.terminal_font_family, None);

        let caps_none = DaemonCapabilities {
            platform: "windows".to_string(),
            wallpaper_worker_available: true,
            we_workshop_supported: false,
            we_live_capture_supported: false,
            pure_rust_diff: true,
            subpanel_attach_supported: true,
            system_terminal_font: None,
            recommended_fonts: None,
        };
        let v_none = serde_json::to_value(&caps_none).expect("serialize caps none");
        assert!(v_none.get("systemTerminalFont").is_none());

        let caps_some = DaemonCapabilities {
            system_terminal_font: Some("Maple Mono NF CN".to_string()),
            ..caps_none
        };
        let v_some = serde_json::to_value(&caps_some).expect("serialize caps some");
        assert_eq!(
            v_some.get("systemTerminalFont").and_then(|v| v.as_str()),
            Some("Maple Mono NF CN")
        );
        let decoded: DaemonCapabilities =
            serde_json::from_value(v_some).expect("roundtrip caps some");
        assert_eq!(decoded, caps_some);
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
        ColorThemePreset::export_all_to(&out_dir).expect("export ColorThemePreset");
        ColorThemeMode::export_all_to(&out_dir).expect("export ColorThemeMode");
        ColorSchemeConfig::export_all_to(&out_dir).expect("export ColorSchemeConfig");
        PaletteTokenSet::export_all_to(&out_dir).expect("export PaletteTokenSet");
        AdaptivePalette::export_all_to(&out_dir).expect("export AdaptivePalette");
        SoftGlassConfig::export_all_to(&out_dir).expect("export SoftGlassConfig");
        TypographyConfig::export_all_to(&out_dir).expect("export TypographyConfig");
        MotionTier::export_all_to(&out_dir).expect("export MotionTier");
        ThemeConfig::export_all_to(&out_dir).expect("export ThemeConfig");
        WallpaperSource::export_all_to(&out_dir).expect("export WallpaperSource");
        AuroraFrameRate::export_all_to(&out_dir).expect("export AuroraFrameRate");
        AuroraRippleConfig::export_all_to(&out_dir).expect("export AuroraRippleConfig");
        RememberedStageSources::export_all_to(&out_dir).expect("export RememberedStageSources");
        WallpaperConfig::export_all_to(&out_dir).expect("export WallpaperConfig");
        MascotConfig::export_all_to(&out_dir).expect("export MascotConfig");
        I18nConfig::export_all_to(&out_dir).expect("export I18nConfig");
        TelemetryConfig::export_all_to(&out_dir).expect("export TelemetryConfig");
        WorkbenchConfig::export_all_to(&out_dir).expect("export WorkbenchConfig");
        ApogeeConfig::export_all_to(&out_dir).expect("export ApogeeConfig");
        ApogeeConfigPatch::export_all_to(&out_dir).expect("export ApogeeConfigPatch");
        ActivityState::export_all_to(&out_dir).expect("export ActivityState");
        FontInstallSource::export_all_to(&out_dir).expect("export FontInstallSource");
        RecommendedFontStatus::export_all_to(&out_dir).expect("export RecommendedFontStatus");
        FontSyncPhase::export_all_to(&out_dir).expect("export FontSyncPhase");
        FontSyncState::export_all_to(&out_dir).expect("export FontSyncState");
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
