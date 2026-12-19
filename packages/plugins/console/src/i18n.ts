import type { ApogeeUiLocale, HostI18nMode } from '@apogee/kernel';

export interface ConsoleMessages {
  readonly triggerAria: string;
  readonly triggerTitle: string;
  readonly brandSub: string;
  readonly closeEsc: string;
  readonly tabs: {
    readonly appearance: string;
    readonly background: string;
    readonly workbench: string;
    readonly system: string;
  };
  readonly palettes: {
    readonly zenithDark: string;
    readonly graphiteWarm: string;
    readonly alabasterLight: string;
    readonly porcelainCool: string;
    readonly auto: string;
  };
  readonly lightPalettes: {
    readonly prismSectoral: string;
    readonly auroraSectoral: string;
    readonly warmGoldSolid: string;
    readonly iceCyanSolid: string;
    readonly pureWhiteSoftLight: string;
    readonly autoStage: string;
  };
  readonly motionTiers: {
    readonly precision: string;
    readonly reduced: string;
    readonly off: string;
  };
  readonly stageSources: {
    readonly none: string;
    readonly auroraRipple: string;
    readonly staticImage: string;
    readonly videoLoop: string;
  };
  readonly auroraPalettes: {
    readonly followTheme: string;
    readonly cobalt: string;
    readonly aurora: string;
    readonly nebula: string;
    readonly amber: string;
    readonly monochrome: string;
  };
  readonly frameRates: {
    readonly native: string;
    readonly fps60: string;
    readonly fps30: string;
  };
  readonly sections: {
    readonly palette: string;
    readonly softGlass: string;
    readonly typography: string;
    readonly opticalPipeline: string;
    readonly fullBleedStage: string;
    readonly auroraRipple: string;
    readonly companionRig: string;
    readonly localizationTelemetry: string;
    readonly workbenchModules: string;
    readonly runtimeTelemetry: string;
    readonly hostDiagnostics: string;
  };
  readonly optics: {
    readonly followHostScheme: string;
    readonly followHostSchemeDesc: string;
    readonly masterIntensity: string;
    readonly lightGradientPalette: string;
    readonly monospaceFamily: string;
    readonly customMonoAria: string;
    readonly preferVfCjk: string;
    readonly preferVfCjkDesc: string;
    readonly localFonts: string;
    readonly localFontsDesc: string;
    readonly motion: string;
    readonly smoothCaret: string;
    readonly smoothCaretDesc: string;
    readonly streamingInkFade: string;
    readonly streamingInkFadeDesc: string;
  };
  readonly stage: {
    readonly enableStage: string;
    readonly enableStageDesc: string;
    readonly stageSource: string;
    readonly stageOpacity: string;
    readonly localMediaPath: string;
    readonly localMediaAria: string;
    readonly localMediaPlaceholder: string;
    readonly apply: string;
    readonly pauseOnStreaming: string;
    readonly pauseOnStreamingDesc: string;
    readonly pauseOnBlur: string;
    readonly pauseOnBlurDesc: string;
    readonly horizonPalette: string;
    readonly auroraPaletteAria: string;
    readonly frameRate: string;
    readonly auroraGlow: string;
    readonly dotWave: string;
    readonly matrixOpacity: string;
    readonly motionSpeed: string;
    readonly clickRipples: string;
    readonly clickRipplesDesc: string;
    readonly hoverParallax: string;
    readonly hoverParallaxDesc: string;
    readonly pixelMascot: string;
    readonly pixelMascotDesc: string;
  };
  readonly tools: {
    readonly hostLocalization: string;
    readonly hostLocalizationDesc: string;
    readonly interfaceLanguage: string;
    readonly interfaceLanguageAria: string;
    readonly allLanguagesAria: string;
    readonly systemDefault: string;
    readonly localizeSwarm: string;
    readonly localizeSwarmDesc: string;
    readonly telemetryHud: string;
    readonly telemetryHudDesc: string;
    readonly effortSlider: string;
    readonly inlineDiff: string;
    readonly omniViewer: string;
    readonly chatMode: string;
  };
  readonly system: {
    readonly perfGovernor: string;
    readonly softGlassSurfaces: string;
    readonly pooledSuffix: string;
    readonly pointLight: string;
    readonly pointLightSuspended: string;
    readonly pointLightIdle: string;
    readonly daemonRss: string;
    readonly wallpaperWorker: string;
    readonly workerStopped: string;
    readonly mountedPlugins: string;
    readonly surfaceRole: string;
    readonly regionAFrame: string;
    readonly regionANone: string;
    readonly matchedSlots: string;
    readonly frames: string;
    readonly subPanelAttach: string;
    readonly hostI18n: string;
    readonly hostTokenPrefixes: string;
    readonly enabled: string;
    readonly off: string;
    readonly none: string;
    readonly footerLocalBadge: string;
  };
}

