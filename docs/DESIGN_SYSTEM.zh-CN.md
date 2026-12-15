# Apogee（远地点）视觉设计规范

> [English](./DESIGN_SYSTEM.md) | **简体中文**
>
> **美学方向：原生几何继承 + 高级光学与材质重塑（Native Geometry Inheritance + Elevated Optics & Materiality）**
> 尽可能不破坏 Antigravity 原生几何规范（圆角、尺寸、内边距、布局节奏），专注于重塑 **配色（Palette）**、**全窗背景（Stage）**、**双区材质（Material）**、**表面质感（Finish）** 与 **排版字体（Typography）** —— 日常 90% 静默克制，关键交互 10% 给予惊喜。
>
> **实现状态说明**：本文档是 Milestones 1–3 的**权威目标视觉规范**。各章节均标注 `[Implemented]` 或 `[Planned M1/M2/M3]`，避免将目标规划误认为当前 Milestone 0 骨架代码现状。

---

## 1. 核心设计原则 `[Planned M1]`

1. **原生几何继承（不破坏宿主几何）**
   - Apogee **绝不**强行压平、扭曲或破坏 Antigravity 的原生几何体系（圆角、控件高度、间距阶梯、内凹转角与布局流）。
   - 所有由 Apogee 注入的扩展 UI（`Apogee Console`、`Effort Slider`、`Telemetry HUD`、`Omni Viewer` 等）**必须完全对齐 Antigravity 自身的几何规范**（面板/卡片/按钮圆角、字号阶梯、控件高度、留白节奏），通过 `HostAdapter` 采样宿主 Token 并配合实机校准静态兜底，让插件如同原厂内置功能。
2. **90% 静默克制 + 10% 交互微惊喜**
   - **90% 克制耐看**：低彩度中性表面、清晰的视觉层级、严格守住 WCAG 2.1 AA/AAA 文本对比度；拒绝霓虹跑马灯、彩虹发光双边框以及干扰阅读的常驻粒子特效。
   - **10% 高光触点**：将精致与仪式感集中在用户**主动操作瞬间** —— 例如 **推理深度（Reasoning Effort）阻尼档位滑块** 的物理弹簧刻度、短弧 OKLCH 渐变指示与拉至最高档（Max/Ultrathink）时的短暂克制光感回弹；以及 `Smooth Caret`、轻柔 `Streaming Ink Fade` 和在生成时自动打盹（`0 FPS`）的可选像素伴侣。
3. **四大光学控制维度**
   - **配色（Palette）**：内置低疲劳精选深/浅色板，以及基于当前背景自动感知提取的自适应 OKLCH 配色。
   - **背景（Stage）**：贯穿全窗的背景媒体与程序化光学画布，统一受 `PerfGovernor` 调度治理。
   - **材质（Material）**：几何互斥的双区独立不透明度与模糊度控制，将内凹内容深池与外部框架壳体拉出清晰景深对比。
   - **质感（Finish）**：有界、低开销的表面细节精修 —— `1px` 顶部/内边缘折射微高光（深色 `rgba(255,255,255,0.06)` / 浅色 `rgba(255,255,255,0.55)`）、可选静态微颗粒纹理（不透明度 `<= 2%`，零运行时 GPU 重绘）以及透底场景下克制的单阶层次对比。

---

## 2. 双区材质对比模型 `[Planned M1]`

**全窗背景舞台（Plane 0 / Stage）** 完整打通整个窗口（`100vw × 100vh`）。在其之上，依据 Antigravity 原生界面布局自然划分为**两类几何互斥、可分别调节材质参数的区域**，用于自由构建前后景对比：

| 材质分区 | 覆盖界面区域 | AGY 原生深色基线 | 独立可调参数 |
| :--- | :--- | :--- | :--- |
| **Zone A — 内容深池区（Canvas Well）** | 内凹主内容区域：主对话阅读视口 + 右侧副面板（`Review`、`Open File`、`Terminal`、`Browser`、`Plugins`、`Background Tasks`）；支持单矩形或 L 型多矩形联合区域 | 原生深色模式下的纯黑内凹区域（保留原生内凹圆角） | `wellOpacity`（`0.0`–`1.0`）+ `wellBlurPx`（`0px`–`48px`） |
| **Zone B — 壳体框架区（Chrome Shell）** | 外部结构壳体：左侧导航边栏、顶部标题栏与停靠式底部输入框托盘 | 原生深色模式下的炭灰外框区域 | `shellOpacity`（`0.0`–`1.0`）+ `shellBlurPx`（`0px`–`48px`） |

