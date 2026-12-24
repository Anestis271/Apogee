# Apogee 视觉设计规范

> [English](./DESIGN_SYSTEM.md) | **简体中文**
>
> **美学方向：原生几何继承 + 柔光玻璃与自适应光学（Native Geometry Inheritance + Soft Glass & Adaptive Optics）**
> 完整尊重 Antigravity 原生几何规范（圆角、尺寸、内边距、布局节奏），专注于重塑 **配色（Palette）**、**全窗背景（Stage）**、**柔光玻璃材质（`@apogee/soft-glass`）**、**指针点光源质感（Finish）** 与 **可变字体排版（Typography）** —— 日常 90% 静默克制，关键交互 10% 给予惊喜。
>
> **实现状态说明**：各章节均显式标注 `[Implemented]` 或 `[Planned M2/M3]`，严格区分当前 Schema v4 已实现代码与剩余 Milestones 2–3 规划目标。

---

## 1. 核心设计原则 `[Implemented]`

1. **原生几何继承（不破坏宿主几何）**
   - Apogee **绝不**强行压平、扭曲或破坏 Antigravity 的原生几何体系（圆角、控件高度、间距阶梯、内倒角与布局流）。
   - 所有由 Apogee 注入的扩展 UI（`Apogee Console`、`Effort Slider`、`Telemetry HUD`、`Omni Viewer` 等）**必须完全对齐 Antigravity 自身的几何规范**（面板/卡片/按钮圆角、字号阶梯、控件高度、留白节奏），通过 `HostAdapter` 采样宿主 Token 并配合实机校准静态兜底，让插件如同原厂内置功能。
   - **原生嵌入式标题栏触发按钮与对齐 AGY 规范的控制台 UI 套件**：`Apogee Console` 将 `24×24` 单色 Apogee 字母标 SVG 按钮（`-webkit-app-region: no-drag`，对齐宿主原生 `28×28px` 圆形标题栏按钮样式，悬停与展开时点亮主题强调色圆点）直接嵌入 Antigravity 标题栏右侧操作组（紧邻 `⋮` / Overview 开关最右侧，并在新建对话页面持久化保持）。右侧非阻塞浮层 Shadow DOM 抽屉（`.ap-rail`，`398px` 宽，静止隐藏、仅滚动时显现的 AGY 同款 `8px` 无箭头内缩悬浮胶囊滚动条，无冗余底栏）在顶栏展示一体化 `APOGEE` 矢量词标，并全面对齐 Antigravity 设置页控件与布局规范（`@apogee/ui-kit`）：静默透明、悬停显底色的 `28×28px` 圆形重置与 `×` 关闭图标按钮（配 AGY 同款胶囊 Tooltip，零系统黑框 `title` 提示）、内嵌 `32px` 全圆角滑动胶囊 Tab 栏、清晰无衬线分组标题搭配 `16px` 圆角平铺分组卡片（`.ap-card-group`，内含 `1px` 贯通分隔线、零嵌套柔光玻璃）、`44×24px` 配 `16px` 白色圆珠的胶囊开关、`32px` 凹槽滑动分段胶囊、对齐 AGY 语音音量的 `6px` 强调色进度轨 + `12px` 强调色圆点胶囊滑块、`9999px` UI 无衬线全圆角输入框 / 自定义 `12px` 浮层 + `7px` 圆角选项下拉框（以 `.ap-rail` 非嵌套同级兄弟承载 Tier-2 `leaf-plate` 柔光玻璃与局部点光源） / 主次按钮、滑块数值与诊断项统一采用 UI 无衬线 + `tabular-nums`（仅对 CLI 命令保留等宽字体），以及同心 `12px` 单选卡片风格的配色方案与背景源选择器。
2. **90% 静默克制 + 10% 交互微惊喜**
   - **90% 克制耐看**：低彩度中性表面、清晰锐利的光学折射、严格守住 WCAG 2.1 AA/AAA 文本对比度；拒绝霓虹跑马灯、彩虹发光双边框以及干扰阅读的常驻粒子特效。
   - **10% 高光触点**：将精致与仪式感集中在用户**主动操作瞬间** —— 随光标游走且静止自动休眠至 `0 FPS` 的柔光玻璃倒角光、**推理深度（Reasoning Effort）阻尼档位滑块**的物理弹簧刻度与短弧 OKLCH 渐变指示（拉至最高档 Max/Ultrathink 时短暂克制光感回弹）、`Smooth Caret`、轻柔 `Streaming Ink Fade`，以及生成时自动打盹（`0 FPS`）的可选像素伴侣。
3. **四大光学控制维度**
   - **配色方案（Color Scheme）**：深浅基底 100% 自动跟随 Antigravity 原生设置（控制台零重复深浅切换），对称 4×2 统一选择网格内置 6 套强调色 + 6 色标渐变 + WCAG AA 语义状态色方案（默认 `Prism`、`Aurora`、`Cobalt`、`Nebula`、`Amber`、`Mono`）、实时读取 Antigravity 原生/`/theme` 令牌合成光谱的「跟随宿主主题（`Follow Host`）」，以及面向媒体背景的进程外纯 Rust OKLCH `跟随背景（Follow Background）`。
   - **背景（Stage）**：位于 Plane 0 贯穿全窗的 5 类背景源（`无背景`、`跟随配色方案 / Aurora Ripple`、`静态壁纸`、`本地视频`、`Wallpaper Engine`），统一受 `PerfGovernor` 调度治理；媒体源提供专属 `可读性护盾`（`0–85%`）、`玻璃护盾减免`（`0–50%`）与 `像素风锐利渲染` 控件，并与官方 `/theme` 壁纸无损共存。
   - **材质（Material — 柔光玻璃）**：基于共享 `@apogee/soft-glass` 的 SVG 折射柔光玻璃，**全部 37 项 `SOFT_GLASS_BASE_OPTICS` 参数锁定默认（零冗杂材质滑块）**，在 Plane 1（Region A L 形外框）与 Plane 2（原生 Antigravity 界面 + Shadow DOM 控制台）间严格执行零嵌套不变量。
   - **质感（Finish — 下沉原生层叠点光源与平铺高亮）**：原生层叠 WebGL2 `GlassPointLightEngine`（Plane 3）将柔光玻璃倒角与内部散射光严格置于**玻璃背板之上、文字/光标/图标与上层控件之下**，默认自动继承统一配色方案的 6 色标扇区渐变，仅暴露两项极简用户控制（`masterIntensity` + `pureWhiteLight` 纯白光源覆写开关），并规定承载于柔光玻璃之上的强调控件严格使用平铺半透明填充 + 原生发丝边框。

---

## 2. 柔光玻璃材质模型（`@apogee/soft-glass`）`[已实现 — Schema v4]`

历史 CSS 磨砂玻璃背板已彻底废弃，全面替换为 **柔光玻璃** 四平面光学架构。全部光学物理内核收敛于共享工作区包 `@apogee/soft-glass`（供 `theme-optics` 与 `console` 共享引入，严禁 `@apogee/kernel` 引入）。

### 2.1 四平面光学层级

