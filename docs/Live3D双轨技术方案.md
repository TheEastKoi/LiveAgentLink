# Live3D 双轨技术方案

> 依据当前 Vue 3 + TypeScript + Tauri 2 + Rust 代码编写。产品取舍见 [Live3D 双轨产品方案](./Live3D双轨产品方案.md)。本文是首个 POC 的开发契约，后续实现不得悄悄改变 Live2D 数据格式和页面行为。

## 1. 当前代码事实与复用边界

### 1.1 已有实现

| 当前能力 | 代码位置 | Live3D 用法 |
|---|---|---|
| 主窗口 Tab 与 Live2D 子 Tab | `src/App.vue` | 只新增独立 `live3d` 主 Tab，不重排 Live2D 子 Tab |
| Live2D 模型扫描 | `src-tauri/src/live2d.rs` | 不复用其目录和状态；新增 `live3d.rs` |
| 模型静态文件服务 | `src-tauri/src/bridge.rs` 的 `/live2d/{*path}` | 新增独立 `/live3d/{*path}`，沿用回环、GET、CORS 和防越界方式 |
| 主窗与直播窗通信 | `@tauri-apps/api/event` | 新增 Live3D 专属事件，复用窗口可见性等通用事件 |
| 直播窗口创建 | `open_avatar_window` / `AvatarWindow.vue` | 共用透明窗口外壳，内部按模式只挂一种角色渲染器 |
| AI 配置和密钥 | `AssistantEngine::generate_with`、`generate_motion_ai` | 新增 Live3D 专用 prompt 和命令，Key 仍不进入前端 |
| 配置持久化 | `Repository::save_json_setting` | 新键 `live3d_state`，不嵌入 `live2d_state.linkage` |
| TTS 口型 | `avatar-tts-mouth` / `avatar-speaking` | Live3D 只监听，不修改发送方 |
| Live2D 动作编辑 | `src/avatar/motion-editor/` | 完全保留，Live3D 不导入其可变草稿和 `motion3` 模块 |

当前 `package.json` 没有三维运行时。首个 POC 新增 `three`、`@pixiv/three-vrm`、`@pixiv/three-vrm-animation`，开发依赖增加 `@types/three`。三维依赖必须动态加载，避免拖慢主窗口首屏。

### 1.2 不做的事情

- 不修改 `.motion3.json`，不把 VRM 骨骼映射成 Live2D 参数 ID。
- 不把 Live3D 模型、动作或镜头塞进 Live2D 的“动作编排”。
- 不创建浏览器调试页面，不用浏览器结果代替客户端验收。
- 不实现 Live2D 自动转 3D、FBX / PMX 运行时导入、视频 3D 动捕或神经动作生成。
- 首版不接自动弹幕回复的三维表演 ACK；先完成 Live3D 面板手动预览与直播触发，避免影响现有回复队列。

## 2. 隔离契约

| 隔离项 | Live2D | Live3D |
|---|---|---|
| 主 Tab | `activeTab === "live2d"` | `activeTab === "live3d"` |
| 主面板 | 当前 `App.vue` 内实现 | `src/avatar/live3d/Live3DPanel.vue` |
| 默认目录 | `live2D/` | `live3D/` |
| SQLite 设置键 | `live2d_state` | `live3d_state` |
| 模型 ID | 模型目录相对路径 | VRM 文件相对根目录路径，含 `.vrm` |
| 文件 URL | `/live2d/<model-dir>/<file>` | `/live3d/<vrm-or-animation-path>` |
| 动作文件 | `.motion3.json` | 内嵌 clip、`.vrma`、`.glb` |
| 编排文件 | 标准 Cubism motion | `.live3d.json` |
| 模型加载事件 | `avatar-load-model` | `avatar-load-live3d-model` |
| 表演事件 | `avatar-motion` / `avatar-expression` | `avatar-live3d-performance` / `avatar-live3d-stop` |
| 渲染实例 | `AvatarLive2DModel` | Three.js `WebGLRenderer` + VRM |

通用事件 `avatar-window-visibility`、`avatar-window-size`、`avatar-stage-dirty`、TTS 和窗口比例不属于任何模型数据，可继续共用。

## 3. 总体结构

