# Apogee（远地点）视觉设计规范

> [English](./DESIGN_SYSTEM.md) | **简体中文**
>
> **美学方向：原生几何继承 + 高级光学与材质重塑（Native Geometry Inheritance + Elevated Optics & Materiality）**
> 尽可能不破坏 Antigravity 原生几何规范（圆角、尺寸、内边距、布局节奏），专注于重塑 **配色（Palette）**、**全窗背景（Stage）**、**双区材质（Material）**、**表面质感（Finish）** 与 **排版字体（Typography）** —— 日常 90% 静默克制，关键交互 10% 给予惊喜。

---

## 1. 核心设计原则

1. **原生几何继承（不破坏宿主几何）**
   - Apogee **绝不**强行压平、扭曲或破坏 Antigravity 的原生几何体系（圆角、控件高度、间距阶梯、内凹转角与布局流）。
   - 所有由 Apogee 注入的扩展 UI（`Apogee Console`、`Effort Slider`、`Telemetry HUD`、`Omni Viewer` 等）**必须完全对齐 Antigravity 自身的几何规范**（面板/卡片/按钮圆角、字号阶梯、控件高度、留白节奏），让插件看起来如同原厂内置功能，而非外挂浮层。
2. **90% 静默克制 + 10% 交互微惊喜**
   - **90% 克制耐看**：低彩度中性表面、清晰的视觉层级、严格守住 WCAG AA/AAA 文本对比度；拒绝杀马特霓虹跑马灯、彩虹发光双边框以及干扰阅读的常驻粒子特效。
   - **10% 高光触点**：将精致与仪式感集中在用户**主动操作瞬间** —— 例如 **推理深度（Reasoning Effort）阻尼档位滑块** 的物理弹簧刻度、短弧 OKLCH 渐变指示与拉至最高档（Max/Ultrathink）时的短暂克制光感回弹；以及 `Smooth Caret`、轻柔 `Streaming Ink Fade` 和在生成时自动打盹（`0 FPS`）的可选像素伴侣。
3. **四大光学控制维度**
   - **配色（Palette）**：内置低疲劳精选深/浅色板，以及基于当前背景自动感知提取的自适应配色。
   - **背景（Stage）**：贯穿全窗的背景媒体与程序化光学画布，统一受 `PerfGovernor` 调度治理。
   - **材质（Material）**：双区独立不透明度与模糊度控制，将内凹内容深池与外部框架壳体拉出清晰景深对比。
   - **质感（Finish）**：克制的边缘折射微高光、透底后的层次去脏控制与可选零开销静态微颗粒纹理。

---

## 2. 双区材质对比模型（全窗 Stage + 两类独立可调区域）

**全窗背景舞台（Plane 0 / Stage）** 完整打通整个窗口（`100vw × 100vh`）。在其之上，依据 Antigravity 原生界面布局自然划分为**两类可分别调节材质参数的区域**，用于自由构建前后景对比与层次感：

| 材质分区 | 覆盖界面区域 | AGY 原生深色基线 | 独立可调参数 |
| :--- | :--- | :--- | :--- |
| **Zone A — 内容深池区（Canvas Well）** | 内凹主内容区域：主对话阅读视口 + 右侧副面板（`Review`、`Open File`、`Terminal`、`Browser`、`Plugins`、`Background Tasks`） | 原生深色模式下的纯黑内凹区域（带原生左上内凹圆角） | `wellOpacity`（`0.0`–`1.0`）+ `wellBlurPx`（`0px`–`48px`） |
| **Zone B — 壳体框架区（Chrome Shell）** | 外部结构壳体：左侧导航边栏、顶部标题栏、底部 Prompt 输入框托盘与输入卡片 | 原生深色模式下的炭灰外框区域 | `shellOpacity`（`0.0`–`1.0`）+ `shellBlurPx`（`0px`–`48px`） |

### 透底材质与零卡顿约束
- **保几何、控材质**：完整保留 Zone A 的原生内凹圆角与 Zone B 侧栏/输入框圆角；开启全窗背景时，收敛区域内部冗余的实色叠加层，避免半透明叠半透明导致发灰发脏。
- **零卡顿模糊红线**：**严禁**将实时 `backdrop-filter` 直接挂在高频滚动的对话容器或单条消息气泡上。Zone A 与 Zone B 的独立模糊均通过**位于 UI 背后、完全静止的非滚动解耦背板**（经由 `DomEventHub` 的 `ResizeObserver` 仅在缩放/拖拽分割线时同步边界与圆角）或 `apogee-wallpaper` 预烘焙模糊纹理实现，确保滚动与 AI 流式输出稳锁 120–360 Hz 原生刷新率。