| 光学平面 | 承载节点 / 归属 | 视觉职责与几何形态 | 性能与反嵌套契约 |
| :--- | :--- | :--- | :--- |
| **Plane 0 — 全窗背景舞台** | `#apogee-bg-stage`（`wallpaper`） | 贯穿全窗 `100vw × 100vh` 的媒体或统一程序化背景舞台（`StaticImage`、`VideoLoop`、`WallpaperEngine`、`AuroraRipple`） | `contain: strict; isolation: isolate`；`PerfGovernor` 在 `streaming`/`scrolling`/`blurred`/`hidden` 时硬停帧至 `0 FPS` |
| **Plane 1 与 Tier-1 — 统一 WebGL2 柔光玻璃** | `#apogee-gpu-glass-canvas`（`z-index: -1`，`@apogee/soft-glass` `GpuGlassCompositor`） | 单上下文 WebGL2 合成器单遍渲染**所有仅背靠 Plane 0 的表面**并融合 3D 点光源：Region A 左上角 `l-panel`（有符号 `armWidthPx` 收起 + `openEdges`）、新建对话上下文胶囊、**对话流内联卡片**（`user-bubble`、`changed-files-card`、`artifact-card`、`step-plan`、`code-block`，经 `O(1)` 滚动组 + 合成器锁步无 `backdrop-filter` 子 `<canvas>` GPU-to-GPU 拷贝 + 全部 3 档 `MotionTier` 直接共享 `ResizeObserver` 批同步实现 **`0.000px` 零果冻滚动画幅与 `0` 帧缩放同步**）、精选 **自动化与插件页控件/主推卡片**（`page-card`、`page-control`，经 `page-vp-*` 滚动组与吸顶顶栏裁切锁步渲染）、Swarm 概览卡片与 Swarm 蜂巢（5–19 枚 `hexagon` 细胞） | 每 Plane-0 帧**仅计算一次**共享 5 级 Dual-Kawase 模糊金字塔（动态 `< 0.15 ms`；静态壁纸 `0.00 ms`），连续解析 Snell 倒角折射 + 3 通道 RGB 色散搭配**倒角 `L1 ↔ L2` 变锥角粗糙度采样**、**Beer-Lambert 物理光程吸收**（`exp(-sigma * depth)`）与 4× RGSS 抗锯齿，以 `~0.025ms` 与 `±240px` 预渲染将可见卡片拷贝入内流 `<canvas>`，令边框/文字/原生 CSS `mask-image` 渐隐焊死于同一条 Chromium 合成器滚动层（滚动零回流），支持内置浏览器挖空、`0 FPS` 静止休眠与无 WebGL2/丢上下文时自动 Tier-2 SVG 回退 |
| **Plane 2 与 Tier-2 — 紧边界连续 `'displacement'` SVG DOM 浮层柔光玻璃** | 遮盖真实 DOM 的原生组件 + Shadow DOM 控制台 `.ap-rail` + Swarm 浮层 | 统一叶级背板（`z-index: -2`）原样保留原生几何，**仅覆盖真正遮盖活跃 DOM 的浮层**：Prompt 输入框（覆盖滚动对话）、排队消息与输入区托盘卡片（`composer-tray-card`）、输入区接管/已终止子智能体/已归档横幅、可见 `↑`/`↓` 与 Swarm `#jump-latest`、Overview 面板、Model Picker（+ 子菜单）、弹出层、浮动模态对话框（含居中圆角设置窗 `.settings-modal-container:not([class*="rounded-none"])` 整窗单层外壳，排除贴边全屏 `rounded-none` 壳体）、Swarm `.hv-card`/弹窗与 Console `.ap-rail`（9-Slice 二部图参数化，`74` 图元 / 仅 `~13K` 源 `feImage` 像素） | 跨 Tier-1 与 Tier-2 **严格禁止嵌套**（结构约束 + 统一外层优先运行时守卫）；紧边界 `[0, 0, ceilW, ceilH]` 连续 `'displacement'` 滤镜（微小单图静态 `36` 图元 / `rect-1d` `52` 图元 / 二部图 9-Slice `rect-2d` 参数化 `74` 图元、固定 `4` 遍模糊、`0` 八分象限 `feOffset`，主窗常驻仅 `1` 块）；宿主 `isolation: auto; overflow: visible`；隐藏态悬浮按钮自动挂起 `backdrop-filter: none`（`setFilterSuspended(true)`）实现 `0` GPU 开销；Swarm OOPIF 根部 `scrollbar-width: none` 保持 Chromium Viz 内联以根治 `#jump-latest` 模糊 |
| **Plane 3 — 下沉原生层叠指针点光源** | `GlassPointLightEngine`（Region A 根级 `root-underlay` `z-index: -1` + 全局单离屏 WebGL2 → 逐表面 `local-underlay` `z-index: -1`） | 4× RGSS 抗锯齿倒角高光、6px 纯色外扩微光与柔和内部体积散射严格渲染在**玻璃之上、文字与上层控件之下**（默认 `prism-sectoral`；零顶层 `2147483009/10` 覆层） | **Plane 1 Region A 与 Plane 2 / Console 全平面统一采用单遍 `uRenderRole=3` 预乘硬件叠加（`mix-blend-mode: normal`）** —— 纯黑与亮色背景下各面板亮度响应 100% 一致（无 `color-dodge` 明暗反转）、零 Backdrop Root 阻断、全局仅 2 个 WebGL2 上下文、100% Chromium 原生 DOM 层叠遮挡，具备形状与尺寸无关的统一局部 `(dn, dt)` 3D 准直与各向异性越边峰桥接、内部 TIR 导光、`uOpenEdges` 与 `0 FPS` 静止休眠 |

### 2.2 逐组件适配与原生几何校准