### 渲染物理与透底材质纪律
- **几何互斥背板（零双重模糊）**：`#apogee-plane-shell`（Zone B）与 `#apogee-plane-well`（Zone A）**严禁重叠**。`#apogee-plane-shell` 必须通过 `clip-path: path(evenodd, ...)` 或 SVG 反向遮罩精确抠除 Zone A 几何区域（含其原生内凹圆角），从而保证 `wellBlurPx < shellBlurPx` 与 `wellOpacity < shellOpacity` 100% 独立生效。针对 Windows 非整数 DPI 缩放（`125%`/`150%`/`175%`）下的抗锯齿边缘细缝，采用 `0.5px` 微量补偿或借助宿主 `1px` 发丝线压边遮缝。
- **浮动 Prompt 输入框处理**：若 Prompt 输入框**悬浮**于滚动对话视口底部上方（位于 Plane 2 内部）而非停靠于 Zone A 外部，则**不得**依赖位于滚动文字之后的 Plane 1 背板（否则聊天记录会穿插进输入框背后）；此时悬浮输入框在 Plane 2 渲染自身的有界半透明/磨砂表面并复用 Zone B 材质参数。
- **零卡顿模糊与降级规则**：
  - **严禁**将实时 `backdrop-filter` 直接挂在高频滚动的对话容器或单条消息气泡上。
  - `#apogee-plane-shell` 与 `#apogee-plane-well` 作为 `#apogee-bg-stage` 的直接兄弟节点挂载，中间不得隔着带 `contain: paint` / `isolation: isolate` 的 Backdrop-Root 包裹容器；其视口坐标经由 `DomEventHub`（`ResizeObserver` + rAF `getBoundingClientRect()` + `window.resize`）同步。
  - 若宿主更新导致 Zone A 槽位暂时失配，自动优雅降级为全窗单层 Zone B 平面，绝不渲染错位镂空。
  - 模糊策略：静态图支持单次预烘焙；动态背景源采用**渲染器内 GPU-to-GPU 降采样 `<canvas>` 模糊**（如 `160×90` `drawImage()`，零 CPU `getImageData` 回读 + CSS `filter: blur()`）、实机基准验证的 **`decoupled-backdrop`** 或 **`flat`**（`0px` 模糊）。

---

## 3. 全窗 Stage 背景源 `[静态/视频为桩；光效/波纹/WE 规划于 M2]`

所有 Stage 背景源均隔离运行在 **Plane 0（`#apogee-bg-stage`）**，默认在 `PerfGovernor` 进入 `streaming`、`scrolling`、`blurred` 或 `hidden` 状态时硬停帧至 `0 FPS`：

1. **None（无背景）**：纯净色板表面（零舞台开销）。
2. **Static Image（静态壁纸）**：通过恒定内存流式 `/media/file` 展示本地图片。
3. **Video Loop（本地视频循环）**：基于 HTTP `206 Range` 硬件解码播放本地 MP4/WebM/AV1。
4. **Wallpaper Engine（视频直通 / 场景捕获烘焙 / 实时捕获）**：扫描 Steam 创意工坊（`431960`）；WE Video 壁纸直接流式播放或无损封装；WE Scene（`.pkg`）经由系统捕获（`windows-rs` WGC / `linux-wallpaperengine`）录帧，再调用用户 `PATH` 中的 `ffmpeg` 或 OS 原生硬件编码器烘焙交叉淡化循环（严禁打包 GPL `ffmpeg`）。macOS 无原生 WE 支持（使用本地静态/视频/程序化 Stage）。
5. **原生引导页光效（Onboarding Ambient Glow）**：100% 净室实现的氛围光效与抗色彩断层渐变场，灵感源自 **Google Antigravity 原生引导页光效**（严禁抄袭任何 GPL 代码或资产），在轻量画布/Worker 中运行并在繁忙时冻结至 `0 FPS`。
6. **字符海波纹（Character Sea Ripple）**：100% 净室实现的 `OffscreenCanvas` 字符波纹场，灵感源自 MIT 开源项目 **`Nwflower/dsh-claude-style`**，以跟随当前色板强调色的低对比细腻字符呈现，繁忙或失焦时即刻停帧。

---

## 4. 色彩体系与自适应 OKLCH 取色引擎 `[预设 M1；自适应 M2]`

### 4.1 内置精选克制预设
全部 4 套预设均严格满足 Zone A/B 感知亮度分离、`followHostScheme` 自动深浅配对，并通过显式 `--apogee-on-accent` 前景色保障强调按钮达到 **WCAG 2.1 AA（`>= 4.5:1`）** 对比度：