---

## 3. 全窗 Stage 背景源（6 类）

所有 Stage 背景源均隔离运行在 **Plane 0（`#apogee-bg-stage`）**，且在 `PerfGovernor` 进入 `streaming`、`scrolling`、`blurred` 或 `hidden` 状态时**必须立即硬停帧至 `0 FPS`**：

1. **None（无背景）**：纯净色板表面（零舞台开销）。
2. **Static Image（静态壁纸）**：通过零拷贝 `/media/file` 直接展示本地图片。
3. **Video Loop（本地视频循环）**：基于 HTTP `206 Range` 硬件解码播放本地 MP4/WebM/AV1。
4. **Wallpaper Engine（烘焙循环 / 实时捕获）**：扫描 Steam 创意工坊（`431960`），默认单次硬件烘焙为无缝循环视频，可选在独立 `apogee-wallpaper` 子进程中启用原生实时捕获。
5. **原生引导页光效（Onboarding Ambient Glow）**：100% 净室实现的氛围光效与抗色彩断层渐变场，**直接参考 Google Antigravity 原生引导页光效**（社区视觉套件如 Obsidian Prism 亦有同源致敬；严格不抄袭任何 GPL 代码或资产），在轻量画布/Worker 中运行并受 `PerfGovernor` `0 FPS` 停帧控制。
6. **字符海波纹（Character Sea Ripple）**：100% 净室实现的 `OffscreenCanvas` 字符波纹场，灵感源自 MIT 开源项目 **`Nwflower/dsh-claude-style`**，以跟随当前色板强调色的低对比细腻字符呈现，繁忙或失焦时即刻停帧。

---

## 4. 色彩体系与背景自适应取色引擎

### 4.1 内置精选克制预设
内置 4 套面向长时间阅读调校的预设，明确拉开 Zone A 与 Zone B 亮度阶梯，并在开启 `followHostScheme` 时自动配对深/浅色板：

| 色板 ID | 基调 | Zone A（内容深池） | Zone B（壳体框架） | 主强调色 | 发丝分隔线 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `zenith-dark` | 冷调黑曜石 | `#090A0D` | `#12141A` | `#5B8CFF` | `rgba(255,255,255,0.08)` |
| `graphite-warm` | 克制暖炭黑 | `#111110` | `#1A1917` | `#D99B52` | `rgba(255,255,255,0.085)` |
| `alabaster-light` | 温润纸感浅色 | `#FAF9F5` | `#EEECE6` | `#2D5BFF` | `rgba(18,20,24,0.09)` |
| `porcelain-cool` | 清澈日光石板 | `#F7FAFE` | `#E9EEF5` | `#2463EB` | `rgba(15,23,42,0.09)` |

### 4.2 背景自适应主题与渐变色引擎（`Auto from Stage`）
从静态壁纸、视频或实时场景中自动提取克制耐看、高对比可读的配色与短弧渐变，彻底避免朴素 RGB 均值导致的“荧光杀马特”或前端读像素卡顿：

- **渲染线程零像素读取**：全部采样与量化均在独立进程 `apogee-wallpaper`（Rust）中完成：
  - *静态图*：加载时一次性缩放到 `64×64` 提取（`< 1 ms`）。
  - *视频 / WE 烘焙循环*：烘焙或首次加载时均匀抽取 5–8 帧 `64×64` 关键帧聚合提取并缓存 JSON，播放期间 **0 像素读取**。
  - *WE 实时场景（可选）*：仅在 `PerfGovernor === 'active'` 时以 `2–3 s` 低频采样，配合感知色差 ΔE 滞回阈值与 `1.5s–2.5s` CSS 缓动，杜绝颜色频闪。