- **Region A 壳体透底、窗口外缘开放裁切与 Region B 贴边画布**：透底化 Region A 内不透明宿主色块（`bg-sidebar`、`shell-canvas` 顶角簇、行悬停渐变遮罩），使 Plane 0 自然穿透 `#apogee-region-a-glass`。Region A 通过 `openEdges` 标记贴合窗口外框的边界（L 形面板为 `{ top, right, bottom, left }`，收起侧边栏顶部栏为 `{ top, right, left }`，纯侧边栏为 `{ top, bottom, left }`），使所有贴窗外缘**不呈现**玻璃边缘焦散、倒角折射或点光源高光 —— 仅 Region A ↔ Region B 内部交界（侧边栏右缘、`12px` 270° 内倒角、标题栏底缘）呈现全分辨率 `1:1` 玻璃边缘光学。Region B 经 `--card-gap: 0px` 紧贴右/底边缘并移除原生 `0.5px` `--card-edge` 发丝边框。
- **统一 Plane 2 叶级背板（`z-index: -2`）与局部点光源底层（`z-index: -1`）**：全部 Plane 2 宿主（扁平化 Prompt 输入框、输入区接管/已终止子智能体/已归档横幅、独立设备/项目胶囊、用户消息/已继续处理/回退气泡、对话内已更改文件卡片、产物/实施计划卡片、Overview 面板、Model Picker + DOM 子菜单、权限选择器、Context Viewer、浮动模态对话框、Shadow DOM 控制台 `.ap-rail`）均在非 Backdrop Root 的局部层叠上下文容器（`isolation: auto; overflow: visible`）内，将 SVG 柔光玻璃 `backdrop-filter` 挂载于叶级背板（`z-index: -2`），并将局部点光源画布紧跟其后挂载于 `z-index: -1`（`mix-blend-mode: normal` 预乘纯光叠加）。文字、光标、图标及更高层级的原生控件（`↓` 滚动到底部按钮、Tooltip、弹窗、模态框）天然绘制在光晕上方，彻底消除文字发粗/发虚并实现像素级原生遮挡。
- **扁平化单层 Prompt 输入框、排队消息 / 输入区托盘卡片与输入区接管/已终止横幅**：将原生双层输入框扁平化为匹配外层轮廓的单一 `.surface-composer-card` 柔光玻璃叶背板宿主；隐藏原生 `holiday-frost-overlay` 及其季节性点缀关闭按钮 `holiday-frost-dismiss-button`；`holiday-snow-overlay`（`z-index: 2`）贴合扁平化上缘且自然高于输入框（`z-index: 1`）；在新建对话（无上下文）视图下，设备/项目选择栏以**独立紧凑左对齐柔光玻璃胶囊**悬浮于积雪层与输入框上方，**绝不做 DOM 重挂（零 DOM Reparenting）**以确保 React 协调安全。**排队消息与输入区托盘卡片**（`composer-tray-card` 角色，覆盖 `[data-testid="queued-messages-card"]`、`[data-testid="input-box-notification-card"]`、`[data-testid="dictation-native-audio-prompt"]` 以及位于 `.surface-composer` 上方的 `AgentInputCard`/`AgentInputBanner` 兄弟卡片）采用严格非嵌套 Tier-2 `leaf-plate` 柔光玻璃，显式设置 `disableSmoothHeight: true`（完整保留宿主原生 `grid-template-rows` 折展动效）、以 `animation: none !important` 抑制 Backdrop Root，并通过 `.text-foreground` `scrollBodyElement` 保留内层滚动。输入区接管卡片与状态横幅（`.agy-takeover-frame > .agy-takeover-card`，涵盖已终止子智能体提示条、`ask_question`/权限接管卡片及 `[data-testid="archived-chat-banner"]`）将 `leaf-plate` 挂载于外框并通过 `data-apogee-glass-inner-clear="1"` 清除内层卡片不透明底色与阴影，在固定柔光玻璃背板上方保留内层原生 `overflow-y: auto` 滚动并接入 `SmoothHeight`。
- **用户消息/已继续处理气泡与有界对话卡片（Tier-1 合成器零果冻内流 GPU 拷贝 + 直接缩放同步 + 原生 CSS 渐隐）**：用户消息气泡 —— 涵盖普通消息、点击 Proceed 后的「已继续处理」/「已自动继续处理」及回退 `.agy-user-bubble` 气泡（并跳过受原生 CSS `:empty` 隐藏的纯媒体空占位节点）—— 以及对话流内的**已更改文件卡片**（`[data-testid="changed-files-card"]`，采样头部 `12px` 原生圆角、去除外层双边框并在展开列表时保留 `1px` 内部分割线，接入 `SmoothHeight` 平滑折展）、**产物/实施计划卡片**（`[data-testid="artifact-card"]`、`[data-testid="bubble-artifact-card"]`，点击继续收起按钮区时平滑过渡高度）、**步骤清单卡片**（`[data-testid="step-plan"]`，采样 `12px` `rounded-xl` 圆角并在步骤更新时通过 `SmoothHeight` 平滑过渡高度）与**对话内联代码块及 Mermaid 图表**（`.md-code-surface`、`.mermaid-wrapper`，严格限定于 `autoscroll-viewport` 内并排除侧栏查看器与嵌套玻璃宿主 —— 清除内部不透明 `pre`/`pre code` 背景但保留行内 `<code>` 与语法前景色、柔化 `[data-apogee-code-header="1"]` 发丝分割线、嵌套块渲染为平铺半透明 `[data-apogee-code-nested="1"]`，并将 `[预览 | 源码]` 等 `[data-apogee-toggle-group="1"]` 分段胶囊重塑为无嵌套 `backdrop-filter` 的深浅色平铺半透明轨道）均严格位于 `autoscroll-viewport` 内纯 Plane 0 之上，统一路由至 **Tier-1 WebGL2 `GpuGlassCompositor`**（`data-apogee-gpu-glass-host="1"`、`data-apogee-gpu-glass-blitted="1"`，在卡片内挂载无 `backdrop-filter` 的子 `<canvas data-apogee-gpu-glass-plate="1">`，通过 `O(1)` `scrollGroupId` 世界坐标追踪与 `±240px` 预渲染 GPU-to-GPU 拷贝绘制）。每个 `ManagedGpuCard`（及代码审查吸顶文件标题）均直接订阅共享 `ResizeObserver` 批处理枢纽（`observePostSmoothHeightResize` + `registerPostResizeBatchHook`），在全部 3 档 `MotionTier`（`precision`、`reduced`、`off`）下实现展开/折叠/缩放 `0` 帧即时同步与下方兄弟坐标对齐（Tier-2 回退路径在高度变化时同步触发 `pointLight.notifyPositionChanged()`）。由于内流 `<canvas>` 与文字同处一条 Chromium 合成器滚动层并共享 **100% 硬件合成器原生 CSS `mask-image`**（中段滚动全程 `0` 次 `getBoundingClientRect()` 与 `0` 次样式写入），高速甩滚轮、触底切换与 `SmoothHeight` 布局变动全程保持 **`0.000px` 零果冻锁步**。当 WebGL2 不可用或上下文丢失时无缝回退至 Tier-2 紧边界 `'displacement'` SVG 叶背板（`isolation: auto` 滚动祖先解锁、`IntersectionObserver` 视口剔除 `rootMargin: '260px 0px'`、`4px` 量化缓存与子元素渐隐转发）；助手正文回复始终保持平铺在 Region B 上，保证阅读零干扰。
- **阶段门控查看器铬条透底与 PDF SDK 令牌**：仅当 Plane-0 背景舞台激活时（`Stage = none` 与官方 `/theme` 完全保持原生），不透明半透明修饰查看器条带 —— `[data-testid="media-viewport-toolbar"]`（`bg-background/95`）与 `[data-testid="agent-browser-cross-window-banner"]`（`bg-muted/80`）—— 在首帧绘制前预标注 `data-apogee-toolbar-clear="1"`（透底 + `var(--apogee-hairline)` 分隔线 + 深浅色 `aria-pressed` 对比度）；`[data-testid="media-zoom-controls"]`（`data-apogee-floating-well="1"`）与 `[data-testid="file-viewer-reconnecting-banner"]`（`data-apogee-sticky-banner="1"`，自 `review-sticky` 排除）采用协调的半透明填充；PDF 查看器 SDK 的 `--sdk-background-viewport` / `--sdk-scrollbar-bg` 透底，`--sdk-toolbar-bg` / `--sdk-sidebar-bg` 转为半透明（保持 `.pdf-canvas` 页面与弹出层清晰可读）。预期遮挡层（`side-panel-link-drop-indicator`、模态遮罩、水平 `code-gutter`）保持原样。
- **浮动模态对话框、整窗单层设置窗与快捷面板（`.agy-dialog`、居中圆角 `.settings-modal-container`、FastPick `[data-testid="fastpick"]` / `.agy-fastpick`、`.quick-input-widget`）**：Antigravity 浮动模态对话框（`[role="dialog"].agy-dialog` / `[role="alertdialog"].agy-dialog` / `[data-modal-shell].agy-dialog`）、统一 FastPick 面板（打开文件、搜索对话、命令面板）、Quick Input 面板以及**居中圆角设置模态窗**（`.agy-dialog.settings-modal-container:not([class*="rounded-none"])`，严格排除贴边全屏 `rounded-none` 壳体）统一采用 Tier-2 `leaf-plate` 柔光玻璃，在首帧前微任务同步挂载，自动将包裹玻璃对话框的外层 `[role="dialog"]` 从非玻璃遮挡矩形中排除并同步感知外层 `[data-closed]`/`[data-ending-style]`，通过 `data-apogee-modal-wrapper="1"` 与 `data-apogee-dialog-shell="1"` 中和居中包装器及外层壳体的原生透明度动画以杜绝 Backdrop Root，采用零 `@keyframes` 的纯 `transform` 弹簧入场 + 直接子节点透明度淡入（`data-apogee-dialog-phase="starting" -> "entering"`，`--ap-dur-smooth` `320ms`）以及**非对称无 Backdrop Root `@apogee/motion` `exit-panel` 退场**（`data-apogee-dialog-phase="exiting"`，`--ap-dur-exit-panel` `165ms` / `--ap-ease-exit` `scale(0.975)` + 子节点淡出 + `pointer-events: none`，同时覆盖原生 Base UI `[data-ending-style]` 可中断重开退场与 React 同步卸载时的保留滚动位置/表单值且净化 ID 的自有退场残影 `[data-apogee-dialog-exit-ghost="1"]`；`reduced` 档位采用 `120ms` 零缩放淡出；`off` 档位、`[data-instant]` 及不带 `[data-ending-style]` 的裸 `[data-closed]` 均 `0ms` 即刻取消；常规对话框与 FastPick 支持 `SmoothHeight`，定高设置窗采用 `disableSmoothHeight: true`）。整窗单层设置模态窗内部**严禁任何嵌套柔光玻璃**：内层双栏主体（`data-apogee-settings-body="1"`）通过同心 `clip-path: inset(0 round var(--apogee-settings-radius))`（取外框采样圆角扣减边框内缩，令外层 `overflow: visible` 保持 6px 外扩点光源微光不被裁切且左侧栏无方角探出）叠加克制的平铺可读性薄纱；左侧导航栏（`data-apogee-settings-sidebar="1"`）采用平铺半透明色差分层与 `1px` `var(--apogee-hairline)` 竖向分隔线；侧栏搜索区（`data-apogee-settings-sidebar-sticky="1"`）采用 `position: static` 随列表自然滚动杜绝搜索结果文字穿帮；设置页内的分段开关（`[data-slot="toggle-group"]`）统一接入平铺半透明轨道，同时保持「外观」页主题色卡原样与 Portal 弹出的 `[data-select-popup]` / 确认弹窗非嵌套共存。
- **Overview 面板（`single` vs `cards` 互斥）**：仅允许外层 Overview 面板或内部卡片之一启用柔光玻璃，绝不同时双层嵌套。
- **菜单、Base UI 弹出层、下拉菜单、悬停卡片、输入框补全浮层与评论输入/评论线程弹出层（`[data-testid="comment-box"]`、`[data-testid="comment-card"]`）**：涵盖 Model Picker + DOM 子菜单、权限选择器、Context Viewer、Base UI 下拉菜单（`[data-select-popup]`，如 FastPick 模式切换下拉）、悬停卡片（`[data-hover-card-popup]`，将 `[data-testid="running-items-card"]` 的有界纵向滚动下沉至 `data-apogee-glass-scroll-body="1"`）、Prompt 输入框 `/` 斜杠命令与 `@` 上下文补全浮层（`[role="listbox"][data-mention-menu]` 作为 `.surface-composer-card` 的非嵌套兄弟挂载 `leaf-plate` 并支持 `SmoothHeight` 与无 Backdrop Root 向上微滑入场；自带 `overflow-y-auto` 的 `[role="listbox"][data-chat-mention-menu]` 采用保滚动 `direct` 模式；严格排除悬停卡片内不含 `role="listbox"` 的 `[data-mention-menu]`），以及**评论输入与评论卡片弹出层家族**（覆盖图片框选评论、图片评论标记悬停/编辑浮层、Markdown/产物/Webview 划词评论与气泡浮层、PDF 批注浮层以及代码审查/文件/日志内联评论行内的 `[data-testid="comment-box"]` 与 `[data-testid="comment-card"]` —— 严格采用 Tier-2 `leaf-plate` 柔光玻璃并设置 `disableSmoothHeight: true` 以在多行输入生长、Floating UI 翻转与虚拟化 Diff 测高时保持零延迟 1:1 参数化跟帧；通过 `data-apogee-comment-editor="1"` 将浮动评论框内不透明的 `bg-secondary` Lexical 输入区柔化为半透明玻璃凹槽而不影响聚焦/光标/选区/滚动；通过 `data-apogee-comment-container="1"` 对外层 `[data-testid="commentable-content"]` 执行 `isolation: auto; z-index: 0` 解锁 Backdrop Root 并保持 `z-index: -1` 选区高亮层叠上下文；透底内联 `[data-testid="comment-box-row"]`，对 Portal 与面板内 Floating UI 评论浮层挂载作用域化 `style` 显隐监听，并仅为浮动评论浮层启用保留 Floating UI `transform` 定位的无 Backdrop Root 入场淡入），同步中和 `.animate-slideIn` 冲突动画并保留 6px 外扩点光源微光。
- **弹出层零闪烁淡入淡出**：弹出动画宿主（`Overview`、菜单、`Popover` 及紧邻 Portal 动画包装器）锁定 `opacity: 1; transition-property: transform; will-change: auto`，确保宿主透明度瞬切为 `1.0` 且杜绝原生 `150ms–400ms` 过渡期间建立 Backdrop Root；原生 `transform` 动效原样保留，纯 CSS `opacity` 过渡平滑转发至非嵌套直接子节点（背板 + 局部点光源 + 内容），配合首帧前微任务同步挂载与 `[data-ending-style]` 退场保活，全程无闪现/闪黑。
- **Shadow DOM Apogee 控制台（`.ap-rail`）**：在 `#apogee-console-host` 的 `ShadowRoot` 内由 `.ap-rail` 承载 `.ap-rail-glass-plate`（`z-index: -2`，紧边界 9-Slice 参数化连续 `'displacement'` + 二部图二染色掩膜合并滤镜 —— `74` 图元且全部 `feImage` 源像素仅 `~13K`，较整幅抽屉位图 `1.59M` 锐减 `119×`，消除 Chromium Viz 每帧重传大位图瓶颈实现 180Hz 稳锁与窗口拉高零 PNG 编码）、`local-underlay` 点光源画布（`z-index: -1`）与 `.ap-rail-inner`（`z-index: 0; overflow: hidden`），按 **`TreeScope` 挂载独立 SVG `<defs>`**（`el.getRootNode()`），在 Shadow DOM 内稳定解析 `backdrop-filter: url(#...)`、按作用域引用计数释放，并保留完整 6px 圆角外扩微光。
- **悬浮圆形与胶囊操作按钮（`.agy-scroll-bottom` `↑`/`↓` 与 Swarm `#jump-latest`）**：采用 Tier-2 精简 SVG `leaf-plate` 柔光玻璃（`allowParametric: false` 紧凑单图掩膜、几何限幅宽散射、无 Backdrop Root 子节点透明转发，以及隐藏淡出 `130ms` 后 `setFilterSuspended(true)` 彻底释放滤镜实现 `0` GPU 开销）。在 Swarm 跨源 OOPIF 根部通过 `scrollbar-width: none` 消除 Chromium `cc::PaintedScrollbarLayer`，保持 Viz 内联从而令 `#jump-latest` 同时清晰模糊 Plane 0 与 `#feed` 文本。
- **Swarm 有界卡片与蜂巢六边形柔光玻璃**：仅背靠 Plane 0 的 Swarm 概览卡片（`.o2-goal`、`.o2-prog`、`.o2-run`、`.o2-stall`、`.o2-th`、`.o2-lead`、`.o2-card`、`.o2-reel`）与蜂巢六边形细胞（`.hv-stage`，满足 `mode !== 'tiny' && 1 <= cells <= 19 && R >= 36px`，采用与主界面一致的饱满圆角 `cornerRadius = clamp(10, 20, R * 0.19)`）经认证 `postMessage` 几何桥接托管至主窗 **Tier-1 统一 WebGL2 `GpuGlassCompositor`** —— 在着色器内通过**光学棱边浸润（`edgeAccent`）**将任务进度弧、静默温润的 `100%` 完工翡翠晶边、状态底晕与选中外扩微光直接融进圆角六边形玻璃倒角（零双描边 SVG 细线冲突；概览卡片保留本地 `SmoothHeight` 锁步同步，`.hv-svg` 与 `.hv-bees` 严密排布于玻璃之上，Swarm 内零 SVG 滤镜且零本地 WebGL2 上下文，无 WebGL2 时自动回退至几何同心柔化 SVG 方案）；遮盖 DOM 的 Swarm 浮层（`.hv-card`、`.gif-modal-card`、`.toast`）留在 Tier-2 精简 SVG，无界列表（`.feed .msg`、`.o2-mrow`）保持平铺。
- **自动化（`/sidecars`）与插件（`/customizations*`）页面透底与精选柔光玻璃**：仅在 Plane-0 背景舞台激活时（`Stage = none` 保持 100% 原生），在首帧绘制前对自动化页（列表、本地/云端创建编辑 `new-sidecar-modal`）、插件市场、已安装插件及插件详情页（`plugin-detail`）的外层 `.bg-background` 根容器与非吸顶后代预打标透底（严格排除对话框、全屏 `.settings-modal-container` 及活跃内置浏览器挖空）。插件页吸顶 `.bg-background` 头部（`data-apogee-page-sticky="1"`）在顶部静止时保持通透，仅当滚动离开顶部（`data-apogee-page-sticky-stuck="1"`，`scrollTop > 0.5`）时于隔离层 `z-index: -1` 显露 `rawStagePassthrough` `<canvas>` 与 `1px` `var(--apogee-hairline)` 分隔细线（无 WebGL2 时平滑回退半透明底色），在无缝遮挡下方滚动卡片的同时避免在顶栏 4 枚控件背后产生嵌套玻璃。仅严格有界、非嵌套的精选控件与主推卡片接入 Tier-1 合成器锁步 GPU 柔光玻璃（无 WebGL2 自动回退 Tier-2 SVG `leaf-plate`）：**自动化页**顶栏胶囊按钮（`sidecar-create-with-prompt`、`sidecar-new-button` 归属 `page-control`）、远程配置主推卡（`remote-automation-chat-card` 归属 `page-card`）、创建/编辑页触发器卡片（`page-card`，启用 `SmoothHeight`）及指令文本框包裹层（`textarea[data-testid="new-sidecar-prompt"]` 归属 `page-card`，配套 `innerClearElement`、`disableSmoothHeight: true` 保障 1:1 `resize-y` 拖拽与贴合原生圆角的聚焦外框）；**插件页**吸顶顶栏控件（`plugins-tabs`、`customizations-environment-switcher`、搜索 `.agy-field`、`marketplace-filter-button` 归属 `page-control`，视口固定绘于吸顶直通画布之上）、精选聚焦主推卡（`.agy-spotlight-card` 归属 `page-card`，配套 `clip-path` 圆角舞台、半透明辉光底色与悬浮磁贴）及插件详情推荐提示词卡片（`plugin-suggested-prompt-list` 归属 `page-card`）。无界 `[data-testid="customization-card"]` 列表项、实色主强调按钮（`remote-automation-chat-setup`、`new-sidecar-submit`）及表单内 `.agy-select-trigger` 下拉触发器均有意保持平铺。
- **柔光玻璃上的高亮强调项（侧边栏活跃行与 `+ New Conversation`）**：位于 Region A 柔光玻璃内部的交互强调项（含活跃对话行、`+ New Conversation` 以及活跃的 `automations-button` / `plugins-button` 侧栏导航入口）严禁嵌套柔光玻璃，严格保持**平铺半透明强调填充 + 原生内嵌发丝边框**。

