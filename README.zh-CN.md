<p align="center">
  <img src="./assets/wordmark.svg" alt="Apogee" width="300" />
</p>

<p align="center">
  <a href="./README.md">English</a> &nbsp;|&nbsp; <strong>简体中文</strong>
</p>

<p align="center">
  <strong>面向 Google Antigravity 的高性能、强解耦光学 UI 与工作台增强套件</strong><br />
  100% 净室 MIT 开源实现，采用 Rust 单二进制内核 + TypeScript（SolidJS）极薄微内核，跨 Windows / macOS / Linux。
</p>

---

## 核心理念

1. **100% 纯本地、离线优先**：零第三方 AI API 功能，零外发 LLM 代理，零 API Key 存储库。
2. **原生几何继承、柔光玻璃与自适应光学**：完整尊重 Antigravity 的原生几何规范（圆角、控件尺寸、间距与布局节奏），专注提升 **配色（Palette）**、**全窗背景舞台（Stage：静态图 / 视频 / Wallpaper Engine / 原生引导页光效 / 字符海波纹）**、**柔光玻璃材质（`@apogee/soft-glass`）**（四平面光学架构：全窗背景舞台、Region A L 形外框柔光玻璃、锁定默认光学参数且严禁嵌套的原生几何柔光玻璃界面与 Shadow DOM 控制台、以及支持 `0 FPS` 静止休眠的顶层 WebGL2 `GlassPointLightEngine` 指针点光源）、**进程外纯 Rust OKLCH 自适应取色与点光源色标**，以及 **Variable Font 字体体系**（`Maple Mono` 等宽 + Win/Linux `Noto Sans SC` VF + macOS 原生 `PingFang SC`）。
3. **单一原生二进制内核（零 Node.js 运行时依赖）**：单个 Rust 守护进程（`apogee-daemon`，常驻内存约 8–15 MiB）统一负责多目标 CDP 挂载（主工作台 + Swarm UI 等独立子面板）、回环认证 HTTP/WS 网关、本地遥测、纯 Rust Git 内联 Diff（`similar`，M3 接入 `gix` HEAD 读取），并通过 Antigravity 原生 `sidecar.json` 托管生命周期。
4. **真正的物理进程与运行时隔离（`0 FPS` 硬停帧）**：重负载视觉/媒体任务与 OKLCH 取色（`apogee-wallpaper`）运行在**独立 OS 子进程**中——关闭时 `0 B` 内存、`0%` CPU，渲染主线程零像素回读；流式输出、滚动、窗口失焦或隐藏时由 `PerfGovernor` 瞬间强制降至 **`0 FPS`**。
5. **90% 静默克制 + 10% 交互微惊喜**：日常界面克制耐看、专注阅读；在主动交互触点（如随光标游走的柔光玻璃倒角光、推理 Effort 阻尼滑块、Smooth Caret、Streaming Ink Fade、可选像素伴侣）提供克制而精巧的反馈。明确排除 Context Vial 液柱与 3D 键盘模型选择器。

---

## 文档导航

> 说明：英文文档为唯一权威真源（AI Agent 优先阅读英文文档）；中文文档面向维护者同步维护。

- **架构与协议规范**：[中文版](./docs/ARCHITECTURE.zh-CN.md) · [English](./docs/ARCHITECTURE.md) — 系统拓扑、多目标 CDP、柔光玻璃四平面架构（`@apogee/soft-glass`）、`PerfGovernor`、进程外纯 Rust OKLCH 自适应色彩/点光源管线、协议 Schema v3、工程红线与 Milestones 1–4。
- **视觉设计规范**：[中文版](./docs/DESIGN_SYSTEM.zh-CN.md) · [English](./docs/DESIGN_SYSTEM.md) — 原生几何继承、柔光玻璃材质、锁定光学默认值与极简点光源控制、严格反嵌套规则、6 类 Stage 背景源、自适应 OKLCH 色彩走廊与 Variable Font 字体规范。
- **跨平台适配与技术债清单**：[中文版](./docs/CROSS_PLATFORM.zh-CN.md) · [English](./docs/CROSS_PLATFORM.md) — Windows / macOS / Linux 能力矩阵、macOS/Linux 未补齐原生探针（指针与前台焦点）、遥测/工具链/UI/快捷键/字体栈/M2 采集欠债及真机验收清单。
- **AI Agent 工程协作规范**：[AGENTS.md](./AGENTS.md) — 文档同步约束、架构红线与干净上下文对抗性测试流程。

---

## 构建与验证

每次修改前端或后端代码后，必须保证所有验证门禁全部通过（`RUSTFLAGS="-D warnings" cargo test --workspace`、`npm run typecheck`、`npm test`、`npm run build` 含 `scripts/check-boundaries.mjs`）：

```powershell
# 1. 每当 crates/apogee-protocol 变更时，重新导出 Rust -> TypeScript 协议类型
cargo test -p apogee-protocol export_bindings

# 2. 安装前端依赖（首次初始化）
npm ci --no-audit --no-fund

# 3. 前端类型检查、运行前端测试、打包嵌入式 ESM 产物到 crates/apogee-daemon/embedded-dist/ 并执行架构边界门禁
npm run typecheck
npm test
npm run build

# 4. 运行 Rust 全工作区测试（禁止警告）并编译 Release 二进制
$env:RUSTFLAGS="-D warnings"; cargo test --workspace
cargo build --release
```

### 可选按需缺失字体同步（离线优先）
Apogee 绝不在 `apogee-daemon` 内嵌数十 MB 的 CJK 字体，当操作系统已安装推荐字体时**零网络请求**（且渲染器全程**零外部 CDN 请求**）。若缺失 `Maple Mono NF CN` 或 `Noto Sans SC`（Windows/Linux；macOS 恒为 `NotNeeded` 以保留原生 `PingFang SC`），控制台会自动展示缺失字体同步提示（已安装时严格隐藏），亦可通过 CLI 显式触发：

```powershell
# 检查操作系统与本地 Apogee 字体状态（零网络）
apogee-daemon fonts status

# 下载并校验锁定版本的 SIL OFL-1.1 字体发布包（安装前强制 SHA-256 校验）
apogee-daemon fonts sync [--mirror <https-url>] [--force]
```

### 国内网络镜像加速提示（UTC+8 环境）
- **Cargo（`crates.io` 稀疏索引镜像）**：
  ```powershell
  cargo --config 'source.crates-io.replace-with="rsproxy-sparse"' --config 'source.rsproxy-sparse.registry="sparse+https://rsproxy.cn/index/"' build --workspace
  ```
- **npm（腾讯云镜像源）**：
  ```powershell
  npm ci --registry=https://mirrors.cloud.tencent.com/npm/ --no-audit --no-fund
  ```
- **字体同步（`APOGEE_FONT_MIRROR`）**：设置 `APOGEE_FONT_MIRROR=https://<your-https-mirror>`（或传入 `--mirror <https-url>`）加速 `apogee-daemon fonts sync`；全程仍强制 HTTPS 与锁定 SHA-256 校验。

---

## 开源协议

基于 [MIT License](./LICENSE) 开源发布 —— 100% 净室独立实现。
