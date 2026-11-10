# Live2D 动作生成管线：知识、构想与工具开发文档

> 起点：想给鲸鱼娘皮套做连续舞蹈动作（如"卡莎神之8秒"这类时效性 meme），评估出 **B 方案（视频动捕 → 烘焙 motion3.json）** 为主线。
> 本文汇总这段讨论沉淀的知识、方案对比、管线设计与工具包开发计划。

---

## 0. 背景与目标

- **目标**：让 DeepSeek 鲸鱼娘（大肥鱼）皮套窗口能跳整支舞蹈（首支目标：约 8 秒的网红舞）。
- **为什么值得做**：meme 热点窗口只有一两周，手 K 帧（数天/支）追不上热点；管线跑一遍只要几分钟，适合整活量产。
- **约束**：不改模型本体（moc3），主软件零改动；产出物就是标准的 `.motion3.json`，丢进 `Animation/` 即被现有软件识别。

---

## 1. 核心知识储备

### 1.1 模型文件分层（以 `live2D/DeepSeek鲸鱼娘/DeepSeek/` 为例）

| 文件 | 内容 | 可读性 |
|---|---|---|
| `大肥鱼.model3.json` | 入口清单：指向 moc3/贴图/物理/cdi3 + 眨眼分组 | 纯文本 |
| `大肥鱼.cdi3.json` | DisplayInfo：**509 个参数的展示名/分组/Id 花名册** | 纯文本（映射配置的数据源） |
| `大肥鱼.moc3` | 模型本体**二进制**（Cubism 5，文件头 `MOC3\x05`） | 需 Cubism Core / Viewer |
| `大肥鱼.physics3.json` | 物理（弹簧）设置，运行时叠加在参数之上 | 纯文本 |
| `大肥鱼.vtube.json` | VTube Studio 配置（热键等），本软件不读 | 纯文本 |

实测数据（`tools` 探针 / Cubism Core 5.1）：

- 参数 **509** 个（cdi3 花名册与 Core 读数一致）——运行时**唯一**外部控制入口；
- 部件（Parts）**147/148** 个 —— 逻辑分组；
- drawable **715** 个 —— 实际绘制单元（artmesh），只在 moc3 里，任何 JSON 均无清单；
- 画布 3749×7697 逻辑单位，贴图 5 张 4096px。

### 1.2 接骨 vs 动作/表情 vs 播放（关键概念）

```
接骨/绑定(rigging)  →  建参数、挂变形器、逐参数画 keyform 原画  →  烙进 moc3（二进制）
动作/表情           →  "演奏谱"：某毫秒某参数=某值                →  motion3.json / exp3.json（纯文本）
播放               →  插值出参数值 → 按 keyform 变形出顶点 → 绘制   →  Cubism Core 实时计算
```

- 动作/表情是 **JSON 驱动的，但驱动的不是画，而是 moc3 里的骨骼（参数）**；
- 写不存在的参数 ID → 静默无效（Core 报 InvalidParameter/忽略）——买别家模型的 motion 直接套用常"没反应"，原因在此；
- **边界**：参数只能在你画过的 keyform 之间插值。动作到没画过的区间 = 穿帮/糊。补救只能回 Cubism Editor 建模区补画 keyform（本模型 509 参数/715 artmesh 远超 FREE 上限，**必须 PRO**）。调映射时刻意避开未画区间是省钱活路。

### 1.3 motion3.json 格式要点（烘焙器的输出规范）

```json
{
  "Version": 3,
  "Meta": {
    "Duration": 8.0, "Fps": 60.0, "Loop": false,
    "AreBeziersRestricted": false,
    "CurveCount": N, "TotalSegmentCount": M, "TotalPointCount": K
  },
  "Curves": [
    {
      "Target": "Parameter",
      "Id": "ParamAngleX",
      "Segments": [0, 0, 1, t1, v1, t1, v1, t2, v2, t2, v2, ...]
    }
  ]
}
```

- `Segments` 编码：首段恒为 `[0, t0, v0]`；之后每段开头一个类型号——**0=线性(2点)、1=贝塞尔(4点)、2=阶梯(1点)、3=反阶梯(1点)**；
- 管线 v1 全用**线性段 + 60fps 逐帧点**即可（平滑交给滤波），`TotalSegmentCount/TotalPointCount` 按段数如实填；
- `Loop: true` = 循环动作（待机类），`false` = 播完回弹（点击触发类，软件语义匹配）；
- 参考样板：`Animation/IDLE.motion3.json`。