- **感知均匀色空间量化（OKLCH / HCT）**：借助 MIT / Apache-2.0 Rust 色彩库（`quantette`、`okolors`、`palette`、`material-colors`）在 **Oklab / OKLCH**（或 **Material HCT**）空间提取 1 个主种子色相 $H_1$ 与 1 个辅助色相 $H_2$，过滤极暗、过曝与无彩噪点。
- **克制彩度走廊与对比度约束**：绝不将提取的原色直接涂满界面，而是强制映射到安全的亮度 $L$ 与彩度 $C$ 走廊：
  - **深色模式**：Zone A 低彩有色炭黑（$L \in [0.12, 0.15],\; C \le 0.012$）；Zone B 略抬亮的同色相外框（$L \in [0.17, 0.21],\; C \le 0.016$）；强调色锁定可读对比度（$L \approx 0.68,\; C \in [0.11, 0.15]$）。
  - **浅色模式**：自动镜像反转亮度阶梯 —— Zone A（$L \approx 0.97,\; C \le 0.008$）、Zone B（$L \approx 0.94,\; C \le 0.012$）、强调色（$L \approx 0.50,\; C \in [0.12, 0.16]$）。
  - **OKLCH 短弧渐变**：Effort 滑块轨道、Horizon Aura 与聚焦微光等点缀位采用 OKLCH 短弧插值（$H_1 \to H_2$ 或 $H_1 \to H_1 + 28^\circ$），避免 RGB 渐变中间发灰变脏。

---

## 5. 排版与可变字体（Variable Font / VF）规范

在 Windows 平台上，原生 Antigravity 英文使用 **Google Sans**，而所有汉字会直接降级到 **微软雅黑（Microsoft YaHei）**，造成中英文字形气质与字重严重割裂。Apogee 建立纯本地、离线优先的字体体系（**条件允许时一律优先选用 Variable Font / VF 版本**）：

| 字体角色 | 字体回退栈（按优先级） | 状态与用途说明 |
| :--- | :--- | :--- |
| **主界面与对话无衬线** | `'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, -apple-system, sans-serif` | **默认启用**。紧接 Google Sans 补充 **Noto Sans SC / CJK（优先 VF 版）**，消除微软雅黑降级，保持中英文一致的现代几何观感与连续字重过渡。 |
| **中文衬线（预留）** | `'Noto Serif SC', 'Noto Serif CJK SC', serif` | **预留**，供后续阅读模式、标题与编排类场景使用（优先 VF 版）。 |
| **英文展示衬线（预留）** | `'Instrument Serif', 'Noto Serif SC', Georgia, serif` | **预留**，供后续 Home Dashboard 标题或特殊仪式感标题位使用；当前默认界面暂不启用。 |
| **英文正文衬线（预留）** | `'Crimson Pro', 'Noto Serif SC', Georgia, serif` | **预留**（优先 VF 版），供后续长文阅读、引用块或编辑感界面场景使用；当前默认界面暂不启用。 |
| **等宽与数字遥测** | `'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace` | **默认启用**，用于代码块、技术标签及所有数字遥测（强制 `font-variant-numeric: tabular-nums`）。 |

### 离线字体交付策略
- 优先命中用户本机已安装的操作系统 VF 字体，避免重复占用内存。
- 支持通过 `apogee-daemon` 的 `/assets/fonts/*`（含 `ETag` 缓存与 `unicode-range` 按需分片）提供本地离线 WOFF2 VF 字体包，**运行时零外网字体 CDN 请求**。

---

## 6. 净室开源生态参考（MIT / 宽松协议）

以下开源项目仅作理念与算法级参考，Apogee 坚持 100% 净室独立实现（严禁复制任何 GPL-3.0/GPLv2 代码或资源）：
- **色彩科学与 Rust 取色**：`quantette`、`okolors`、`palette`、`material-colors`（MIT / Apache-2.0）、Google Material Color Utilities（Apache-2.0）、`wallust`（MIT）、Radix Colors 12 级色阶（MIT）。
- **克制色板与字符海波纹**：`Nwflower/dsh-claude-style`（MIT —— 暖炭黑/纸感克制调色与字符海波纹概念）、`0DNANCY/agy-claude-style`（MIT）、Flexoki / Vesper / Catppuccin / Rosé Pine（MIT）。
- **光效参考**：Google Antigravity 原生引导页氛围光效与抗断层渐变（净室实现）。
- **交互微惊喜与工作台参考**：`LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider`、`Microqian2th/dsh-codex-effort-slider`、`mobius/dsh-performance-slider`、`ATtacK030130/antigrative-dashboard`、`yiheng8023/antigravity-chinese`、`wp3171216237/dsh-TUI`、`claudenoshujin/claude-web`。
