# Apogee（远地点）

> [English](./README.md) | **简体中文**

**面向 Google Antigravity 的高性能、强解耦光学 UI 与工作台增强套件 —— 100% 净室 MIT 开源实现，采用 Rust 单二进制内核 + TypeScript（SolidJS）极薄微内核，跨 Windows / macOS / Linux。**

---

## 核心理念

1. **100% 纯本地、离线优先**：零第三方 AI API 功能，零外发 LLM 代理，零 API Key 存储库。
2. **原生几何继承，光学与材质升维**：完整尊重 Antigravity 的原生几何规范（圆角、控件尺寸、间距与布局节奏），专注提升 **配色（Palette）**、**全窗背景舞台（Stage：静态图 / 视频 / Wallpaper Engine / 原生引导页光效 / 字符海波纹）**、**双区独立材质（内容深池区 vs 壳体框架区独立调节不透明度与模糊）**、**OKLCH 自适应取色** 以及 **Variable Font 字体体系**（`Maple Mono` 等宽 + Win/Linux `Noto Sans SC` VF + macOS 原生 `PingFang SC`）。
3. **单一原生二进制内核（零 Node.js 运行时依赖）**：单个 Rust 守护进程（`apogee-daemon`，常驻内存约 8–15 MiB）统一负责多目标 CDP 挂载（主工作台 + Swarm UI 等独立子面板）、回环认证 HTTP/WS 网关、本地遥测、纯 Rust Git 内联 Diff（`similar`，M3 接入 `gix` HEAD 读取），并通过 Antigravity 原生 `sidecar.json` 托管生命周期。
4. **真正的物理进程与运行时隔离（`0 FPS` 硬停帧）**：重负载视觉与媒体任务（`apogee-wallpaper`）运行在**独立 OS 子进程**中——关闭时 `0 B` 内存、`0%` CPU；流式输出、滚动、窗口失焦或隐藏时由 `PerfGovernor` 瞬间强制降至 **`0 FPS`**。
5. **90% 静默克制 + 10% 交互微惊喜**：日常界面克制耐看、专注阅读；在主动交互触点（如推理 Effort 阻尼滑块、Smooth Caret、Streaming Ink Fade、可选像素伴侣）提供克制而精巧的反馈。明确排除 Context Vial 液柱与 3D 键盘模型选择器。

---

## 文档导航

> 说明：英文文档为唯一权威真源（AI Agent 优先阅读英文文档）；中文文档面向维护者同步维护。

- **架构与协议规范**：[中文版](./docs/ARCHITECTURE.zh-CN.md) · [English](./docs/ARCHITECTURE.md) — 系统拓扑、多目标 CDP、双区解耦材质背板、`PerfGovernor`、OKLCH 自适应色彩管线、工程红线与 Milestones 1–4。
- **视觉设计规范**：[中文版](./docs/DESIGN_SYSTEM.zh-CN.md) · [English](./docs/DESIGN_SYSTEM.md) — 原生几何继承、双区材质模型（Zone A 内容深池 vs Zone B 壳体框架）、6 类 Stage 背景源、自适应取色走廊与 Variable Font 字体规范。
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

### 国内网络镜像加速提示（UTC+8 环境）
- **Cargo（`crates.io` 稀疏索引镜像）**：
  ```powershell
  cargo --config 'source.crates-io.replace-with="rsproxy-sparse"' --config 'source.rsproxy-sparse.registry="sparse+https://rsproxy.cn/index/"' build --workspace
  ```
- **npm（腾讯云镜像源）**：
  ```powershell
  npm ci --registry=https://mirrors.cloud.tencent.com/npm/ --no-audit --no-fund
  ```

---

## 开源协议

基于 [MIT License](./LICENSE) 开源发布 —— 100% 净室独立实现。