### 2.3 锁定默认光学参数、极简控制与严格反嵌套

- **锁定光学参数（零冗杂滑块）**：全部 **37 项 `SOFT_GLASS_BASE_OPTICS` 参数**（折射、边缘透镜、倒角光泽、色散、蓝噪点抖动等）及形状无关的 **`prism-sectoral`** 点光源物理参数（`bevelSpecular: 1.25`、`bevelRoughness: 0.22`、`frostedScatter: 0.56`、`rimWidth: 2.1`、全形态统一且形状/尺寸无关的局部 `(dn, dt)` 3D `collimation: 0.8` 覆盖 `l-panel` / `hollow-rect` / `openEdges` / `rect`、`orthogonalDim: 0.12`、`volumetricDodge: 0.8`、`damping: 18`）全部**锁定为默认值，不暴露任何调试滑块**；内部仅按宿主组件实际几何（宽高、圆角、超椭圆、形态）自适应调整。
- **极简用户控制（`schemaVersion: 4` `ApogeeConfig.softGlass` 与控制台）**：
  1. **`masterIntensity`**：指针点光源主强度（`0.0..=3.0`，默认 `1.65`）。
  2. **`pureWhiteLight`（`boolean`，默认 `false`）**：可选纯白光源开关，开启后将指针点光源切换为中性柔和白光（`#fffdf7`），同时保持按钮强调色、UI 渐变与 `Aurora Ripple` 舞台继续跟随统一配色方案。
- **允许浮层重叠，严禁玻璃嵌套**：独立悬浮的柔光玻璃弹出层/面板允许覆盖在底层柔光玻璃之上（如 Model Picker 浮于 Prompt Composer 之上、`Thinking effort` 紧邻 Model Picker、Console 浮于 Region A/Overview 之上），更高层级的非玻璃控件（`↓` 滚动到底部按钮、Tooltip、模态框）亦自动经由 Chromium 原生 DOM 层叠顺序自然遮挡底层光晕；**严禁柔光玻璃内部再嵌套柔光玻璃**，由结构约束与运行时祖先守卫双重阻断。

### 2.4 零妥协动态缩放保真与可复用 `SmoothHeight` 高度动效规范 `[Implemented]`