### 1.4 exp3.json 格式（表情，手搓/转换都容易）

```json
{ "Type": "Live2D Expression",
  "Parameters": [ { "Id": "ParamCheek", "Value": 1.0, "Blend": "Add" } ] }
```

- `Blend`：`Add` / `Multiply` / `Overwrite`；
- 参数 Id 从 cdi3.json 抄；进阶玩法：把短 motion3.json 转单帧 exp3.json 当表情。

### 1.5 本软件侧的接入点（已有的"接口"）

- 扫描：模型目录下 **2 层子目录以内**的 `*.motion3.json` / `*.exp3.json`（`src-tauri/src/live2d.rs`）；
- 命名：**文件名去后缀 = 按钮名**；同名文件互相覆盖（按路径排序留后者）；
- 生效：主窗口 Live2D 页「重新扫描」→ 重新加载皮肤（清单在加载时注入）；
- 播放：皮套窗口 `startMotion(group, 0, FORCE)`——**8 秒长动作无需任何播放器改动**；表情可绑定 AI 回复/进场/礼物/点赞事件。

### 1.6 "AI"在本管线中的含义

不是大模型直接生成动作，而是 **BlazePose 姿态估计神经网络**（MediaPipe 内置）从视频逐帧提取人体骨架，再经规则映射 + 滤波烘焙成动作文件。text→3D 舞蹈骨骼的生成式 AI 虽已存在，但"3D 骨骼→本模型自定义参数"的映射仍要自己写，与本文方案殊途同归。

---

## 2. 方案选型

| 维度 | A. 手 K 帧（Cubism PRO） | **B. 视频动捕管线（选定）** | C. 买现成 motion 重定向 |
|---|---|---|---|
| 成本 | PRO 订阅/42天试用 | 开源库 + 自写代码，零授权 | ¥100~500/支 |
| 8 秒舞蹈耗时 | 数天起 | 跑一遍几分钟 + 映射调参 | 调试一整天且常静默丢参数 |
| 质量天花板 | 高（逐帧打磨） | 中（meme 级，细节平淡） | 取决于原动作 |
| 批量/时效 | 差 | ✅ 换视频重跑，追热点 | 一般 |
| 修单帧 | 强 | 弱（改配置整体重烘） | — |
| 改模型本体 | ✅ | ❌ | ❌ |

**结论：B 为主线；A 为精修接力**。关键协同：PRO 能把现成 `motion3.json` 导进动画工程续修后重导——管线出草稿、PRO 修关键段落（工作量从 100% 降到 ~20%）。只做 meme 的话 B 已够用。

---

## 3. 工具生态调研（避免重复造轮子）

- **Cubism Editor 的 AI**：5.0 面部动作半自动生成 + MotionSync 语音口型；5.1 AI 变形器自动生成（建模侧）；5.2 动画 IK。**无"视频→身体动作"生成**。
- **Cubism Editor PRO/FREE**：FREE 限制参数 30 / artmesh 100 / deformer 50 —— 本模型超出，FREE 连保存都不能；本模型的一切建模侧修改必须 PRO。
- **External Application Integration API**（Cubism 5 官方，`文件→外部应用集成设置` 启动，WebSocket+JSON，VTS 同款）：
  - 能做：枚举参数元数据（Id/上下限/keyform）、**实时读写参数值**（含动画工程模型轨道）、监听 moc3/motion 导出事件、发日志；
  - **不能做**：打关键帧、操作时间轴、触发导出、点界面 → 不能自动创作动作；
  - 对我们的用途：辅助调参（精确读参数范围、实时摆姿势截图）。
- **社区 MCP**：glama 上有包该 API 的 MCP（能力同上）；J621111/live2d-automation 是"单图生成模型" PoC（产出 mock，GUI 自动化，不可用）；Open LLM VTuber 的 Cubism MCP 是运行态触发，非创作。**结论：没有现成可用的"编辑器自动做动作"方案。**

参考链接见文末。

---

## 4. 管线设计（B 方案详细）

### 4.1 总流程

