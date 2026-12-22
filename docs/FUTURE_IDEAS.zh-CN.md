# Apogee（远地点）未来构想与光学技术储备待办

> [English](./FUTURE_IDEAS.md) | **简体中文**
>
> **状态说明**：探索性技术储备池（`[Idea / Reserve]`），尚未排期进入正式里程碑。所有候选项均严格遵守 `AGENTS.md` §2 硬红线（100% 净室 MIT、离线优先、零第三方 AI API、明确排除 Context Vial 液态瓶与 3D 键盘模型选择器、严守 8 方法 CDP 白名单、180Hz 帧预算与 `PerfGovernor` `0 FPS` 停帧纪律）。

---

## 1. Plane-0 程序化舞台储备 — 窗面雨滴 / 液态水银（`泊松圆顶 + 稀疏活跃瓦片`）

- **来源与概念启发**：参考 Carter Ogunsola《*Water and glass in WebGPU for Strive Peptides*》中无 3D 网格图像级流体光学思路（$\nabla^2 u = -1$ 二维泊松圆顶 + 红黑 SOR 弛豫 + 稀疏活跃格子调度 + Beer-Lambert 厚度吸收 + 3 通道 RGB 色散折射），坚持 100% 净室独立实现。
- **契合 Apogee 的原因**：
  - 在 Plane 0（`#apogee-bg-stage`）上以**零 3D 网格、零外部渲染库**生成具有真实曲面透镜感、RGB 色散与镜面反射的液滴舞台。
  - 圆顶高度场求解与表面涟漪**仅在有水滴的活跃瓦片/湿格子（wet tiles）上运行**，GPU 开销随画面实际水滴面积而非全屏分辨率缩放，在高刷桌面 IDE 下保住 180Hz 性能余量。
  - 天然无缝接入现有 Tier-1 `GpuGlassCompositor` 零拷贝 Dual-Kawase 金字塔（`apogee:stage-frame`），让 Region A 与对话卡片直接折射流动的雨滴焦散。
- **架构草图**：
  1. **WebGL2 基线优先 + 可选 WebGPU Compute 增强**：先用 WebGL2 ping-pong FBO + 活跃瓦片 Scissor 裁剪落地轻量雨滴池与 2D 泊松圆顶（100% 覆盖 Electron/Chromium 宿主）；后续如需要万级粒子 PBF（配合半分辨率曲率钳位表面张力 $\nabla \cdot \hat{n}$ 消除静止水珠抖动），再按需叠加 WebGPU Compute + Indirect Dispatch 增强路径。
  2. **跟随统一配色方案的双克制质感**：
     - *清透雨滴（Clear Rain）*：经泊松圆顶的 3 通道色散折射 + 跟随 `theme.colorScheme` 的 Beer-Lambert 厚度微染色。
     - *液态水银（Liquid Mercury）*：跳过透射，直接以曲面法线反射跟随当前 6 色标主题光谱的柔光灯带。
  3. **硬性能红线**：完整响应 `PerfGovernor`（支持 `streaming`/`scrolling`/`blurred`/`hidden` 0 FPS 停帧，`MotionTier === 'reduced' | 'off'` 输出静止定格雨滴帧），渲染主线程严禁 `getImageData`。

---

## 2. `AuroraRipple` 点击涟漪 PDE 的稀疏活跃边界框加速

- **来源与概念启发**：流体求解器中仅更新活跃湿润区域的稀疏计算思想。
- **契合 Apogee 的原因**：
  - 当前 `AuroraRipple` 在波纹归零时已实现零 CPU / 零上传 `cellData` 脏跳过，但在点击水波扩散期间，2D 阻尼波动方程（$\partial^2 h/\partial t^2 = c^2 \nabla^2 h - \gamma \partial h/\partial t$）仍遍历整张字符网格。
  - 为每个活跃波源维护随波前扩张/衰减收缩的紧凑边界框（`[minCol..maxCol, minRow..maxRow]`），在 4K / 带鱼屏上可跳过大面积静止字符区，将波纹活跃期 CPU 占用再降 `3×–6×` 且零视觉差异。