const MESSAGES_EN: ConsoleMessages = {
  triggerAria: 'Apogee Console',
  triggerTitle: 'Apogee Console (Alt+Shift+A)',
  brandSub: '远地点',
  closeEsc: 'ESC',
  tabs: {
    appearance: 'Optics',
    background: 'Stage',
    workbench: 'Tools',
    system: 'Core',
  },
  palettes: {
    zenithDark: 'Zenith',
    graphiteWarm: 'Graphite',
    alabasterLight: 'Alabaster',
    porcelainCool: 'Porcelain',
    auto: 'Auto',
  },
  lightPalettes: {
    prismSectoral: 'Prism',
    auroraSectoral: 'Aurora',
    warmGoldSolid: 'Warm Gold',
    iceCyanSolid: 'Ice Cyan',
    pureWhiteSoftLight: 'Soft Light',
    autoStage: 'Auto',
  },
  motionTiers: {
    precision: 'Precision',
    reduced: 'Reduced',
    off: 'Off',
  },
  stageSources: {
    none: 'None (Solid)',
    auroraRipple: 'Aurora Ripple',
    staticImage: 'Static Image',
    videoLoop: 'Video Loop',
  },
  auroraPalettes: {
    followTheme: 'Follow Theme',
    cobalt: 'Cobalt',
    aurora: 'Aurora',
    nebula: 'Nebula',
    amber: 'Amber',
    monochrome: 'Mono',
  },
  frameRates: {
    native: 'Native',
    fps60: '60 FPS',
    fps30: '30 FPS',
  },
  sections: {
    palette: 'Palette',
    softGlass: 'Soft Glass',
    typography: 'Typography',
    opticalPipeline: 'Optical Pipeline',
    fullBleedStage: 'Full-Bleed Stage',
    auroraRipple: 'Aurora Ripple',
    companionRig: 'Companion Rig',
    localizationTelemetry: 'Localization & Telemetry',
    workbenchModules: 'Workbench Modules',
    runtimeTelemetry: 'Runtime Telemetry',
    hostDiagnostics: 'Host Surface Diagnostics',
  },
  optics: {
    followHostScheme: 'Follow Host Scheme',
    followHostSchemeDesc: 'Auto-pair curated dark/light preset with Antigravity',
    masterIntensity: 'Master Intensity',
    lightGradientPalette: 'Light Gradient Palette',
    monospaceFamily: 'Monospace Family',
    customMonoAria: 'Custom monospace font family',
    preferVfCjk: 'Prefer VF CJK',
    preferVfCjkDesc: 'Noto Sans SC VF on Win/Linux; preserves PingFang SC on macOS',
    localFonts: 'Local Fonts',
    localFontsDesc: 'Load offline WOFF2 bundles from daemon /fonts/*',
    motion: 'Motion',
    smoothCaret: 'Smooth Caret',
    smoothCaretDesc: 'GPU transform caret tracking',
    streamingInkFade: 'Streaming Ink Fade',
    streamingInkFadeDesc: 'CSS.highlights zero-DOM-mutation text fade',
  },
  stage: {
    enableStage: 'Enable Stage',
    enableStageDesc: 'Full-bleed Plane 0 stage & Soft Glass',
    stageSource: 'Stage Source',
    stageOpacity: 'Stage Opacity',
    localMediaPath: 'Local Media Path',
    localMediaAria: 'Local media path',
    localMediaPlaceholder: 'C:\\path\\to\\wallpaper.avif or .mp4',
    apply: 'Apply',
    pauseOnStreaming: 'Auto-Pause on Stream & Scroll',
    pauseOnStreamingDesc: 'Hard-pauses stage rendering to 0 FPS during activity',
    pauseOnBlur: 'Pause on Window Blur',
    pauseOnBlurDesc: 'Zero GPU draw while Antigravity is unfocused',
    horizonPalette: 'Horizon Palette',
    auroraPaletteAria: 'Aurora Palette',
    frameRate: 'Frame Rate',
    auroraGlow: 'Aurora Glow',
    dotWave: 'Dot Wave',
    matrixOpacity: 'Matrix Opacity',
    motionSpeed: 'Motion Speed',
    clickRipples: 'Click Ripples',
    clickRipplesDesc: '2D matrix wave & 3D dot ocean rings on click',
    hoverParallax: 'Hover Parallax',
    hoverParallaxDesc: 'Subtle damped horizon & dot-wave cursor wake',
    pixelMascot: 'Pixel Mascot',
    pixelMascotDesc: 'OffscreenCanvas worker above composer (0 FPS when busy)',
  },
  tools: {
    hostLocalization: 'Host Localization',
    hostLocalizationDesc: 'Official built-in Antigravity catalogs (follows OS by default)',
    interfaceLanguage: 'Interface Language',
    interfaceLanguageAria: 'Interface Language',
    allLanguagesAria: 'All official Antigravity languages',
    systemDefault: 'System Default',
    localizeSwarm: 'Localize Swarm Panel',
    localizeSwarmDesc: 'Container-pruned Swarm chrome translation',
    telemetryHud: 'Quota & Context Telemetry HUD',
    telemetryHudDesc: 'Precision numeric & bar telemetry (no vial)',
    effortSlider: 'Reasoning Effort Slider',
    inlineDiff: 'Pure-Rust Inline Diff',
    omniViewer: 'Omni Range File Viewer',
    chatMode: 'Chat Mode Workspace',
  },
  system: {
    perfGovernor: 'PerfGovernor',
    softGlassSurfaces: 'Soft Glass Surfaces',
    pooledSuffix: 'pooled',
    pointLight: 'Point Light',
    pointLightSuspended: 'suspended (0 fps)',
    pointLightIdle: '0 fps (idle)',
    daemonRss: 'Daemon RSS',
    wallpaperWorker: 'Wallpaper Worker',
    workerStopped: 'stopped (0 B)',
    mountedPlugins: 'Mounted Plugins',
    surfaceRole: 'Surface Role',
    regionAFrame: 'Region A Frame',
    regionANone: 'none',
    matchedSlots: 'Matched Slots',
    frames: 'Frames (Same / X-Origin)',
    subPanelAttach: 'Sub-Panel Attach',
    hostI18n: 'Host i18n',
    hostTokenPrefixes: 'Host Token Prefixes',
    enabled: 'enabled',
    off: 'off',
    none: 'none',
    footerLocalBadge: 'MIT · PURE LOCAL',
  },
};