| 色板 ID | 基调 | Zone A（内容深池） | Zone B（壳体框架） | 主强调色 | 强调前景色 | 发丝分隔线 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `zenith-dark` | 冷调黑曜石 | `#090A0D`（$L\approx0.144$） | `#12141A`（$L\approx0.193$） | `#5B8CFF` | `#090A0D` | `rgba(255,255,255,0.08)` |
| `graphite-warm` | 克制暖炭黑 | `#0C0C0B`（$L\approx0.145$） | `#171614`（$L\approx0.201$） | `#D99B52` | `#0C0C0B` | `rgba(255,255,255,0.085)` |
| `alabaster-light` | 温润纸感浅色 | `#FAF9F5`（$L\approx0.982$） | `#EEECE6`（$L\approx0.944$） | `#2D5BFF` | `#FFFFFF` | `rgba(18,20,24,0.09)` |
| `porcelain-cool` | 清澈日光石板 | `#F7FAFE`（$L\approx0.985$） | `#E9EEF5`（$L\approx0.946$） | `#2463EB` | `#FFFFFF` | `rgba(15,23,42,0.09)` |

### 4.2 背景自适应主题与渐变色引擎（`Auto from Stage`）`[Planned M2]`
从静态壁纸、视频或实时场景中提取克制耐看、高可读的配色与短弧渐变，彻底杜绝刺眼霓虹或主线程卡顿：

- **渲染线程零像素读取**：全部采样与量化均在独立进程 `apogee-wallpaper` 中通过精简净室**纯 Rust Oklab/OKLCH** 算法完成（`64×64` 缩略图 `< 0.3 ms`，零冗余重型色彩库依赖）：
  - *静态图*：加载时一次性缩放到 `64×64` 提取（`< 1 ms`）。
  - *视频 / WE 烘焙循环*：烘焙或首次加载时均匀抽取 5–8 帧 `64×64` 关键帧聚合提取并缓存 JSON，播放期间 **0 像素读取**。
  - *WE 实时场景（可选）*：仅在 `PerfGovernor === 'active'` 时以 `2–3 s` 低频采样，并受感知色差 ΔE 滞回阈值门控。
  - *程序化 Stage（#5 引导页光效 / #6 字符海波纹）*：跳过像素采样以避免色彩循环依赖，直接沿用用户所选预设或该 Stage 自身的静态种子色相。
- **纯 OKLCH 映射、强制 sRGB 色域映射与对比度校验**：
  - 在 Oklab 空间提取 1 个主种子色相（$H_1$）与 1 个辅助色相（$H_2$），过滤极暗、过曝与无彩噪点。若遇到纯黑白/灰度壁纸（无有效彩色簇），确定性退化为中性灰阶（$C = 0$）并沿用当前基线预设的强调色相。
  - **双套深/浅输出**：`apogee-wallpaper` 在单次 `AdaptivePalette` 载荷中同时产出已校验的 `dark` 与 `light` 两套 Token，使前端 `followHostScheme` 切换零延迟（`0 ms`）。
  - **克制走廊 + 强制 sRGB 降彩度色域映射**：绝不将提取的原色直接涂满界面。每个生成的 OKLCH 颜色必须降彩度映射至 sRGB 色域内（$C \le C_{\max}(L, H)$，保色相 $H$ 与亮度 $L$）：
    - **深色模式**：Zone A 低彩炭黑（$L \in [0.12, 0.15],\; C \le 0.012$）、Zone B 抬亮外框（$L \in [0.17, 0.21],\; C \le 0.016$）、强调色目标 $L \approx 0.68,\; C \le \min(0.15, C_{\max})$。
    - **浅色模式**：Zone A（$L \in [0.96, 0.985],\; C \le 0.008$）、Zone B（$L \in [0.93, 0.955],\; C \le 0.012$）、强调色目标 $L \approx 0.50,\; C \le \min(0.15, C_{\max})$。
    - **对比度兜底**：动态选择 `--apogee-on-accent`（深墨色或 `#FFFFFF`）并按需微调强调色亮度 $L$，确保「强调色/Zone A」与「前景色/强调色」均满足 **WCAG 2.1 `>= 4.5:1`**（对黄/青色相尤为关键）。
  - **OKLCH 短弧渐变**：Effort 滑块轨道、Horizon Aura 与聚焦微光等点缀位采用 OKLCH 短弧插值（$H_1 \to H_2$ 或 $H_1 \to H_1 + 28^\circ$）。
  - **禁止 `:root` 变量过渡风暴**：严禁通过 `@property` 对 `:root` CSS 变量做 `1.5s–2.5s` 连续插值动画（会诱发 120–360 Hz 全 DOM 样式重算）。实时取色更新经 ΔE 滞回后离散下发，平滑过渡仅限定在 Plane 1 背板表面。