- **运动全程 100% 全量柔光玻璃保真（紧边界 9-Slice 参数化位移 SVG `<filter>` 与 Tier-1 GPU）**：在持续布局拖拽（侧边栏滑移、右侧辅助栏分割线拖拽、窗口缩放）及 `SmoothHeight` 高度过渡期间，活跃柔光玻璃**永不**降级至简化代理滤镜或兄弟代理叠层；Tier-1 GPU 表面（Region A、对话内联卡片、Swarm 卡片/蜂巢）每帧以 `O(1)` 解析投影，Tier-2 DOM 浮层表面则在浏览器绘制前的 `ResizeObserver` 阶段借助尺寸无关 9-Slice 参数化瓦片包（`rect-2d`、`rect-1d-x`、`rect-1d-y`、`l-panel-open`、`rect-single-edge`）直接**原地变更紧边界连续 `'displacement'` 全量柔光玻璃 SVG `<filter>`**（固定 `4` 遍模糊且 `0` 八分象限 `feOffset`；`rect-1d` `52` 图元 / 二部图 `rect-2d` `74` 图元，完整保留 3 通道 RGB 色散 Snell 倒角折射、360° 连续 `blur 32` 焦散边缘透镜、`blur 140` 漫散射、分数 DPR 零接缝 `1:1` 边缘与高光掩膜及蓝噪点抖动），实现起帧、运动中段与落定全链路 **0% 视觉跳变**、**缩放期 `0` 次 PNG 编码** 与留有 `3×+` 余量的稳定 180Hz 帧率。
- **可复用 `SmoothHeight` 高度过渡动效（`@apogee/soft-glass` `attachSmoothHeight` / `SmoothHeightController`）**：
  - **触发条件与缓动曲线**：仅对宽度不变的离散高度变化（`>= 4px`，`|ΔW| <= 1.5px`）沿 Antigravity 原生 `--ease-expo-out` 曲线（`cubic-bezier(0.16, 1, 0.3, 1)`）执行 Web Animations 过渡，静止时完整保持原生 `height: auto`；任何同步宽度变化（分栏/窗口拖拽）立刻中断过渡回归 `0ms` 1:1 跟随；`theme.motion === 'off'` 时即刻关闭。
  - **当前接入容器**：
    - **Prompt 输入框**（`190ms`，`clipMode: 'composer-flex'`）：底部操作栏稳固锚定，打字换行与粘贴图片时顶边连同落雪层与柔光玻璃平滑向上生长/向下收起。
    - **菜单与弹出层**（`190ms`，`clipMode: 'overflow-clip'`）：为可折叠菜单分组（如侧栏筛选菜单 `Advanced` 展开/收起）提供无 Backdrop Root 临时 `overflow: clip` 丝滑过渡。
    - **Overview 面板**（`210ms`，`clipMode: 'overflow-clip'`）：在 `single` 与 `cards` 两种布局下为可折叠区块（`Background Tasks`、`Subagents`、`Artifacts`）提供平滑高度过渡，同时严格避让弹窗进退场淡入淡出周期。
    - **Swarm 可折叠卡片**（`morph` `210ms` 感知时长，`clipMode: 'overflow-clip'`，结合 `initialHeightPx` / `initialWidthPx` 预播种）：即便宿主整块替换子树，Swarm 概览任务进度/线程抽屉（`.o2-prog`、`.o2-th`、`.o2-run`）与图谱详情卡（`.hv-card`）依然平滑零过冲折展。
  - **统一复用规范与原生动效共存**：非接入表面（Region A、滚动用户消息气泡，以及采用 `disableSmoothHeight: true` 避让原生 `grid-template-rows` 过渡的 `composer-tray-card` 宿主与多行/虚拟化评论框及评论卡片 `[data-testid="comment-box"]`/`[data-testid="comment-card"]`）保持直接 1:1 参数化跟帧，不与宿主原生过渡、Floating UI 定位翻转或虚拟化行高测量冲突。针对最大化辅助分栏，`syncAuxSplitOverlayPanes()` 在 WAAPI 完成后于 `activeSplitClipAnims` 中保留已落地的 `completed: true` 裁切记录直至宿主移除 `data-split-transition`（辅以 `fromPx >= fullSizePx - 1` 守卫），防止 WAAPI 结束与宿主清除 `data-split-transition="restoring"` 之间因误算 `fromPx = 0` 导致的恢复收尾闪烁。今后任何无原生网格行动画的可展开/折叠或多行动态高度柔光玻璃容器，均**必须**复用 `@apogee/soft-glass` 导出的 `attachSmoothHeight`（由 `@apogee/soft-glass` 自动通过绘制前同步参数化原地 `<filter>` 变更跟帧，并在 `!animating` 落地时调用 `SurfaceHandle.updateGeometry()` 校准），不再另写临时 CSS 过渡或自定义缩放监听。

---

## 3. 全窗 Stage 背景源 `[静态/视频/极光波纹已实现；WE 规划于 M2]`

所有 Stage 背景源均隔离运行在 **Plane 0（`#apogee-bg-stage`）**，并支持按需开启 `PerfGovernor` 在 `streaming`/`scrolling`（`pauseOnStreaming`，默认关闭）或 `blurred`/`hidden`（`pauseOnBlur`，默认关闭）时的 `0 FPS` 硬停帧：

1. **无背景（`none`）**：纯净原生工作区（零舞台开销；让渡宿主强调色并 100% 保留 Antigravity 官方 `/theme` 壁纸、首页毛玻璃标题与顶部光晕）。
2. **跟随配色方案 — `Aurora Ripple`（`aurora-ripple`，fBm 涌动极光 + 共形半色调点阵 + 字符矩阵波纹）**：100% 净室单上下文 WebGL2 多遍程序化舞台（含 Canvas 2D 回退），直接受统一**配色方案**驱动（含「跟随宿主主题」实时合成光谱；移除独立子色板，恒以 `100%` 渲染、不叠加可读性护盾）：
   - *融合 fBm 涌动极光（底部主极光 + 可开关 Region A 顶/左短极光）*：采用 Quintic C2 旋转 3/4-octave fBm 构建涌动浪峰帘幕场（$D \in [0, 1]$ 几何包络 + 有符号浪峰信号 `crestSignal` + 垂向丝帘褶皱 `curtainRibbon` + 归一化极光高度 $h = y_{\text{warped}} / \text{localReach}$ 下的**统一 Chapman 大气辐射剖面** `radiance` $\propto \exp(1.38(1 - z - e^{-z}))$ —— 用单一 $C^\infty$ 连续物理方程直接生成带柔和起伏高亮核心带的极光本体（峰值亮度 `+20%`、零上下硬边界、无外贴独立条带），物理核心海拔 `hPeak * localReach` 与带宽 `hSpread * localReach`（约 `3.0×–3.3×` 跨度）天然随局部极光高度 `localReach` 同步缩放；基准高度校准为 `0.261` / 浪峰调制 `0.32` / 保底 `0.092`，使低谷高度提高 `+20%` 同时最高浪峰仍保持约 `33%` 后干净归零保护 Region B 阅读区），经由相位锁定的纯彩三段色阶（薄雾上缘 → 流动亮幕 → 高饱和纯彩 Chapman 核心带，消除跨色段相位漂移与 `coreLin` 掺白，配合最大通道锁色相软压防过曝发白）接入统一主题的自左向右横向光谱流动（`uSpectrum[6]` + `uSpectrumFlow`，`Mono` 保持纯粹消色差），同步保留可选开启（`edgeAurora`，默认关闭）的左侧栏与 30% 紧凑顶栏 fBm 短极光带供 Region A 柔光玻璃折射，并配备点击光学折射波纹与 3 通道 TPDF 抗断层抖动。
   - *共形透视半色调点阵（`HALFTONE_DOT_FS`）*：零 VBO 单次采样全屏片元通道，上沿由极光密度阈值 `BAND_LOW = 0.07` 封顶、下沿由无平底截断的波浪下界 `lowerEdgeY ∈ [-3.8%, 8.8%]` 叠加 2D 旋转 `fbm3` 与极光帘褶雾化打散及 `10.8%` 宽幅凹曲线透明度/半径/色彩自然消融塑造，叠合浪峰聚拢权重 × `sqrt(auroraAlpha)` 零孤点约束仅在底部极光浪峰过渡带显形（Region A 侧/顶栏玻璃保持零颗粒通透）；固定采用自然透视拉丝共形扇形网格（`10.8 CSS px` 网格间距，纤细微点径比例 `0.038–0.183`）叠加反向微浪、单格周期向上蒸腾漂移、Nyquist 防摩尔纹衰减及深色提亮荧光 / 浅色高对比建筑墨色反相着色。
   - *字符矩阵与 2D 阻尼波动方程*：高分 HiDPI 等宽字母数字矩阵（`0-9a-zA-Z`，`7×15 px` 网格），叠加漂移分形云层掩膜并与底部 fBm 极光密度场及可开关边缘极光共享解析受光耦合；在控制台抽屉外点击窗口任意位置即可触发物理 2D 阻尼水波（$\partial^2 h/\partial t^2 = c^2 \nabla^2 h - \gamma \partial h/\partial t$），衰减落地后自动归零 `0 CPU`。
   - *克制参数面板（`WallpaperConfig.auroraRipple`）*：`frameRate`（默认 `Native` 原生最高刷新率 / `60 FPS` / `30 FPS`，聚焦静止不降频，无变化帧零 CPU 跳过 `cellData` 上传）、`auroraIntensity`（`0–150%`，默认 `30%`）、`dotWaveIntensity`（`0–150%`，默认 `35%`，控制固定透视拉丝共形半色调点阵强度）、`matrixOpacity`（`0–100%`，默认 `40%`）、`motionSpeed`（`0–200%`，默认 `100%` 且基准速率按内部 `1.3×` 校准）、`edgeAurora`（侧栏与 30% 紧凑顶栏 Region A 短极光带开关，默认关闭）、`clickRipple`（默认开启）、`interactiveHover`（默认开启），以及可选 `pauseOnStreaming` / `pauseOnBlur`（默认关闭）与控制台顶栏「恢复默认」一键还原参数按钮（不清空当前背景源及已记住媒体路径）。