const MESSAGES_ZH_CN: ConsoleMessages = {
  triggerAria: 'Apogee 控制台',
  triggerTitle: 'Apogee 控制台 (Alt+Shift+A)',
  brandSub: '远地点',
  closeEsc: 'ESC',
  tabs: {
    appearance: '光学',
    background: '舞台',
    workbench: '工具',
    system: '核心',
  },
  palettes: {
    zenithDark: '深空',
    graphiteWarm: '石墨',
    alabasterLight: '雪花石',
    porcelainCool: '冷瓷',
    auto: '自动',
  },
  lightPalettes: {
    prismSectoral: '棱镜',
    auroraSectoral: '极光',
    warmGoldSolid: '暖金',
    iceCyanSolid: '冰青',
    pureWhiteSoftLight: '柔光',
    autoStage: '自动',
  },
  motionTiers: {
    precision: '精密',
    reduced: '减弱',
    off: '关闭',
  },
  stageSources: {
    none: '无（纯色）',
    auroraRipple: '极光波纹',
    staticImage: '静态图片',
    videoLoop: '循环视频',
  },
  auroraPalettes: {
    followTheme: '跟随主题',
    cobalt: '钴蓝',
    aurora: '极光',
    nebula: '星云',
    amber: '琥珀',
    monochrome: '单色',
  },
  frameRates: {
    native: '原生',
    fps60: '60 FPS',
    fps30: '30 FPS',
  },
  sections: {
    palette: '调色板',
    softGlass: '柔光玻璃',
    typography: '排版字体',
    opticalPipeline: '视觉与动效',
    fullBleedStage: '全局背景舞台',
    auroraRipple: '极光波纹',
    companionRig: '桌面伙伴',
    localizationTelemetry: '语言与遥测',
    workbenchModules: '工作台模块',
    runtimeTelemetry: '运行遥测',
    hostDiagnostics: '宿主表面诊断',
  },
  optics: {
    followHostScheme: '跟随宿主明暗',
    followHostSchemeDesc: '自动匹配 Antigravity 的深色 / 浅色外观',
    masterIntensity: '光源主强度',
    lightGradientPalette: '光源渐变色卡',
    monospaceFamily: '等宽字体',
    customMonoAria: '自定义等宽字体家族',
    preferVfCjk: '优先可变中文字体',
    preferVfCjkDesc: 'Win/Linux 优先 Noto Sans SC 可变字体；macOS 保留苹方',
    localFonts: '本地字体包',
    localFontsDesc: '从守护进程 /fonts/* 流式加载离线 WOFF2 字体',
    motion: '动效等级',
    smoothCaret: '平滑光标',
    smoothCaretDesc: 'GPU 变换驱动的平滑输入光标跟踪',
    streamingInkFade: '流式墨水渐显',
    streamingInkFadeDesc: '基于 CSS.highlights 的零 DOM 变更文本渐显',
  },
  stage: {
    enableStage: '启用背景舞台',
    enableStageDesc: '全窗口 Plane 0 背景层与柔光玻璃',
    stageSource: '背景源',
    stageOpacity: '背景不透明度',
    localMediaPath: '本地媒体路径',
    localMediaAria: '本地媒体路径',
    localMediaPlaceholder: 'C:\\path\\to\\wallpaper.avif 或 .mp4',
    apply: '应用',
    pauseOnStreaming: '流式输出与滚动时暂停',
    pauseOnStreamingDesc: '活跃输出或滚动期间将背景渲染硬暂停至 0 FPS',
    pauseOnBlur: '窗口失焦时暂停',
    pauseOnBlurDesc: 'Antigravity 处于后台时零 GPU 渲染开销',
    horizonPalette: '地平线色板',
    auroraPaletteAria: '极光色板',
    frameRate: '帧率',
    auroraGlow: '极光辉光',
    dotWave: '点阵波浪',
    matrixOpacity: '字符矩阵不透明度',
    motionSpeed: '动画速度',
    clickRipples: '点击涟漪',
    clickRipplesDesc: '点击时触发二维字符波纹与三维点阵扩散环',
    hoverParallax: '悬停视差',
    hoverParallaxDesc: '跟随鼠标的阻尼地平线视差与点阵尾迹',
    pixelMascot: '像素伙伴',
    pixelMascotDesc: '输入框上方的 OffscreenCanvas 独立工作线程（忙碌时 0 FPS）',
  },
  tools: {
    hostLocalization: '宿主界面本地化',
    hostLocalizationDesc: '接入 Antigravity 官方内置多语言词典（默认跟随系统）',
    interfaceLanguage: '界面语言',
    interfaceLanguageAria: '界面语言',
    allLanguagesAria: 'Antigravity 全部官方语言',
    systemDefault: '跟随系统',
    localizeSwarm: '汉化 Swarm 协作面板',
    localizeSwarmDesc: '容器剪枝翻译 Swarm 侧栏界面（跳过消息正文）',
    telemetryHud: '配额与上下文遥测栏',
    telemetryHudDesc: '精密数字与进度条遥测展示',
    effortSlider: '思考强度阻尼滑块',
    inlineDiff: '纯 Rust 行内差异对比',
    omniViewer: '全范围文件查看器',
    chatMode: '纯净对话模式工作区',
  },
  system: {
    perfGovernor: '性能调度器',
    softGlassSurfaces: '柔光玻璃表面',
    pooledSuffix: '复用池',
    pointLight: '鼠标点光源',
    pointLightSuspended: '已挂起 (0 fps)',
    pointLightIdle: '0 fps (空闲)',
    daemonRss: '守护进程内存',
    wallpaperWorker: '壁纸工作进程',
    workerStopped: '已停止 (0 B)',
    mountedPlugins: '已挂载插件',
    surfaceRole: '表面角色',
    regionAFrame: 'A 区框架几何',
    regionANone: '无',
    matchedSlots: '匹配宿主槽位',
    frames: '内嵌帧 (同源 / 跨源)',
    subPanelAttach: '子面板挂载',
    hostI18n: '宿主多语言',
    hostTokenPrefixes: '宿主令牌前缀',
    enabled: '已启用',
    off: '关闭',
    none: '无',
    footerLocalBadge: 'MIT · 纯本地运行',
  },
};