```
视频 mp4
  │  ① extract    MediaPipe BlazePose（神经网络姿态估计，CPU 可跑）
  ▼                输出 landmarks.jsonl：每帧 33 个人体关键点(归一化坐标+可见度)
每帧骨架
  │  ② map        规则映射（配置驱动，核心工作量★）
  ▼                输出 channels.json：每个目标参数一条时间序列
参数时间序列
  │  ③ filter     One Euro Filter 去抖；头发/裙摆/尾巴用弹簧-阻尼做惯性
  ▼
平滑曲线
  │  ④ bake       钳制到 cdi3 范围 → 60fps 线性段 → motion3.json
  ▼
live2D/<模型>/Animation/<名字>.motion3.json → 重新扫描 → 播放
```

### 4.2 模块职责

| 模块 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `extract` | 视频文件 | `landmarks.jsonl` | 逐帧骨架；可选 Face Landmarker 顺带输出 52 维表情混合形 |
| `map` | landmarks + 映射配置 | `channels.json` | 纯函数，可单测 |
| `filter` | channels | channels | One Euro（僵/飘手感调这里）；惯性通道走弹簧模型 |
| `bake` | channels + cdi3 范围 | `*.motion3.json` | 按 §1.3 规范生成 |
| `probe` | moc3/cdi3 | 参数清单 | 探针：dump 参数 Id/上下限，映射配置的生成依据 |

### 4.3 映射规则 v1（鲸鱼娘）

| 源（骨架） | 目标参数 | 说明 |
|---|---|---|
| 双肩连线倾角 | `ParamAngleZ` 系 | 身体侧倾 |
| 肩-髋连线俯仰 + 髋部纵向位移 | `ParamAngleY` / Lean 系 | 弯腰/起身 |
| 鼻尖-双肩中心偏移、肩宽变化 | `ParamAngleX` 系 | 转身近似 |
| 髋部中心位移 | 身体位置系参数 | 左右/上下位移 |
| 肩→肘→腕向量角度 | 左/右臂 Z、袖子系 | 手臂挥舞 |
| 髋部速度/加速度 | 头发 X/Y 系、裙摆系、尾巴 | 弹簧-阻尼惯性，不用直接测量 |
| 腕部速度 | 前发系 | 近身遮挡时的头发反应 |
| （可选）Face blendshapes | 眨眼/张嘴/挑眉 | 避免跳舞时脸是死的 |

### 4.4 预览闭环（调参的主战场）

烘焙 → 覆盖到 `Animation/` → 主窗口「重新扫描」→ 重新加载皮肤 → 点按钮看效果。
要求：每次迭代全自动化（命令一键完成 ②③④ + 触发重扫），否则调不动。

### 4.5 风险与预期管理

- 姿态估计在**快速动作/遮挡/画面裁切**下会抖会丢——选源视频时人物越全身、背景越干净越好；滤波救一部分；
- Live2D 是 2.5D，腿部动作表现不出来（鲸鱼娘裙子+大尾巴正好遮丑）；
- "像 meme" ≠ "像人跳"：首版目标是"节奏对、摇摆对、头发裙摆有惯性"，不追求逐帧还原；
- 版权：复刻他人舞蹈动作做个人娱乐向内容一般没问题，商用需注意原舞蹈的著作权归属。

---

## 5. 工具包形态：独立工具包 + 按需安装（仓库集成方案）

**诉求**：解耦开发（不进主 app 依赖、不污染发布产物），但不远离本体（同仓同版本节奏）。

### 5.1 推荐结构（pnpm workspace）

```
LiveAgentLink/
├── package.json              # 主 app（不引用工具包）
├── pnpm-workspace.yaml       # 增加 packages: ["tools/*"]
├── tools/
│   └── live2d-motion/        # 独立 package，按需安装
│       ├── package.json      # 自己的名字/依赖/scripts，private
│       ├── src/
│       │   ├── cli.ts        # extract / map / filter / bake / pipeline 子命令
│       │   ├── extract.ts    # MediaPipe Pose(+Face) Landmarker 封装
│       │   ├── map.ts        # 映射引擎（读 mapping/*.json 配置）
│       │   ├── filter.ts     # One Euro + 弹簧-阻尼
│       │   ├── bake.ts       # motion3.json 烘焙器
│       │   └── probe.ts      # moc3/cdi3 参数探针
│       ├── mapping/
│       │   └── whale.json    # 鲸鱼娘的参数映射配置（cdi3 自动生成 + 人工调权）
│       └── README.md         # 安装/使用说明
```

### 5.2 关键决策