3. **静态壁纸（`static-image`）**：通过恒定内存流式 `/media/file` 展示本地图片，解锁 `跟随背景` OKLCH 自动取色、5% 步进连续 **`可读性护盾（Readability Veil）`**（`0–85%`，经 `effectiveOpacity = 1 - readabilityVeil` 在 `--apogee-zone-b` 底色上零额外 GPU Pass 叠加保护蒙层）、5% 步进相对 **`玻璃护盾减免（Glass Veil Relief）`**（`0–50%`，默认 `0%`，按 `effectiveGlassVeil = max(0, readabilityVeil - glassVeilRelief)` 仅对 Tier-1 柔光玻璃 Dual-Kawase 模糊/折射 Pass 0 减免蒙层、零额外 GPU 开销，同时保持裸露正文画布与吸顶标题 `rawStagePassthrough` 与 `readabilityVeil` 无缝一致），以及 **`像素风锐利渲染（Pixelated Rendering）`**（`image-rendering: pixelated` + `GpuGlassCompositor` `GL_NEAREST`）。
4. **本地视频循环（`video-loop`）**：基于 HTTP `206 Range` 硬件解码播放本地 MP4/WebM/AV1，解锁 `跟随背景` OKLCH 自动取色、`可读性护盾`、`玻璃护盾减免` 与 `像素风锐利渲染`。
5. **Wallpaper Engine（`wallpaper-engine-baked` / `wallpaper-engine-live`）`[UI 与协议就绪；捕获引擎规划于 M2]`**：内置 `烘焙循环 / 实时捕获` 分段子模式、Workshop ID 与可选预烘焙路径、`可读性护盾`、`玻璃护盾减免` 与 `像素风锐利渲染`；扫描 Steam 创意工坊（`431960`）；WE Video 壁纸直接流式播放或无损封装；WE Scene（`.pkg`）经由系统捕获（`windows-rs` WGC / `linux-wallpaperengine`）录帧，再调用用户 `PATH` 中的 `ffmpeg` 或 OS 原生硬件编码器烘焙交叉淡化循环（严禁打包 GPL `ffmpeg`）。macOS 无原生 WE 支持（控制台给出明确提示，使用静态/视频/跟随配色方案 Stage）。

---

## 4. 统一配色方案与自适应 OKLCH 引擎 `[已实现 — Schema v4；WE 实时规划于 M2]`

### 4.1 宿主深浅自动跟随、6 套统一内置主题与「跟随宿主主题」`/theme` 融合（`@apogee/soft-glass/color-themes.ts`）
Apogee 控制台**不提供**冗余的深浅模式切换，始终实时追踪 Antigravity 原生深浅设置（`document.body` 类名、`html` 属性与 `style.colorScheme` 及 `prefers-color-scheme` 回退），为每套主题同步提供经 **WCAG 2.1 AA** 校验的深/浅双套强调色与语义状态色（`--apogee-accent`/`--apogee-on-accent`/`--apogee-link`/`--apogee-code-fg` `>= 4.5:1`，`--apogee-success`/`--apogee-warning`/`--apogee-error` `>= 3.2:1`，直供 Swarm 蜂巢棱边浸润与控制台错误提示）、适配深浅底色的 6 色标 UI 渐变（`--apogee-gradient`、`--apogee-gradient-stop-0..5`）、6 色标高亮指针点光源光谱（`--apogee-light-stop-0..5`）以及同步的 `Aurora Ripple` 舞台配方：

- **宿主强调色主权与官方 `/theme` 协同让位**：Apogee 仅在 `:root[data-apogee-active='1'][data-apogee-override-accent='1']`（存在活跃背景舞台且非 `follow-host` 模式）时通过无损 `!important` 样式表覆写宿主 `--primary` / `--primary-foreground` / `--cta` / `--ring` / `--link` / `--vscode-button-*` 与选区高亮；当 `Stage = none` 或 `mode === 'follow-host'`（`ColorThemeMode::FollowHost`）时，Apogee 100% 让渡宿主原生按钮与链接强调色给 Antigravity 预设或 `/theme` 插件，并基于纯 TS OKLCH 色域映射算法实时从 `html.style` 宿主主色扩展 6 色标点光源与 `Aurora Ripple` 光谱（监听 `html[style]` 即刻热更新）。当 Apogee 舞台处于激活状态时，自动隐藏冲突的 `/theme` 壁纸容器（`[data-plugin-theme-wallpaper="home"|"chat"]`）、首页毛玻璃标题（`.home-greeting-title.home-greeting-frosted`）及顶部径向光晕，切回 `无背景` 或卸载时零残留完整恢复。

| 主题 ID | 视觉气质 | 深色强调色 / 前景色 | 浅色强调色 / 前景色 | `Aurora Ripple` 光谱流动度 |
| :--- | :--- | :--- | :--- | :--- |
| `prism` *（默认）* | 全光谱棱镜折射 | `#5B8CFF` / `#090A0D` | `#2563EB` / `#FFFFFF` | `1.00`（完整 6 色标横向彩虹色散） |
| `aurora` | 极地青绿至暮紫 | `#38D9C0` / `#071316` | `#0F766E` / `#FFFFFF` | `0.88`（青绿 → 天青 → 紫罗兰 → 洋红） |
| `cobalt` | 深邃钴蓝与冰青 | `#5B8CFF` / `#090A0D` | `#2463EB` / `#FFFFFF` | `0.55`（钴蓝 → 蔚蓝 → 冰青） |
| `nebula` | 星云靛紫与柔桃 | `#A78BFA` / `#0D0A16` | `#7C3AED` / `#FFFFFF` | `0.85`（靛紫 → 兰紫 → 柔桃 → 天青） |
| `amber` | 克制暖琥珀与炭铜 | `#E8A855` / `#120D07` | `#B45309` / `#FFFFFF` | `0.55`（暖金 → 琥珀 → 赤铜） |
| `mono` | 无彩中性银灰 | `#CBD5E1` / `#0B0D11` | `#334155` / `#FFFFFF` | `0.35`（中性石板银灰） |

### 4.2 `跟随背景` 模式与进程外 OKLCH 取色引擎 `[静态/视频帧已实现；WE 实时规划于 M2]`
从外部媒体背景中自动提取克制耐看、高对比度的统一强调色、UI 渐变与指针点光源光谱，杜绝刺眼霓虹、色彩循环依赖与渲染主线程卡顿：

- **严格媒体背景准入与无障碍禁用引导**：
  - `跟随背景`（`ColorThemeMode::FollowBackground`）**仅在**当前背景源为外部媒体（`static-image`、`video-loop`、`wallpaper-engine-baked`、`wallpaper-engine-live`）时可用。
  - 当背景源为 `none` 或 `aurora-ripple`（「跟随配色方案」）时，`resolveColorTheme()` 确定性回退至 `colorScheme.preset`（彻底阻断循环依赖，即使存在陈旧自适应数据亦不受影响）；控制台对该选项使用 `aria-disabled="true"`（而非阻断悬停与点击的原生 `disabled`）+ 虚线降饱和视觉态，悬停/聚焦弹出 `role="tooltip"` 提示，点击展开内联引导条并提供一键 `前往选择背景 →` 跳转按钮直达「舞台」页并脉冲高亮背景源选择区。
  - 当媒体背景尚未配置有效文件（`adaptive === null`）时平滑回退到 `colorScheme.preset` 并展示等待提示；当壁纸为纯黑白/低彩灰度（`adaptive.isMonochrome === true`）时输出高对比度中性色板并给出提示。
- **渲染线程零像素读取**：全部采样与量化均在独立进程 `apogee-wallpaper` 中通过净室**纯 Rust Oklab/OKLCH** 算法完成（Björn Ottosson 精确矩阵，零重型外部色彩库依赖）：
  - *静态图 / 视频首帧 / 预烘焙 WE 循环 `[Implemented]`*：进程外解码 `64×36` RGB24 单帧（调用用户 `PATH` `ffmpeg`，缺失时优雅降级不崩溃）→ 纯 Rust OKLab/OKLCH 提取（`< 1 ms`），经 `apogee-daemon` 缓存并通过 `ServerMessage::AdaptivePaletteUpdated` 向所有客户端广播与新连接重放；一旦可取色媒体路径变化或切回非媒体背景，`apogee-daemon` 立即清除缓存、广播 `ServerMessage::AdaptivePaletteCleared` 并将 `apogee-wallpaper` 停机至 `0 B` 内存。
  - *WE 实时场景 `[Planned M2]`*：仅在 `PerfGovernor === 'active'` 时以 `2–3 s` 低频采样，并受感知色差 ΔE 滞回阈值门控。