const MESSAGES_ZH_TW: ConsoleMessages = {
  triggerAria: 'Apogee 控制台',
  triggerTitle: 'Apogee 控制台 (Alt+Shift+A)',
  brandSub: '遠地點',
  closeEsc: 'ESC',
  tabs: {
    appearance: '光學',
    background: '舞台',
    workbench: '工具',
    system: '核心',
  },
  palettes: {
    zenithDark: '深空',
    graphiteWarm: '石墨',
    alabasterLight: '雪花石',
    porcelainCool: '冷瓷',
    auto: '自動',
  },
  lightPalettes: {
    prismSectoral: '稜鏡',
    auroraSectoral: '極光',
    warmGoldSolid: '暖金',
    iceCyanSolid: '冰青',
    pureWhiteSoftLight: '柔光',
    autoStage: '自動',
  },
  motionTiers: {
    precision: '精密',
    reduced: '減弱',
    off: '關閉',
  },
  stageSources: {
    none: '無（純色）',
    auroraRipple: '極光波紋',
    staticImage: '靜態圖片',
    videoLoop: '循環影片',
  },
  auroraPalettes: {
    followTheme: '跟隨主題',
    cobalt: '鈷藍',
    aurora: '極光',
    nebula: '星雲',
    amber: '琥珀',
    monochrome: '單色',
  },
  frameRates: {
    native: '原生',
    fps60: '60 FPS',
    fps30: '30 FPS',
  },
  sections: {
    palette: '調色板',
    softGlass: '柔光玻璃',
    typography: '排版字體',
    opticalPipeline: '視覺與動效',
    fullBleedStage: '全域背景舞台',
    auroraRipple: '極光波紋',
    companionRig: '桌面夥伴',
    localizationTelemetry: '語言與遙測',
    workbenchModules: '工作台模組',
    runtimeTelemetry: '執行遙測',
    hostDiagnostics: '宿主表面診斷',
  },
  optics: {
    followHostScheme: '跟隨宿主明暗',
    followHostSchemeDesc: '自動配對 Antigravity 的深色 / 淺色外觀',
    masterIntensity: '光源主強度',
    lightGradientPalette: '光源漸層色卡',
    monospaceFamily: '等寬字體',
    customMonoAria: '自訂等寬字體家族',
    preferVfCjk: '優先可變中文字體',
    preferVfCjkDesc: 'Win/Linux 優先 Noto Sans SC 可變字體；macOS 保留蘋方',
    localFonts: '本機字體包',
    localFontsDesc: '從背景程式 /fonts/* 串流載入離線 WOFF2 字體',
    motion: '動效等級',
    smoothCaret: '平滑游標',
    smoothCaretDesc: 'GPU 變換驅動的平滑輸入游標追蹤',
    streamingInkFade: '串流墨水漸顯',
    streamingInkFadeDesc: '基於 CSS.highlights 的零 DOM 變更文字漸顯',
  },
  stage: {
    enableStage: '啟用背景舞台',
    enableStageDesc: '全視窗 Plane 0 背景層與柔光玻璃',
    stageSource: '背景來源',
    stageOpacity: '背景不透明度',
    localMediaPath: '本機媒體路徑',
    localMediaAria: '本機媒體路徑',
    localMediaPlaceholder: 'C:\\path\\to\\wallpaper.avif 或 .mp4',
    apply: '套用',
    pauseOnStreaming: '串流輸出與捲動時暫停',
    pauseOnStreamingDesc: '活躍輸出或捲動期間將背景渲染硬暫停至 0 FPS',
    pauseOnBlur: '視窗失焦時暫停',
    pauseOnBlurDesc: 'Antigravity 處於背景時零 GPU 渲染開銷',
    horizonPalette: '地平線色板',
    auroraPaletteAria: '極光色板',
    frameRate: '影格率',
    auroraGlow: '極光輝光',
    dotWave: '點陣波浪',
    matrixOpacity: '字元矩陣不透明度',
    motionSpeed: '動畫速度',
    clickRipples: '點擊漣漪',
    clickRipplesDesc: '點擊時觸發二維字元波紋與三維點陣擴散環',
    hoverParallax: '懸停視差',
    hoverParallaxDesc: '跟隨滑鼠的阻尼地平線視差與點陣尾跡',
    pixelMascot: '像素夥伴',
    pixelMascotDesc: '輸入框上方的 OffscreenCanvas 獨立工作執行緒（忙碌時 0 FPS）',
  },
  tools: {
    hostLocalization: '宿主介面本地化',
    hostLocalizationDesc: '接入 Antigravity 官方內建多語系詞典（預設跟隨系統）',
    interfaceLanguage: '介面語言',
    interfaceLanguageAria: '介面語言',
    allLanguagesAria: 'Antigravity 全部官方語言',
    systemDefault: '跟隨系統',
    localizeSwarm: '中文化 Swarm 協作面板',
    localizeSwarmDesc: '容器剪枝翻譯 Swarm 側欄介面（跳過訊息正文）',
    telemetryHud: '配額與上下文遙測欄',
    telemetryHudDesc: '精密數字與進度條遙測顯示',
    effortSlider: '思考強度阻尼滑桿',
    inlineDiff: '純 Rust 行內差異比對',
    omniViewer: '全範圍檔案檢視器',
    chatMode: '純淨對話模式工作區',
  },
  system: {
    perfGovernor: '效能排程器',
    softGlassSurfaces: '柔光玻璃表面',
    pooledSuffix: '複用池',
    pointLight: '滑鼠點光源',
    pointLightSuspended: '已暫停 (0 fps)',
    pointLightIdle: '0 fps (閒置)',
    daemonRss: '背景程式記憶體',
    wallpaperWorker: '桌布工作程序',
    workerStopped: '已停止 (0 B)',
    mountedPlugins: '已掛載外掛',
    surfaceRole: '表面角色',
    regionAFrame: 'A 區框架幾何',
    regionANone: '無',
    matchedSlots: '符合宿主槽位',
    frames: '內嵌框架 (同源 / 跨源)',
    subPanelAttach: '子面板掛載',
    hostI18n: '宿主多語系',
    hostTokenPrefixes: '宿主權杖前綴',
    enabled: '已啟用',
    off: '關閉',
    none: '無',
    footerLocalBadge: 'MIT · 純本機執行',
  },
};