- **同仓不同依赖**：`tools/*` 加入 workspace，但主 app `package.json` 不依赖它 → 主构建产物零增重、零风险；装不装工具不影响本体开发。
- **按需安装**：`pnpm -C tools/live2d-motion install`（或 `pnpm --filter live2d-motion... i`）；CI/发布流程完全不碰它。
- **技术栈选 Node/TS**：与本体同生态（tsx 直接跑 TS，免编译）；`@mediapipe/tasks-vision` WASM 版在 Node 18+ 可跑（需少量 fetch/Blob polyfill）；extractor 抽象成接口，将来如需 mmpose 等 Python 系模型可平替。
  - 备选：Python（mediapipe+opencv 更省事），代价是仓库引入第二语言与 venv 管理；作为 B 计划保留。
- **产物即接口**：工具只往 `live2D/<模型>/Animation/` 写文件，与主软件零耦合；主软件侧的"扫描/注入/播放"逻辑保持现状。
- **版本管理**：不发布 npm，随仓库走；`mapping/whale.json` 与模型目录同名约定，换模型=加一份配置。

### 5.3 CLI 设计（草案）

```bash
# 一次性装依赖（仅开发机）
pnpm -C tools/live2d-motion install

# 探针：导出模型参数清单（生成映射配置的依据）
pnpm -C tools/live2d-motion probe --model "live2D/DeepSeek鲸鱼娘/DeepSeek/大肥鱼"

# 全流程一键（调参迭代的主命令）
pnpm -C tools/live2d-motion pipeline --video dance.mp4 --name 神之8秒 \
  --model "live2D/DeepSeek鲸鱼娘/DeepSeek/大肥鱼" --mapping mapping/whale.json
# → 直接写入 .../Animation/神之8秒.motion3.json

# 分步（排查某环节时用）
... extract --video dance.mp4
... map --landmarks landmarks.jsonl --mapping mapping/whale.json
... bake --channels channels.json --model <dir> --name 神之8秒
```

---

## 6. 里程碑

| 里程碑 | 内容 | 验收 |
|---|---|---|
| M0 | workspace 骨架 + probe 探针 + bake 烘焙器 | 能用现有 IDLE 曲线 round-trip：解析→重烘→软件里播放无差异 |
| M1 | extract 跑通 + 最小映射（AngleXYZ+Lean+双臂，~15 参数） | 任意视频能出"摇头摆身挥臂"的 motion3.json |
| M2 | 全量身体映射 + 头发/裙摆/尾巴弹簧惯性 + 脸部 blendshape | 神之8秒全量烘焙第一版 |
| M3 | 调参迭代（滤波/权重/区间避坑） | 节奏对、摇摆对、无穿帮，meme 级观感 |
| M4（可选） | PRO 接力精修工作流文档 | 草稿导 PRO 修关键帧的 SOP |

预计 M0~M1 一天内，M2~M3 是主要不确定区间（取决于源视频质量和调参轮数）。

---

## 7. 待办 / 开放问题

- [ ] 用户提供源视频（mp4，清晰、全身、背景干净优先）
- [ ] 确认舞蹈动作的版权边界（个人娱乐 vs 商用）
- [ ] `pnpm-workspace.yaml` 增加 `packages: ["tools/*"]` 后验证主仓 `pnpm i` 行为（workspace 聚合安装是否符合"按需"预期，必要时配合 `--filter` 约定写进 README）
- [ ] 鲸鱼娘哪些参数区间"没画过 keyform"——需要 Viewer 里拖一遍出"安全区清单"，写进 mapping 配置
- [ ] 惯性参数的弹簧系数与 physics3.json 自带物理是否叠加打架（必要时烘焙时把对应物理输入置零/或直接用物理不烘）

---

## 8. 参考链接

- [Moebytes/live2d-renderer](https://github.com/Moebytes/live2d-renderer)（本软件现渲染栈；含框架源码，motion 解析可参考）
- [Live2D Cubism Editor PRO/FREE 功能对比](https://www.live2d.com/cubism/comparison/)
- [Cubism Editor 5.1 新功能（AI 变形器生成）](https://docs.live2d.com/zh-CHS/cubism-editor-manual/new-function5-1/)
- [Cubism Editor 外部应用集成 API](https://docs.live2d.com/en/cubism-editor-manual/external-application-integration-api/) / [功能清单](https://docs.live2d.com/en/cubism-editor-manual/external-application-integration-api-list/)
- [MediaPipe Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker)（姿态估计）
- MediaPipe Face Landmarker（52 维表情混合形）
- 仓库内：`docs/live2d修复.md`（遮罩问题排障）、`docs/排查记录.md` 第十六节（渲染栈迁移）