```text
Live3D 主 Tab（v-if，离开即卸载预览）
  └─ Live3DPanel
      ├─ 模型目录 / 模型列表 / 动作与编排文件
      ├─ Live3DStage（预览）
      ├─ 镜头关键帧编辑器
      └─ AI 导演对话框
              │ generate_live3d_performance_ai
              ▼
          Rust AssistantEngine ── 原始 JSON ── 前端完整校验

选择模型 / 打开直播
  └─ select_live3d_model（live3d_state.active = true）
      └─ avatar-render-mode: "live3d"
          └─ AvatarWindow
              ├─ 销毁 Live2D 渲染器
              └─ Live3DStage（直播）

切回 Live2D
  └─ activate_live2d（live3d_state.active = false）
      └─ avatar-render-mode: "live2d"
          └─ AvatarWindow
              ├─ 销毁 Three.js / VRM 渲染器
              └─ 原 AvatarLive2DModel
```

直播窗口仍使用 `/?view=avatar`，不新增第二个直播窗口。`AvatarWindow` 的模式是显式状态，不能通过“哪个模型恰好加载成功”猜测。

## 4. 前端模块

计划新增：

```text
src/avatar/live3d/
├── Live3DPanel.vue          # 独立主 Tab：模型、动作、镜头、AI、保存、直播
├── Live3DStage.vue          # 预览和直播共用的唯一三维渲染组件
├── link.ts                  # Live3D 状态读取、URL、模式与表演事件
└── core/
    ├── performance.ts       # 类型、默认值、规范化、镜头采样
    └── ai.ts                # AI JSON 解析、动作白名单和错误提示
```

`App.vue` 只做三项接线：增加 `TabId = "live3d"`、增加导航项、以 `v-if="activeTab === 'live3d'"` 挂载 `Live3DPanel`。Live3D 不放进 `live2dSection`。

### 4.1 `Live3DStage.vue`

职责：

- 动态导入 Three.js 和 VRM loader。
- 创建透明 WebGL 画布、场景、透视相机、基础灯光。
- 加载 VRM，收集内嵌 `AnimationClip`，加载外部 VRMA / GLB 动作。
- 播放动作和镜头轨道，响应 TTS 口型事件。
- 暴露 `play(document)`、`stop()`、`resetCamera()` 和当前 clip 名称。
- 向父组件报告加载、就绪、错误和播放结束。

约束：

- 相同组件同时服务主窗预览和直播窗，禁止复制两套相机算法。
- 使用加载序号使过期异步结果失效；快速换模型不能覆盖新模型。
- `active = false`、`document.hidden` 或组件卸载时停止 RAF。
- 默认 30 FPS，DPR 最大 1.5；无模型时不创建长期渲染循环。
- `onBeforeUnmount` 释放 mixer、action、VRM scene、几何体、材质、贴图和 renderer。
- 预览和直播分别持有实例；直播窗口内部只允许 Live2D / Live3D 其中一个存在。

## 5. 后端模块与命令

### 5.1 `src-tauri/src/live3d.rs`

新增：

- `SharedLive3dRoot = Arc<RwLock<PathBuf>>`。
- `Live3dModelInfo`：`id / name / modelFile / motions / performances`。
- `Live3dUiState`：`root / bridgeBase / currentModelId / active / models`。
- `default_root()`：从 exe 和 cwd 向上寻找 `live3D`，规则与 Live2D 类似但目录独立。
- `scan_models(root)`：有限深度扫描 `.vrm`；同级和 `Animation/` 中收集 `.vrma` / `.glb`，`Performances/` 中收集 `.live3d.json`。
- 安全相对路径校验：只接受普通路径组件，拒绝绝对路径、`..`、盘符和空段。

所有文件写入必须位于当前 Live3D 根目录内。AI 生成的名称不能直接拼路径，保存命令再次校验文件名、JSON 结构、时长和镜头关键帧数量。

### 5.2 IPC 契约

| 命令 | 输入 | 输出 / 作用 |
|---|---|---|
| `get_live3d_state` | 无 | 扫描并返回 `Live3dUiState` |
| `set_live3d_root` | `path` | 校验目录、更新独立 root 并持久化 |
| `select_live3d_model` | `modelId` | 校验 VRM 存在，保存 current，并设 `active = true` |
| `activate_live2d` | 无 | 只把 `live3d_state.active` 设为 false |
| `generate_live3d_performance_ai` | `prompt / motionCatalog / referencePerformance` | 返回 AI 原始 JSON 文本 |
| `save_live3d_performance` | `modelId / name / json` | 校验并写入模型目录 `Performances/*.live3d.json` |
| `read_live3d_performance` | `modelId / path` | 只读当前模型 `Performances` 内的编排文件 |