export function getConsoleMessages(uiLocale: ApogeeUiLocale): ConsoleMessages {
  switch (uiLocale) {
    case 'zh-CN':
      return MESSAGES_ZH_CN;
    case 'zh-TW':
      return MESSAGES_ZH_TW;
    default:
      return MESSAGES_EN;
  }
}

export const QUICK_LOCALE_OPTIONS: readonly string[] = [
  'auto',
  'zh-CN',
  'zh-TW',
  'en',
  'ja',
  'ko',
];

const NATIVE_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  'zh-cn': '简体中文',
  'zh-tw': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
};

export function formatLocaleNativeName(code: string, uiLocale: ApogeeUiLocale): string {
  const trimmed = code.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === 'auto') {
    return getConsoleMessages(uiLocale).tools.systemDefault;
  }
  const override = NATIVE_LABEL_OVERRIDES[lower];
  if (override) return override;

  if (typeof Intl === 'object' && Intl !== null) {
    const DisplayNamesCtor = (Intl as { DisplayNames?: typeof Intl.DisplayNames }).DisplayNames;
    if (typeof DisplayNamesCtor === 'function') {
      try {
        const display = new DisplayNamesCtor([trimmed], { type: 'language' }).of(trimmed);
        if (display) {
          const cp = display.codePointAt(0);
          if (cp !== undefined) {
            const first = String.fromCodePoint(cp);
            const upper = first.toLocaleUpperCase(trimmed);
            return upper !== first ? upper + display.slice(first.length) : display;
          }
          return display;
        }
      } catch {
        // Fall through to raw locale code.
      }
    }
  }
  return trimmed;
}

export function formatHostI18nDiagnostic(
  mode: HostI18nMode,
  effectiveLocale: string,
  uiLocale: ApogeeUiLocale
): string {
  const m = getConsoleMessages(uiLocale);
  if (mode === 'off') return m.system.off;
  return `${mode} · ${effectiveLocale}`;
}