- **多通道统一输出 — 强调色 + 深/浅 UI 渐变 + 6 色标高亮点光源**：
  - 在 Oklab 空间提取按彩度加权的显著色簇，过滤极暗、过曝与无彩噪点；遇到纯黑白/灰度壁纸（无有效彩色簇）时标记 `isMonochrome: true` 并确定性生成中性高对比度色板与色标。
  - **深/浅双套工作台 Token 与 `uiGradientStops`**：`apogee-wallpaper` 在单次 `AdaptivePalette` 载荷中同时产出已校验的 `dark` 与 `light` 两套 `PaletteTokenSet`（各含 6 个适配深浅底色的 `uiGradientStops`），令宿主深浅切换零延迟（`0 ms`）。
  - **指针点光源 6 色标 `lightStops`**：输出 6 个平滑鲜明、经 sRGB 色域映射且按 OKLCH 色相环排列的 `#rrggbb` 色标（`0°, 60°, 120°, 180°, 240°, 300°`，目标 $L \approx 0.74\text{–}0.84,\; C \approx 0.14\text{–}0.20$），在未开启 `pureWhiteLight` 时直接驱动 `GlassPointLightEngine` 的 `256×16` 线性 RGB 扇区 LUT（`< 1 ms` 重建，零 GPU 卡顿）。
  - **克制走廊 + 强制 sRGB 降彩度色域映射**：每个生成的 OKLCH 颜色必须降彩度映射至 sRGB 色域内（$C \le C_{\max}(L, H)$，保色相 $H$ 与亮度 $L$）：
    - **深色模式**：阅读画布低彩炭黑（$L \in [0.12, 0.15],\; C \le 0.012$）、外部框架抬亮炭灰（$L \in [0.17, 0.21],\; C \le 0.016$）、强调色目标 $L \approx 0.68,\; C \le \min(0.15, C_{\max})$。
    - **浅色模式**：阅读画布（$L \in [0.96, 0.985],\; C \le 0.008$）、外部框架（$L \in [0.93, 0.955],\; C \le 0.012$）、强调色目标 $L \approx 0.50,\; C \le \min(0.15, C_{\max})$。
    - **对比度兜底**：动态选择 `--apogee-on-accent`（深墨色或 `#FFFFFF`）并按需微调强调色亮度 $L$，确保「强调色/阅读画布」与「前景色/强调色」均满足 **WCAG 2.1 `>= 4.5:1`**（对黄/青色相尤为关键）。
  - **统一渐变 Token 与禁止 `:root` 变量过渡风暴**：Effort 滑块轨道、聚焦微光等点缀位统一消费 `--apogee-gradient` / `--apogee-gradient-stop-0..5`。严禁在高频定时器上通过 `@property` 连续动画化 `:root` CSS 变量，所有实时取色更新均在 ΔE 滞回后离散应用。

---

## 5. 排版与可变字体（Variable Font / VF）规范 `[Implemented]`

在 Windows 平台上，原生 Antigravity 英文使用 **Google Sans**，而汉字直接降级到 **微软雅黑（Microsoft YaHei）**，造成字形与字重割裂。Apogee 建立按平台适配、纯本地离线优先的字体体系（**条件允许时一律优先选用 Variable Font / VF 版本**）：

| 字体角色 | 字体回退栈（按优先级） | 平台与状态 |
| :--- | :--- | :--- |
| **主界面与对话无衬线** | **Windows / Linux**：`'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif`<br>**macOS**：`'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif` | **已实现**。Win/Linux 在 Google Sans 后补充 **Noto Sans SC / CJK（优先 VF 版）** 消除微软雅黑降级；**macOS 保留系统原生 `PingFang SC`** 不强行覆盖。 |
| **等宽与数字遥测** | `'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace` | **已实现**。首选 **Maple Mono**（优先 VF / NF CN 版），向下优雅回退至 JetBrains Mono / Cascadia Code / 系统等宽；所有数字遥测强制 `font-variant-numeric: tabular-nums`。 |
| **中文衬线（预留）** | `'Noto Serif SC', 'Noto Serif CJK SC', serif` | **预留**，供后续阅读模式与编排场景使用（优先 VF 版）。 |
| **英文展示衬线（预留）** | `'Instrument Serif', 'Noto Serif SC', Georgia, serif` | **预留**，供后续 Home Dashboard 等展示型标题使用；当前默认界面暂不启用。 |
| **英文正文衬线（预留）** | `'Crimson Pro', 'Noto Serif SC', Georgia, serif` | **预留**（优先 VF 版），供后续长文阅读与引用场景使用；当前默认界面暂不启用。 |

### 系统终端字体无感自动同步 `[Implemented]`
- **跨平台只读探测与配置覆写**：`apogee-daemon` 启动时经 `apogee-platform::probe_system_terminal_font()` 只读探测系统终端字体，并通过 `DaemonCapabilities.system_terminal_font` 下发前端（支持在 `config.json` 中通过可选 `TypographyConfig.terminal_font_family` 优先覆写）。
- **Canvas2D 安全字体栈与实时 xterm/PTY 重算**：`theme-optics` 通过 `buildTerminalFontStack()` 构造具体 Canvas2D 安全字体栈（绝不向 xterm 的 `OffscreenCanvas` `CharSizeService` 传递 `var(...)`，并将 `'Maple Mono NF CN'` 与 `monospace` 置于 CJK 回退之前），经 `HostAdapter.collectTerminalHandles()` React Fiber 发现实时 xterm 实例与 PTY 句柄，运行时写入 `terminal.options.fontFamily` + 强制 `document.fonts` 重测 + 执行可见性守卫的 `dFc` 等价重算与 PTY `process.resize(cols, rows)`，全程零 `app.asar` 修改且卸载无损还原。