---

## 5. 排版与可变字体（Variable Font / VF）规范 `[UI-Kit 等宽已更新；全栈规划于 M1]`

在 Windows 平台上，原生 Antigravity 英文使用 **Google Sans**，而汉字直接降级到 **微软雅黑（Microsoft YaHei）**，造成字形与字重割裂。Apogee 建立按平台适配、纯本地离线优先的字体体系（**条件允许时一律优先选用 Variable Font / VF 版本**）：

| 字体角色 | 字体回退栈（按优先级） | 平台与状态 |
| :--- | :--- | :--- |
| **主界面与对话无衬线** | **Windows / Linux**：`'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif`<br>**macOS**：`'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif` | **M1 目标默认**。Win/Linux 在 Google Sans 后补充 **Noto Sans SC / CJK（优先 VF 版）** 消除微软雅黑降级；**macOS 保留系统原生 `PingFang SC`** 不强行覆盖。 |
| **等宽与数字遥测** | `'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace` | **当前默认**。首选 **Maple Mono**（优先 VF / NF CN 版），向下优雅回退至 JetBrains Mono / Cascadia Code / 系统等宽；所有数字遥测强制 `font-variant-numeric: tabular-nums`。 |
| **中文衬线（预留）** | `'Noto Serif SC', 'Noto Serif CJK SC', serif` | **预留**，供后续阅读模式与编排场景使用（优先 VF 版）。 |
| **英文展示衬线（预留）** | `'Instrument Serif', 'Noto Serif SC', Georgia, serif` | **预留**，供后续 Home Dashboard 等展示型标题使用；当前默认界面暂不启用。 |
| **英文正文衬线（预留）** | `'Crimson Pro', 'Noto Serif SC', Georgia, serif` | **预留**（优先 VF 版），供后续长文阅读与引用场景使用；当前默认界面暂不启用。 |

### 离线字体交付规则 `[Planned M1/M2]`
- **严禁通过 `rust-embed` 内嵌 CJK VF 字体**：`Noto Sans SC` / `Noto Serif SC` 单个 VF WOFF2 文件达 8–16 MB，内嵌会直接击穿 `apogee-daemon` 的 `8–15 MB RSS` 与轻量单二进制目标。
- **优先命中 OS 已安装的 VF 字体**（在 Windows 上通过显式字重声明规避 `local()` 误绑静态 Regular 产生伪粗体的问题）。
- **外置可选本地字体目录**：通过独立的恒定内存流式路由 `/fonts/*`（带预计算 ETag 缓存）按需加载用户放置在 `~/.config/apogee/fonts/`（`%APPDATA%\Apogee\fonts\`）中的离线 WOFF2 VF 字体包 —— **运行时零外网 CDN 请求**。
- **CSP 兼容加载**：通过带 `X-Apogee-Token` 请求头的 `fetch()` → `ArrayBuffer` → `new FontFace(...)` + `document.fonts.add(...)` 注册本地字体，既绕开严格 `font-src` CSP 限制，又避免在静态 CSS 中硬编码每启动轮换的 `?token=` 导致缓存失效。

---

## 6. 净室开源生态参考（MIT / 宽松协议）

以下开源项目仅作理念与算法级参考，Apogee 坚持 100% 净室独立实现（严禁复制任何 GPL-3.0/GPLv2 代码或资源）：
- **色彩科学**：Oklab/OKLCH 感知色彩空间（Björn Ottosson，公共领域/MIT）、Google Material Color Utilities 色阶分离理念（Apache-2.0）、`wallust`（MIT）、Radix Colors 12 级语义色阶（MIT）。
- **克制色板与字符海波纹**：`Nwflower/dsh-claude-style`（MIT —— 暖炭黑/纸感克制调色与字符海波纹概念）、`0DNANCY/agy-claude-style`（MIT）、Flexoki / Vesper / Catppuccin / Rosé Pine（MIT）。
- **光效参考**：Google Antigravity 原生引导页氛围光效与抗断层渐变（100% 净室实现）。
- **字体生态**：Maple Mono（OFL-1.1）、Noto Sans/Serif CJK（OFL-1.1）、Instrument Serif（OFL-1.1）、Crimson Pro（OFL-1.1）。
- **交互微惊喜与工作台参考**：`LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider`、`Microqian2th/dsh-codex-effort-slider`、`mobius/dsh-performance-slider`、`ATtacK030130/antigrative-dashboard`、`yiheng8023/antigravity-chinese`、`wp3171216237/dsh-TUI`、`claudenoshujin/claude-web`。