`AppState` 增加 `live3d_root`，`BridgeService` 独立持有同一 root。启动时从 `live3d_state.root` 恢复，找不到时回退 `live3D/`。Live2D root 与其保存逻辑不变。

## 6. 数据契约

### 6.1 模型状态

```json
{
  "root": "E:/git_code/liveagentlink/live3D",
  "bridgeBase": "http://127.0.0.1:8765",
  "currentModelId": "Demo/LiveAgentLinkDemo.vrm",
  "active": false,
  "models": [
    {
      "id": "Demo/LiveAgentLinkDemo.vrm",
      "name": "LiveAgentLink Demo",
      "modelFile": "Demo/LiveAgentLinkDemo.vrm",
      "motions": [],
      "performances": ["Performances/示例镜头.live3d.json"]
    }
  ]
}
```

内嵌 clip 只有加载 VRM 后才知道，因此后端 `motions` 不是完整动作白名单。前端把后端外部动作与 loader 返回的内嵌 clip 合并，AI 请求使用合并后的目录。

### 6.2 `.live3d.json`

```json
{
  "version": 1,
  "name": "右前推近与环绕",
  "summary": "8 秒舞蹈，先正面，再右前推近，最后回正",
  "duration": 8,
  "loop": false,
  "motion": "Dance",
  "camera": {
    "keys": [
      {
        "id": "key-1",
        "time": 0,
        "label": "正面全身",
        "azimuth": 0,
        "elevation": 8,
        "distance": 3.4,
        "target": [0, 1, 0],
        "fov": 35,
        "roll": 0,
        "transition": "smooth"
      }
    ]
  }
}
```

字段限制：

- `version` 当前固定为 1。
- `duration`：0.2～120 秒；关键帧 1～24 个。
- `time`：0～duration，排序并去重；首帧不足 0 时补默认正面。
- `azimuth`：角度，0 = 正前方，正值向右前方。
- `elevation`：-60～75 度。
- `distance`：0.6～12 米。
- `target`：有限三维坐标，单轴限制在合理人体范围内。
- `fov`：18～70 度；`roll`：-30～30 度。
- `transition`：`smooth / linear / cut`，描述从上一帧到当前帧的方式。
- `motion` 必须属于当前模型动作白名单；空串表示待机。

规范化函数必须处理非数值、NaN、Infinity、超长数组和缺失字段。AI 输出先在内存中完整通过校验，再一次性替换草稿。

## 7. 镜头采样与播放

### 7.1 坐标约定

- Three.js：Y 向上，模型正面朝 +Z，单位米。
- 默认目标点为人体胸口附近；正面相机位于 +Z。
- 根据 `azimuth / elevation / distance` 计算相机相对目标的球坐标位置。
- 每帧计算绝对位置、`lookAt`、FOV 和 roll，不在上一帧矩阵上累加。

### 7.2 插值

- 找到时间 `t` 前后两个关键帧。
- `linear` 使用线性比例；`smooth` 使用 smoothstep；`cut` 在到达当前关键帧时硬切。
- 向量 target 线性插值，其余标量按同一比例插值。
- 首帧前使用首帧，末帧后使用末帧。
- 播放结束、停止、切换模型和收到新模式时恢复默认正面镜头。

### 7.3 动作播放

- 使用 `AnimationMixer`，新表演开始前停止旧 action。
- 内嵌动画直接在当前 VRM scene 播放；VRMA 经 `createVRMAnimationClip` 重定向后播放。
- 每帧先更新 mixer，再更新 VRM，再应用绝对镜头，最后 render。
- 非循环表演结束发出本地 `ended`，直播窗口不伪造现有 Live2D `avatar-performance-finished` 回执。

### 7.4 VRM 许可校验

`@pixiv/three-vrm` 3.6 默认只接受 `https://vrm.dev/licenses/1.0/`，不是任意 HTTPS 地址都能加载。原创 Demo 使用该标准许可地址。首版遇到自定义 `licenseUrl` 的模型会明确报许可校验错误，不静默绕过；后续若增加“用户确认此自定义许可”入口，必须按模型记录授权，不能全局关闭校验。

`tools/live3d/validate_demo.ts` 使用项目实际的 `GLTFLoader + VRMLoaderPlugin` 做无窗口解析验证，但它不能替代客户端的 WebGL、透明背景和视觉验收。

## 8. AI 导演链路

Rust prompt 只让模型输出：`name / summary / duration / loop / motion / camera.keys`。用户描述和当前草稿进入 user 消息，动作目录是唯一可选动作来源。

