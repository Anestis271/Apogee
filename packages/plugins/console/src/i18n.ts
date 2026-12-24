import type { ApogeeUiLocale, HostI18nMode } from '@apogee/kernel';

export interface ConsoleMessages {
  readonly triggerAria: string;
  readonly triggerTitle: string;
  readonly resetDefaults: string;
  readonly resetDefaultsTitle: string;
  readonly resetDefaultsDone: string;
  readonly closeEsc: string;
  readonly tabs: {
    readonly appearance: string;
    readonly background: string;
    readonly workbench: string;
    readonly system: string;
  };
  readonly colorThemes: {
    readonly prism: string;
    readonly aurora: string;
    readonly cobalt: string;
    readonly nebula: string;
    readonly amber: string;
    readonly mono: string;
    readonly followHost: string;
    readonly followBackground: string;
    readonly schemeAria: string;
    readonly followHostHint: string;
    readonly followBgDisabledTooltip: string;
    readonly followBgGuideDesc: string;
    readonly followBgGuideAction: string;
    readonly followBgAwaitingHint: string;
    readonly followBgMonoHint: string;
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
    readonly wallpaperEngine: string;
  };
  readonly wallpaperEngine: {
    readonly modeLabel: string;
    readonly baked: string;
    readonly live: string;
    readonly macUnsupported: string;
    readonly m2Notice: string;
    readonly bakedPathLabel: string;
    readonly bakedPathPlaceholder: string;
    readonly workshopIdLabel: string;
    readonly workshopIdPlaceholder: string;
  };
  readonly frameRates: {
    readonly native: string;
    readonly fps60: string;
    readonly fps30: string;
  };
  readonly sections: {
    readonly colorScheme: string;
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
    readonly masterIntensity: string;
    readonly pureWhiteLight: string;
    readonly pureWhiteLightDesc: string;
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
  readonly fontSync: {
    readonly title: string;
    readonly syncingTitle: string;
    readonly failedTitle: string;
    readonly desc: string;
    readonly downloadAction: string;
    readonly downloadingAction: string;
    readonly retryAction: string;
    readonly phaseDownloading: string;
    readonly phaseVerifying: string;
    readonly phaseExtracting: string;
    readonly mirrorHint: string;
    readonly unknownError: string;
  };
  readonly stage: {
    readonly stageSource: string;
    readonly readabilityVeil: string;
    readonly readabilityVeilDesc: string;
    readonly glassVeilRelief: string;
    readonly glassVeilReliefDesc: string;
    readonly glassVeilEffective: (reliefPct: number, effectiveGlassVeilPct: number) => string;
    readonly pixelated: string;
    readonly pixelatedDesc: string;
    readonly localMediaPath: string;
    readonly localMediaAria: string;
    readonly localMediaPlaceholder: string;
    readonly apply: string;
    readonly pauseOnStreaming: string;
    readonly pauseOnStreamingDesc: string;
    readonly pauseOnBlur: string;
    readonly pauseOnBlurDesc: string;
    readonly frameRate: string;
    readonly auroraGlow: string;
    readonly dotWave: string;
    readonly matrixOpacity: string;
    readonly motionSpeed: string;
    readonly edgeAurora: string;
    readonly edgeAuroraDesc: string;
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
  resetDefaults: 'Reset',
  resetDefaultsTitle: 'Restore default Apogee parameters',
  resetDefaultsDone: 'Restored',
  closeEsc: 'ESC',
  tabs: {
    appearance: 'Optics',
    background: 'Stage',
    workbench: 'Tools',
    system: 'Core',
  },
  colorThemes: {
    prism: 'Prism',
    aurora: 'Aurora',
    cobalt: 'Cobalt',
    nebula: 'Nebula',
    amber: 'Amber',
    mono: 'Mono',
    followHost: 'Follow Host',
    followBackground: 'Follow Background',
    schemeAria: 'Unified Color Scheme',
    followHostHint:
      'Derives glow & stage spectrum from Antigravity theme; native host accents stay untouched.',
    followBgDisabledTooltip: 'Select Static Image, Video Loop, or Wallpaper Engine in Stage first',
    followBgGuideDesc:
      'Follow Background derives accents and spectrum from a Static Image, Video Loop, or Wallpaper Engine stage.',
    followBgGuideAction: 'Choose Stage →',
    followBgAwaitingHint: 'Waiting for a valid wallpaper — temporarily using {preset}.',
    followBgMonoHint: 'Monochrome wallpaper detected — using neutral contrast palette.',
  },
  motionTiers: {
    precision: 'Precision',
    reduced: 'Reduced',
    off: 'Off',
  },
  stageSources: {
    none: 'None (Solid)',
    auroraRipple: 'Follow Color Scheme',
    staticImage: 'Static Image',
    videoLoop: 'Video Loop',
    wallpaperEngine: 'Wallpaper Engine',
  },
  wallpaperEngine: {
    modeLabel: 'Capture Mode',
    baked: 'Baked Loop',
    live: 'Live Capture',
    macUnsupported:
      'Wallpaper Engine is unavailable on macOS. Use Static Image, Video Loop, or Follow Color Scheme.',
    m2Notice: 'Steam Workshop scanning and Baked/Live capture engines arrive in Milestone 2.',
    bakedPathLabel: 'Pre-Baked Video Path (Optional)',
    bakedPathPlaceholder: 'C:\\path\\to\\baked-loop.mp4',
    workshopIdLabel: 'Workshop ID',
    workshopIdPlaceholder: 'e.g. 2849103842',
  },
  frameRates: {
    native: 'Native',
    fps60: '60 FPS',
    fps30: '30 FPS',
  },
  sections: {
    colorScheme: 'Color Scheme',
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
    masterIntensity: 'Master Intensity',
    pureWhiteLight: 'Pure White Light',
    pureWhiteLightDesc: 'Use neutral soft white cursor glow instead of the color scheme gradient',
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
  fontSync: {
    title: 'Recommended Fonts Missing',
    syncingTitle: 'Syncing Recommended Fonts',
    failedTitle: 'Font Sync Failed',
    desc: 'Download offline font bundles into the local Apogee/fonts directory.',
    downloadAction: 'Download Fonts',
    downloadingAction: 'Downloading…',
    retryAction: 'Retry',
    phaseDownloading: 'Downloading',
    phaseVerifying: 'Verifying SHA-256',
    phaseExtracting: 'Extracting',
    mirrorHint: 'CLI / Mirror: apogee-daemon fonts sync --mirror <url>',
    unknownError: 'Download failed. Check your connection or try a mirror.',
  },
  stage: {
    stageSource: 'Stage Source',
    readabilityVeil: 'Readability Veil',
    readabilityVeilDesc: 'Blend background tone over media to keep text crisp',
    glassVeilRelief: 'Glass Veil Relief',
    glassVeilReliefDesc: 'Reduce veil inside Soft Glass surfaces to keep refraction vivid',
    glassVeilEffective: (reliefPct, effectiveGlassVeilPct) =>
      `-${reliefPct}% (glass ${effectiveGlassVeilPct}%)`,
    pixelated: 'Pixelated Rendering',
    pixelatedDesc: 'Use crisp nearest-neighbor pixels for pixel-art wallpapers',
    localMediaPath: 'Local Media Path',
    localMediaAria: 'Local media path',
    localMediaPlaceholder: 'C:\\path\\to\\wallpaper.avif or .mp4',
    apply: 'Apply',
    pauseOnStreaming: 'Auto-Pause on Stream & Scroll',
    pauseOnStreamingDesc: 'Hard-pauses stage rendering to 0 FPS during activity',
    pauseOnBlur: 'Pause on Window Blur',
    pauseOnBlurDesc: 'Zero GPU draw while Antigravity is unfocused',
    frameRate: 'Frame Rate',
    auroraGlow: 'Aurora Glow',
    dotWave: 'Aurora Lattice',
    matrixOpacity: 'Matrix Opacity',
    motionSpeed: 'Motion Speed',
    edgeAurora: 'Edge Aurora',
    edgeAuroraDesc: 'Compact flowing aurora behind left sidebar & top titlebar glass',
    clickRipples: 'Click Ripples',
    clickRipplesDesc: '2D matrix wave & synchronized aurora refraction on click',
    hoverParallax: 'Hover Parallax',
    hoverParallaxDesc: 'Subtle damped aurora silk draft & halftone lattice shimmer',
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
  resetDefaults: '恢复默认',
  resetDefaultsTitle: '恢复所有 Apogee 默认参数',
  resetDefaultsDone: '已恢复',
  closeEsc: 'ESC',
  tabs: {
    appearance: '光学',
    background: '舞台',
    workbench: '工具',
    system: '核心',
  },
  colorThemes: {
    prism: '棱镜',
    aurora: '极光',
    cobalt: '钴蓝',
    nebula: '星云',
    amber: '琥珀',
    mono: '钛银',
    followHost: '跟随宿主主题',
    followBackground: '跟随背景',
    schemeAria: '统一配色方案',
    followHostHint: '沿用 Antigravity 宿主主题强调色并自动合成光效与极光光谱，不覆写宿主按钮色。',
    followBgDisabledTooltip: '请先在「舞台」中选择静态壁纸、动态视频或 Wallpaper Engine',
    followBgGuideDesc: '「跟随背景」需先在舞台中选用静态壁纸、动态视频或 Wallpaper Engine。',
    followBgGuideAction: '前往选择背景 →',
    followBgAwaitingHint: '等待有效壁纸取色，当前暂用「{preset}」。',
    followBgMonoHint: '检测到黑白/无彩色壁纸，已启用中性对比色板。',
  },
  motionTiers: {
    precision: '精密',
    reduced: '减弱',
    off: '关闭',
  },
  stageSources: {
    none: '无背景（纯色）',
    auroraRipple: '跟随配色方案',
    staticImage: '静态壁纸',
    videoLoop: '动态视频',
    wallpaperEngine: 'Wallpaper Engine',
  },
  wallpaperEngine: {
    modeLabel: '捕获模式',
    baked: '离线烘焙',
    live: '实时捕获',
    macUnsupported: 'macOS 暂不支持 Wallpaper Engine，请改用静态壁纸、动态视频或跟随配色方案。',
    m2Notice: 'Steam 创意工坊扫描与离线烘焙 / 实时捕获引擎将在 Milestone 2 落地。',
    bakedPathLabel: '预烘焙视频路径（可选）',
    bakedPathPlaceholder: 'C:\\path\\to\\baked-loop.mp4',
    workshopIdLabel: '创意工坊 ID',
    workshopIdPlaceholder: '例如 2849103842',
  },
  frameRates: {
    native: '原生',
    fps60: '60 FPS',
    fps30: '30 FPS',
  },
  sections: {
    colorScheme: '配色方案',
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
    masterIntensity: '光源主强度',
    pureWhiteLight: '纯净柔白光',
    pureWhiteLightDesc: '鼠标光源使用纯净柔白光，不随配色方案着色',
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
  fontSync: {
    title: '缺少推荐字体',
    syncingTitle: '正在同步推荐字体',
    failedTitle: '字体同步失败',
    desc: '可一键下载离线字体包到本地 Apogee/fonts 目录。',
    downloadAction: '下载缺失字体',
    downloadingAction: '正在下载…',
    retryAction: '重试',
    phaseDownloading: '正在下载',
    phaseVerifying: '正在校验 SHA-256',
    phaseExtracting: '正在解压',
    mirrorHint: '镜像 / CLI：apogee-daemon fonts sync --mirror <url>',
    unknownError: '下载失败，请检查网络连接或使用镜像源重试。',
  },
  stage: {
    stageSource: '背景源',
    readabilityVeil: '可读性护盾',
    readabilityVeilDesc: '在媒体壁纸上叠加底色蒙层以保障文字清晰可读',
    glassVeilRelief: '玻璃护盾减免',
    glassVeilReliefDesc: '降低柔光玻璃内的蒙层浓度，兼顾正文可读性与折射质感',
    glassVeilEffective: (reliefPct, effectiveGlassVeilPct) =>
      `−${reliefPct}%（玻璃 ${effectiveGlassVeilPct}%）`,
    pixelated: '像素风锐利渲染',
    pixelatedDesc: '使用最近邻采样保持像素画壁纸的锐利边缘',
    localMediaPath: '本地媒体路径',
    localMediaAria: '本地媒体路径',
    localMediaPlaceholder: 'C:\\path\\to\\wallpaper.avif 或 .mp4',
    apply: '应用',
    pauseOnStreaming: '流式输出与滚动时暂停',
    pauseOnStreamingDesc: '活跃输出或滚动期间将背景渲染硬暂停至 0 FPS',
    pauseOnBlur: '窗口失焦时暂停',
    pauseOnBlurDesc: 'Antigravity 处于后台时零 GPU 渲染开销',
    frameRate: '帧率',
    auroraGlow: '极光辉光',
    dotWave: '极光点阵',
    matrixOpacity: '字符矩阵不透明度',
    motionSpeed: '动画速度',
    edgeAurora: '侧栏与顶栏极光',
    edgeAuroraDesc: '在左侧栏与顶部标题栏背后补充短极光带，增强柔光玻璃折射',
    clickRipples: '点击涟漪',
    clickRipplesDesc: '点击时触发二维字符波纹与同步极光折射涟漪',
    hoverParallax: '悬停视差',
    hoverParallaxDesc: '跟随鼠标的阻尼极光流场微动与半色调点阵微光',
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
  resetDefaults: '恢復預設',
  resetDefaultsTitle: '恢復所有 Apogee 預設參數',
  resetDefaultsDone: '已恢復',
  closeEsc: 'ESC',
  tabs: {
    appearance: '光學',
    background: '舞台',
    workbench: '工具',
    system: '核心',
  },
  colorThemes: {
    prism: '稜鏡',
    aurora: '極光',
    cobalt: '鈷藍',
    nebula: '星雲',
    amber: '琥珀',
    mono: '鈦銀',
    followHost: '跟隨宿主主題',
    followBackground: '跟隨背景',
    schemeAria: '統一配色方案',
    followHostHint: '沿用 Antigravity 宿主主題強調色並自動合成光效與極光光譜，不覆寫宿主按鈕色。',
    followBgDisabledTooltip: '請先在「舞台」中選擇靜態桌布、動態影片或 Wallpaper Engine',
    followBgGuideDesc: '「跟隨背景」需先在舞台中選用靜態桌布、動態影片或 Wallpaper Engine。',
    followBgGuideAction: '前往選擇背景 →',
    followBgAwaitingHint: '等待有效桌布取色，目前暫用「{preset}」。',
    followBgMonoHint: '偵測到黑白／無彩色桌布，已啟用中性對比色板。',
  },
  motionTiers: {
    precision: '精密',
    reduced: '減弱',
    off: '關閉',
  },
  stageSources: {
    none: '無背景（純色）',
    auroraRipple: '跟隨配色方案',
    staticImage: '靜態桌布',
    videoLoop: '動態影片',
    wallpaperEngine: 'Wallpaper Engine',
  },
  wallpaperEngine: {
    modeLabel: '擷取模式',
    baked: '離線烘焙',
    live: '即時擷取',
    macUnsupported: 'macOS 暫不支援 Wallpaper Engine，請改用靜態桌布、動態影片或跟隨配色方案。',
    m2Notice: 'Steam 工作坊掃描與離線烘焙／即時擷取引擎將於 Milestone 2 落地。',
    bakedPathLabel: '預烘焙影片路徑（可選）',
    bakedPathPlaceholder: 'C:\\path\\to\\baked-loop.mp4',
    workshopIdLabel: '工作坊 ID',
    workshopIdPlaceholder: '例如 2849103842',
  },
  frameRates: {
    native: '原生',
    fps60: '60 FPS',
    fps30: '30 FPS',
  },
  sections: {
    colorScheme: '配色方案',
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
    masterIntensity: '光源主強度',
    pureWhiteLight: '純淨柔白光',
    pureWhiteLightDesc: '滑鼠光源使用純淨柔白光，不隨配色方案著色',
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
  fontSync: {
    title: '缺少推薦字體',
    syncingTitle: '正在同步推薦字體',
    failedTitle: '字體同步失敗',
    desc: '可一鍵下載離線字體包至本機 Apogee/fonts 目錄。',
    downloadAction: '下載缺失字體',
    downloadingAction: '正在下載…',
    retryAction: '重試',
    phaseDownloading: '正在下載',
    phaseVerifying: '正在校驗 SHA-256',
    phaseExtracting: '正在解壓',
    mirrorHint: '鏡像 / CLI：apogee-daemon fonts sync --mirror <url>',
    unknownError: '下載失敗，請檢查網路連線或使用鏡像來源重試。',
  },
  stage: {
    stageSource: '背景來源',
    readabilityVeil: '可讀性護盾',
    readabilityVeilDesc: '在媒體桌布上疊加底色遮罩以確保文字清晰可讀',
    glassVeilRelief: '玻璃護盾減免',
    glassVeilReliefDesc: '降低柔光玻璃內的遮罩濃度，兼顧內文可讀性與折射質感',
    glassVeilEffective: (reliefPct, effectiveGlassVeilPct) =>
      `−${reliefPct}%（玻璃 ${effectiveGlassVeilPct}%）`,
    pixelated: '像素風銳利渲染',
    pixelatedDesc: '使用最近鄰取樣保持像素畫桌布的銳利邊緣',
    localMediaPath: '本機媒體路徑',
    localMediaAria: '本機媒體路徑',
    localMediaPlaceholder: 'C:\\path\\to\\wallpaper.avif 或 .mp4',
    apply: '套用',
    pauseOnStreaming: '串流輸出與捲動時暫停',
    pauseOnStreamingDesc: '活躍輸出或捲動期間將背景渲染硬暫停至 0 FPS',
    pauseOnBlur: '視窗失焦時暫停',
    pauseOnBlurDesc: 'Antigravity 處於背景時零 GPU 渲染開銷',
    frameRate: '影格率',
    auroraGlow: '極光輝光',
    dotWave: '極光點陣',
    matrixOpacity: '字元矩陣不透明度',
    motionSpeed: '動畫速度',
    edgeAurora: '側欄與頂欄極光',
    edgeAuroraDesc: '在左側欄與頂部標題列背後補充短極光帶，增強柔光玻璃折射',
    clickRipples: '點擊漣漪',
    clickRipplesDesc: '點擊時觸發二維字元波紋與同步極光折射漣漪',
    hoverParallax: '懸停視差',
    hoverParallaxDesc: '跟隨滑鼠的阻尼極光流場微動與半色調點陣微光',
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