### 离线字体交付规则 `[Implemented]`
- **严禁通过 `rust-embed` 内嵌 CJK VF 字体**：`Noto Sans SC` / `Noto Serif SC` 单个 VF 文件达 8–17 MB，内嵌会直接击穿 `apogee-daemon` 的 `8–15 MB RSS` 与轻量单二进制目标。
- **优先命中 OS 已安装的 VF 字体**（在 Windows 上通过显式字重声明规避 `local()` 误绑静态 Regular 产生伪粗体的问题；macOS 对 `Noto Sans SC` 恒判定为 `NotNeeded` 以保留系统原生 `PingFang SC`）。
- **Option-A 显式按需缺失字体同步（零静默下载）**：当全部推荐字体已由操作系统或本地 Apogee 字体目录满足时，`apogee-daemon` 执行**零网络请求**，控制台中的缺失字体提示卡片亦**严格隐藏**。仅当存在缺失字体时，用户可经控制台一键卡片或 CLI `apogee-daemon fonts sync [--mirror <https-url>] [--force]`（支持 `APOGEE_FONT_MIRROR`）显式触发下载锁定版本的 SIL OFL-1.1 字体 —— `NotoSansSC-VF.ttf` 与从 `MapleMono-NF-CN-unhinted.zip` 中按白名单选择性提取的 `MapleMono-NF-CN-{Regular,Italic,Medium,Bold}.ttf` —— 在原子安装至 `~/.config/apogee/fonts/`（`%APPDATA%\Apogee\fonts\`）前强制完成 SHA-256 校验。
- **外置可选本地字体目录**：通过独立的恒定内存流式路由 `/fonts/*`（带预计算 ETag 缓存）按需加载同步或手动放置在 `~/.config/apogee/fonts/`（`%APPDATA%\Apogee\fonts\`）中的离线字体包 —— **渲染器零外网 CDN 请求**。
- **CSP 兼容加载与热重载（`LocalFontLoader`）**：通过带 `X-Apogee-Token` 请求头的 `fetch()` → `ArrayBuffer` → `new FontFace(...)` + `document.fonts.add(...)` 注册本地字体，既绕开严格 `font-src` CSP 限制、避免在静态 CSS 中硬编码每启动轮换的 `?token=` 导致缓存失效，也在按需字体同步完成后自动调用 `LocalFontLoader.loadAll()` 热重载生效。

---

## 6. 零过冲动效体系（`@apogee/motion`）`[Implemented]`

Apogee 在全部宿主弹出层、柔光玻璃形变、Shadow DOM 控件及 Milestone 2–4 工作台交互中统一采用物理一致、**严格零过冲（$\zeta \ge 1.0$，`bounce = 0`）**的动效规范。

### 6.1 临界阻尼物理内核与速度继承打断
- **Apple 感知时长参数化**：所有空间弹簧均采用单一感知时长 $\tau$（秒）在临界阻尼 $\zeta = 1.0$（归一化质量 $m = 1$）下定义：
  $$\omega_0 = \frac{2\pi}{\tau}, \qquad k = \omega_0^2, \qquad c = 2\omega_0$$
  在 $t = \tau$ 时位移完成 $98.64\%$；到达结算时长 $T_{\text{settle}} \approx 1.35\,\tau$ 时残差 $< 0.2\%$（200 px 行程下 $< 0.4\text{ px}$），落地无跳变。
- **速度继承零过冲数学守卫**：基于闭式解析解 $e(t) = (e_0 + (v_0 + \omega_0 e_0)t)e^{-\omega_0 t}$，在中途打断与反向折返时完整继承瞬时速度，同时将指向目标的向心初速钳位至 $|v_{\text{in}}| \le 0.95\,\omega_0 |e_0|$，从数学上保证任何轨迹均 **0% 越过目标**。
- **零 `rAF` CSS `linear()` 编译**：`compileSpringLinear()` 采样闭式解并经 Ramer–Douglas–Peucker 算法简化（$\varepsilon = 0.0012$）输出紧凑原生 CSS `linear(0, ..., 1)`（约 18–24 控制点），直接驱动纯合成器 CSS 过渡与 WAAPI（`Element.animate()`）。仅手势/连续数值弹簧（`SpringValue` / `SpringGroup`）使用按 `Window` 共享的单一 `rAF` 时钟，收敛或 `PerfGovernor` 挂起即刻停帧至 **`0 FPS`**。

### 6.2 统一语义动效 Token 表
所有 Token 均为静态 CSS 自定义属性，同步注入 Light DOM（`#apogee-motion-tokens-css`）与 Shadow DOM（`@apogee/ui-kit` `mountShadowSolid`），严禁高频定时器修改 `:root` 变量：

| 语义 Token | CSS 变量 | 曲线 / 物理模型 | 感知时长 $\tau$ | 结算时长 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`micro`** | `--ap-dur-micro` / `--ap-ease-micro` | `cubic-bezier(0.2, 0, 0, 1)` | — | `110 ms` | Hover 填充、边框、焦点环、芯片与文字色阶反馈 |
| **`press`** | `--ap-dur-press` / `--ap-ease-press` | 临界阻尼 `linear()`（$\zeta = 1$） | `140 ms` | `190 ms` | `ToggleRow` 开关滑块、折展箭头、非锚点按钮按态（`scale(0.97)`）、Smooth Caret、磁吸档位归位 |
| **`snappy`** | `--ap-dur-snappy` / `--ap-ease-snappy` | 临界阻尼 `linear()`（$\zeta = 1$） | `170 ms` | `230 ms` | 菜单/二级菜单/Popover 入场（`scale(0.975)` + 5 px 来源微滑）、`Segmented` / Tab 滑动指示器、`AnimatedNumber` |
| **`morph`** | `--ap-dur-morph` / `--ap-ease-morph` | 临界阻尼 `linear()`（$\zeta = 1$） | `210 ms` | `280 ms` | 速度继承 `SmoothHeight`（Prompt 输入框、折叠菜单、Overview）、共享元素 FLIP、列表补位、代码折叠 / Diff 展开 |
| **`smooth`** | `--ap-dur-smooth` / `--ap-ease-smooth` | 临界阻尼 `linear()`（$\zeta = 1$） | `240 ms` | `320 ms` | 大浮层与抽屉入场（Overview 面板、Apogee Console `.ap-rail`、Omni Viewer 抽屉） |
| **`exit-fast`** | `--ap-dur-exit-fast` / `--ap-ease-exit` | `cubic-bezier(0.32, 0, 0.24, 1)` | — | `115 ms` | 菜单、二级菜单、Popover、Tooltip 非对称干脆退场 |
| **`exit-panel`** | `--ap-dur-exit-panel` / `--ap-ease-exit` | `cubic-bezier(0.32, 0, 0.24, 1)` | — | `165 ms` | Overview 面板、Console `.ap-rail`、抽屉非对称快退场 |
| **`stagger`** | `--ap-stagger-step` / `--ap-stagger-cap` | 确定性线性封顶 | — | `18 ms` / 项，**硬封顶 `90 ms`** | 有限列表/步骤行首次入场（绝不拖慢长列表） |

### 6.3 柔光玻璃无 Backdrop-Root 动效契约与交互纪律
1. **宿主仅做合成器 `transform`**：所有柔光玻璃 `leaf-plate` 宿主及外层包装节点必须恒定锁定 `opacity: 1; will-change: auto`，仅动画合成器 `transform`；同步透明度淡变严格转发至直系非嵌套子节点（叶背板 + 局部点光源 + 内容节点，排除子菜单宿主）。严禁在柔光玻璃宿主上直接动画 `opacity < 1` 或 `filter: blur(...)`。
2. **等比光学缩放与来源连续性**：弹出层统一采用等比 `scale(0.975)`（彻底替代原生非等比 `scaleY(0.95)` / `scaleX(0.95)` 挤压），配合来自锚点方向（`top | bottom | left | right | top-right`）的 5–8 px 微滑，并严格禁止覆写 Floating UI / Base UI 的内联定位 `transform`。
3. **非对称快退场、同步遮罩恢复与即时释放点击**：退场节奏比入场快约 2 倍（`115 ms` 弹出层 / `165 ms` 大面板），进入退场瞬间立刻设置 `pointer-events: none` 不阻挡下层点击，且中途重开时直接无缝折返入场而不卸载重建 SVG `<filter>`。模态框压暗背景遮罩与弹窗本体以严格零 `@keyframes` 的方式同频进退场（`precision` `150 ms` 入场 / `165 ms` 退场、`reduced` `120 ms`、`off`/`[data-instant]` 与裸 `[data-closed]` `0 ms`）：祖先遮罩锁定 `opacity: 1` 并通过 `background-color` 渐变（零 Chromium Backdrop Root）、兄弟遮罩挂载时即清除宿主 `forwards` 入场关键帧（`animation: none`）并通过 `opacity` 过渡完成从 Frame 0 `starting` 到 `[data-ending-style]`/`exiting` 的完整闭环（实色半透遮罩经 `--apogee-dialog-backdrop-opacity` 保留目标不透明度），同步卸载的遮罩则由自有退场遮罩残影按稳态颜色/不透明度/渐变/滤镜接力淡出且绝不叠加双层变暗。
4. **锚点触发按钮克制**：弹出菜单/Popover/抽屉的锚点按钮禁止按压缩放（防止锚点矩形偏移），`scale(0.97)` 仅用于非锚点操作按钮与芯片。
5. **原生分段胶囊零 DOM 注入滑动指示器（`::before`）**：全量原生 Antigravity 分段胶囊控件 —— 包括 `[data-slot="toggle-group"]`（如设置页「排队 | 立即发送」、外观主题切换）、`[data-testid="code-block-preview-toggle"]`（预览 | 源码）、`[data-testid="plugins-tabs"]`、`[data-testid="customizations-environment-switcher"]` 以及紧凑圆角轨道胶囊形态的 `[role="tablist"]` / `[role="radiogroup"]` / `[role="group"]`（严格排除多行卡片网格、单按钮下拉触发器、纯下划线标签栏、编辑器标签栏及同时激活多项的多选按钮组）—— 只要 `theme.motion !== 'off'`，在**开启 Stage** 与 **`Stage = none` 原生纯色 / 官方 `/theme`** 模式下均由 `@apogee/motion` 的 `createGlidingIndicator({ pseudoElement: '::before' })` 零 DOM 注入驱动 `::before` 滑动胶囊（`precision`：2D `(x, y, w, h, r)` 临界阻尼 `snappy` `170ms`/`230ms` WAAPI 速度继承滑动 + `110ms` 文字色微过渡；`reduced`：零位移即时贴合 + 克制 `120ms` 透明淡变；`off`：彻底零残留卸载）。Stage 开启时与柔光玻璃材质协调并严守 `backdrop-filter: none !important`；`Stage = none` / `/theme` 下自动实时采样并 100% 继承原生活跃按钮的背景、阴影、边框与圆角。
6. **三档 `MotionTier` 完整约束**：
   - `precision`（默认）：全量临界阻尼弹簧、等比来源微滑、FLIP 形变、速度继承 `SmoothHeight`、磁吸档位与等宽滚动数字。
   - `reduced`（或系统 `prefers-reduced-motion: reduce`）：零位移、零缩放、零高度/FLIP 插值、零错峰，降级为克制的 `120 ms` 纯透明交叉淡变与即时几何贴合。
   - `off`：全量 `0 ms` 瞬切，并挂起柔光玻璃点光源至 `0 FPS`。

---

## 7. 净室开源生态参考（MIT / 宽松协议）

以下开源项目仅作理念与算法级参考，Apogee 坚持 100% 净室独立实现（严禁复制任何 GPL-3.0/GPLv2 或专有代码/资源）：
- **动效物理与编排参考**：Apple WWDC18 Fluid Interfaces（`UISpringTimingParameters` 感知时长 + `bounce = 0` 模型）、CSS `linear()` 临界阻尼编译方案（MIT `kvin.me/css-springs` / Motion 理念）、Emil Kowalski（`animations.dev` / Vaul / Sonner 非对称退场与克制交互理念）、`uiarc.dev`（因果动效原则、磁吸档位与共享滑动指示器概念参考 —— 100% 净室 MIT 独立实现）。
- **色彩科学**：Oklab/OKLCH 感知色彩空间（Björn Ottosson，公共领域/MIT）、Google Material Color Utilities 色阶分离理念（Apache-2.0）、`wallust` (MIT)、Radix Colors 12 级语义色阶（MIT）。
- **克制色板、字符海波纹与极光氛围**：`Nwflower/dsh-claude-style`（MIT —— 暖炭黑/纸感克制调色、2D 阻尼波动方程与 WebGL2 字符图集波纹概念）、`0DNANCY/agy-claude-style`（MIT —— 暗调分形云底噪与点击波纹调优）、`hippone/dsh-aurora-background`（MIT —— 多套深浅极光氛围预设与漂移控制概念）、Flexoki / Vesper / Catppuccin / Rosé Pine（MIT）。
- **光效与实时光学传输参考**：Google Antigravity 原生引导页氛围光效与抗断层渐变；Carter Ogunsola《*Water and glass in WebGPU for Strive Peptides*》（倒角变锥角金字塔采样、Beer-Lambert 光程吸收及 [FUTURE_IDEAS.zh-CN.md](./FUTURE_IDEAS.zh-CN.md) 泊松圆顶/光学精灵储备的概念启发 —— 100% 净室独立实现）。
- **字体生态**：Maple Mono（OFL-1.1）、Noto Sans/Serif CJK（OFL-1.1）、Instrument Serif（OFL-1.1）、Crimson Pro（OFL-1.1）。
- **交互微惊喜与工作台参考**：`LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider`、`Microqian2th/dsh-codex-effort-slider`、`mobius/dsh-performance-slider`、`ATtacK030130/antigrative-dashboard`、`yiheng8023/antigravity-chinese`、`wp3171216237/dsh-TUI`、`claudenoshujin/claude-web`。