安全边界：

1. API Key 仍在 Rust，模型目录和当前草稿限制长度。
2. AI 不直接写文件、不直接发直播事件。
3. 前端解析 JSON，校验动作白名单、镜头数量、时间和数值。
4. 成功结果显示摘要，用户点击“试播”或“保存”。
5. 失败保留当前草稿，错误可见，不用空动作假装成功。

首版不支持图片生成三维骨骼动作。图片或视频参考属于后续 L2 / L3，不在此命令中静默接受后再丢弃。

## 9. 原创 Demo 资产

为了在没有用户 VRM 的情况下验证真实 loader，提供：

- `tools/live3d/make_demo_vrm.py`：离线生成简单原创人形 GLB/VRM。
- `live3D/Demo/LiveAgentLinkDemo.vrm`：VRM 1.0 扩展、标准必需 humanoid 节点、基础材质、内嵌 `Idle` 与 `Dance`。
- `live3D/Demo/Performances/示例镜头.live3d.json`：可直接加载的镜头示例。

Demo 是简单几何人形，只证明 VRM 加载、骨骼动画、镜头和资源链路，不是现有 Live2D 角色的三维复刻。生成资产不依赖第三方角色素材。

## 10. 生命周期与性能验收

### 10.1 Tab 隔离

- Live3DPanel 使用 `v-if`，离开主 Tab 后卸载三维预览。
- Live2D 预览继续由现有可见性机制暂停；不能把 Live3D 状态写入 `linkageDraft`。
- 反复切换 Live3D / 其他 Tab 50 次，画布和事件监听数量不能持续增长。

### 10.2 直播模式隔离

- 选择 Live3D 模型或从其面板打开直播：保存 `active = true`，发 `avatar-render-mode = live3d`。
- 从 Live2D 选择皮肤或打开直播：调用 `activate_live2d`，发 `avatar-render-mode = live2d`。
- `AvatarWindow` 收到模式后先销毁旧渲染器，再加载新模式；加载失败也不能同时复活旧渲染器。
- 直播窗口关闭时销毁当前模式全部资源。

### 10.3 性能

- 默认 30 FPS、DPR ≤ 1.5，透明背景，无默认阴影和后处理。
- 隐藏标签不更新；过期模型加载立即释放。
- 检查 geometry / material / texture dispose 和 renderer dispose。
- 客户端实测主窗预览、直播窗、切换和关闭后的 CPU / GPU / 内存，不接受“理论上已释放”。

## 11. 测试与开发顺序

| 步骤 | 内容 | 验证 |
|---|---|---|
| T0 | 文档拆分、依赖和 Demo VRM | GLB/VRM 头与扩展有效，模型目录可扫描 |
| T1 | 纯数据层与 Rust 状态 | 镜头采样、AI 校验、路径越界和保存测试 |
| T2 | Live3DStage + 独立 Tab | 客户端加载 Demo，Idle / Dance 可播放 |
| T3 | 镜头编辑、AI 导演、保存读取 | 非法输入不改草稿，保存文件可重新加载 |
| T4 | 直播模式切换 | Live2D / Live3D 不串模型，旧渲染器停止并释放 |
| T5 | 回归 | 前端 build、全部测试、Rust fmt / clippy、客户端实际验收 |

纯前端测试至少覆盖：默认编排、关键帧排序与钳制、smooth / linear / cut、首尾采样、非法 AI JSON、未知动作、非有限数和性能文件 round-trip。

Rust 测试至少覆盖：模型扫描、合法 ID、拒绝 `..` / 绝对路径、保存名称和 `.live3d.json` 基本结构。

## 12. POC 完成定义

只有以下项目全部实际通过，才可称为 POC 完成：

1. 独立 Live3D Tab 与 Live2D 功能和状态隔离。
2. 真实 VRM loader 加载 Demo，能播待机和舞蹈。
3. 至少 6 个真实三维镜头预设，可编辑、试播、保存和重新读取。
4. AI 导演能生成合法草稿；失败路径可见且不破坏当前数据。
5. 同一表演数据能发送到现有直播窗口，结束回正。
6. Live2D / Live3D 直播模式互斥，Tab 隐藏和组件卸载停止渲染。
7. 前端构建、自动测试和 Rust 静态检查通过；实际客户端透明渲染与切换已验证。

若 Release 编译或客户端环境仍阻塞，必须明确列为未验收，不能用构建成功或浏览器截图替代。