---

## 3. Milestone 3 桌宠（Mascot）— 2.5D 光学传输精灵（零 3D 引擎）

- **来源与概念启发**：离线预烘焙多通道光学传输贴图（相机空间法线 + 烘焙自发光/高光 + 透射/透明通道 + 可选 Beer-Lambert 厚度通道），前端仅用单 Pass `~0.1–0.2 ms` 合成。
- **范围红线**：严格限定于 **Milestone 3 桌宠（`packages/plugins/mascot`）** 或轻量微动工作台徽章 —— **严禁**用于已明确排除的 Context Vial（液态瓶），也**绝不**用于需要动态缩放的 UI 玻璃面板（动态 UI 面板继续坚持解析 SDF + Dual-Kawase + 9-Slice 参数化 SVG）。
- **契合 Apogee 的原因**：
  - 在像素伴侣之外，若未来提供磨砂玻璃/拉丝金属质感的可选风格化桌宠，只需几张轻量离线通道贴图即可在单遍片元着色器中实时响应 `HostPointerHub` 3D 光标点光源 `(uLightPos, uLightZ)` 与当前 `theme.colorScheme` 配色 —— **零 Three.js / 零 3D 网格包体膨胀**，静止与生成期间同样 `0 FPS` 休眠。

---

## 4. 可选 WebGPU 后端的启用准入门槛

- **当前结论**：Tier-1 `GpuGlassCompositor`、Plane-3 `GlassPointLightEngine` 与 `AuroraRipple` 继续坚定使用 **WebGL2**。WebGL2 已实现动态 `< 0.15 ms` / 静态 `0.00 ms` 金字塔构建、`<video>`/`<canvas>`/`<img>` 零拷贝上传与 100% Electron 稳定性，无需为换 API 而引入双后端维护成本。
- **仅当同时满足以下条件时再评估 WebGPU**：
  1. 出现明确需要 **Compute Shader + Indirect Dispatch** 的新 Plane-0 程序化舞台（如第 1 节的万级粒子 PBF 流体），且 WebGL2 ping-pong FBO 无法在 180Hz 预算内表达；且
  2. 在任意不支持 WebGPU 的显卡/驱动上保留自动透明回退至 WebGL2 / Canvas 2D。

---

## 5. 本轮已直接吸纳落地的 3 项光学精华（追溯记录）

以下 3 项源自同一轮技术调研的高价值光学传输升级**已直接落地**到 `@apogee/soft-glass`（`optical-transport.ts`、`gpu-glass-compositor.ts`、`point-light.ts`）：
1. **倒角变锥角粗糙度金字塔采样（`L1 ↔ L2`）**：复用已绑定的共享 Dual-Kawase 金字塔（`uTexRimLocal` $\sigma \approx 6.5$ 沿凸倒角平滑过渡至 `uTexInterior` $\sigma \approx 15$，至 `0.72 × bevelWidth` 完全收敛），令外缘斜边折射更清透锐利且文字阅读腹心柔光不变。
2. **Beer-Lambert 物理光程吸收（`exp(-sigma * depth)`）**：在有色玻璃染色、Swarm 蜂巢语义底晕与光学棱边次表面散射中以物理指数吸收 + 标定内部散射取代扁平线性 `mix`，并结合倒角厚度剖面，消除亮背景下的发灰牛奶感同时保住暗背景清晰度。
3. **光标驱动的背光侧折射焦散亮丝（Back-Lit Refracted Caustic）**：在背光玻璃外缘（`-5.5 < depth < 0`，严格收敛于 `uQuadPad = 6` 内零硬切）解析投射 3 通道棱镜色散高斯焦散带，并在 Tier-1 `GpuGlassCompositor` 与 Plane-3 `GlassPointLightEngine` 双平面保持 100% 光学对称。
