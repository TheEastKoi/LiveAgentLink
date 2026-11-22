# AI 拟人驱动与直播互动特效 —— 开发技术方案

> 状态：待评审，未实施
>
> 上游文档：[直播互动特效插件计划.md](./直播互动特效插件计划.md)、[AI回复重构技术方案.md](./AI回复重构技术方案.md)
>
> 本文档是后续新分支开发的依据。方案确认前不改业务代码、不创建开发分支。

## 0. 本文档对原计划的调整

1. **不新增「互动特效」Tab。** 所有 AI 拟人设置、触发器、表演编排和演示入口，直接做进现有 `Live2D → 直播互动` 第二个页签。
2. **AI 拟人不等于选择预设表情。** `.exp3.json` 与 `.motion3.json` 继续负责特殊表情和大幅动作；眼神、眉毛、嘴形、头部姿态、眨眼和呼吸由新的本地微表情控制器驱动。
3. **不让大模型逐帧写 Live2D 参数。** AI 每条回复只生成一次语义表演意图，本地控制器完成 30fps 连续动画。
4. **张嘴幅度仍由真实音频驱动。** 沿用 TTS 播放链路的 RMS 口型；AI 只影响微笑、嘴角下沉等 `MouthForm` 类参数，不与音频争抢 `ParamMouthOpenY`。
5. **先做微表情底座，再做互动插件编排。** 先验证“角色能自然地动起来”，避免把插件系统、回复队列和渲染器同时改到难以排查。

## 1. 目标与边界

### 1.1 目标效果

- AI 说开心的话时，角色嘴角上扬、眼神活跃，并在合适的位置轻轻点头。
- AI 安慰观众时，角色动作收敛、视线稍低、眉毛和头部姿态与语气一致。
- 等待 AI、没有回复或直播安静时，角色仍有轻微的眨眼、扫视、呼吸和头部漂移，不僵住。
- 同一个语义表演能在不同皮肤上运行；皮肤缺少某个参数时只禁用对应能力，不影响其他通道。
- 主窗口预览和皮套窗口使用同一套控制器与表演协议。
- 礼物、弹幕等互动可以编排“语音 + 微表情 + 预设动作 + 字幕 + 限时特效”。

### 1.2 不做的内容

- 不接入摄像头、人脸识别或真人面部追踪；未来若增加面捕，它只是另一个输入源，不改变本文的表演协议。
- 不让 AI 直接生成每帧参数，不在渲染循环里调用 LLM、Tauri command 或跨窗口事件。
- 不用 AI 生成嘴部开合波形，不做“看着像在说话”的假口型。
- 不删除现有预设表情、动作和皮肤白名单能力。
- 不新增第三个 Live2D 页签，不把配置入口散落到其他页面。
- 不让演示或模拟事件发送真实公屏。
- 不改变“辅助真人主播、不做无人直播”的产品边界。

## 2. 现状代码事实与可复用能力

| 现有能力 | 代码事实 | 本次改造含义 |
| --- | --- | --- |
| AI 表演协议 | `src-tauri/src/reply_queue.rs` 的 `Performance` 目前只有 `emotion/expression/motion/intensity` | 向后兼容地增加可选语义微表演字段 |
| 情绪枚举 | `src-tauri/src/interaction.rs` 已有 `neutral/gentle/happy/excited/moved/surprised/calm` | 首版复用，不另建一套 AI 情绪词表 |
| 生成与校验 | `src-tauri/src/lib.rs` 负责 Prompt、结构化输出和白名单校验 | 增加语义字段枚举、数量、范围校验；正文解析失败策略不变 |
| 表演分发 | `assistant-performance` 已按 `taskId` 进入 `src/avatar/link.ts` | 新微表演随同一任务分发，不创建旁路 |
| 表演回执 | `link.ts` 与 `AvatarPlayback` 已处理动作/表情 started/ended/超时 | 微表演需要明确完成语义，不能收到事件就算完成 |
| TTS 口型 | `src/speech.ts` 从实际播放波形计算 RMS；`AvatarWindow.vue` 写 `ParamMouthOpenY` | 保留为最高优先级语音口型输入 |
| 语音时间信息 | `SpeechQueue` 当前有 item start/end、mouth 回调，没有播放进度 | 为语义节拍增加低频进度通知，不逐帧跨窗口发送 |
| 预设动作/表情 | `src/avatar/playback.ts` 负责播放、自动恢复和结束通知 | 继续作为“大表演”层，与微表情分通道仲裁 |
| 模型参数访问 | `AvatarLive2DModel` 可写参数；`AvatarWindow.vue` 已能读取 Core 参数 id/min | 扩展为完整参数能力扫描与每皮肤映射 |
| 双窗口渲染 | `AvatarWindow.vue` 与 `StagePreview.vue` 各自持有真实模型和 `AvatarPlayback` | 每个渲染实例持有自己的微表情控制器，共享事件和配置 |
| 配置入口 | `src/App.vue` 的第二个页签已有 AI 联动和玩法区域 | 在原页签内重排与扩展，不新增页签 |
| 统一回复队列 | 字幕、TTS、Live2D、公屏已按 taskId 分发和回执 | 插件语音与观众输出继续复用，不直接新建语音旁路 |

## 3. 总体架构

```text
直播事件 / 主播输入 / AI 回复
        ↓
ReplyQueue 与 Performance 生成器
        ↓ 每条任务一次：emotion + intensity + acting + expression/motion
assistant-performance { taskId, performance }
        ↓
主窗口表演协调
        ├─ 预设表情/动作 → AvatarPlayback
        └─ 语义微表演 → AvatarActingController（每个渲染窗口一份）
                             ├─ 情绪基线 Mood Baseline
                             ├─ 语义动作 Acting Beats
                             ├─ 待机生命感 Idle Life
                             ├─ 通道仲裁 Channel Arbitration
                             └─ 皮肤参数适配 Parameter Adapter
                                      ↓ 30fps，本地计算
                             Cubism 参数 → 模型更新 → draw

SpeechQueue 实际音频
        ├─ RMS → ParamMouthOpenY
        └─ started/progress/ended → ActingController 的节拍时钟
```

核心原则：

- **AI 是导演，不是逐帧动画师。**
- **本地程序负责连续性，AI 只负责语义。**
- **预览和直播窗口可以各自渲染，但观众输出只能在主窗口发生一次。**
- **参数计算不进入 Vue 响应式系统，避免每帧触发组件更新。**

## 4. AI 语义表演协议

### 4.1 数据结构

在现有 `Performance` 上增加可选 `acting`，旧任务和旧配置不需要迁移正文：

```rust
struct Performance {
    emotion: String,
    expression: Option<String>,
    motion: Option<String>,
    intensity: f64,
    acting: Option<ActingPlan>,       // serde default，可选
}

struct ActingPlan {
    gaze: GazeIntent,
    gesture: GestureIntent,
    beats: Vec<ActingBeat>,
}

enum GazeIntent {
    Audience,     // 看向观众，映射为居中略向下或按皮肤配置
    Center,
    Left,
    Right,
    Up,
    Down,
    Away,         // 短暂移开视线，之后自动回归
}

enum GestureIntent {
    None,
    Nod,
    Shake,
    TiltLeft,
    TiltRight,
    LowerHead,
    LookThinking,
}

struct ActingBeat {
    at: f64,             // 0~1：相对本次语音实际时长的位置
    action: BeatAction,
    strength: f64,       // 0~1
}

enum BeatAction {
    Nod,
    GlanceLeft,
    GlanceRight,
    Blink,
    Emphasize,           // 眉毛、眼神和头部的小幅同步强调
}
```

约束：

- `beats` 最多 8 个；`at` 收敛到 0~1，`strength` 收敛到 0~1。
- 相邻节拍实际间隔小于 200ms 时合并或跳过低优先级节拍。
- AI 只能填写上述语义枚举，不能填写 Cubism 参数名、min/max 或任意脚本。
- `expression` 和 `motion` 原有白名单逻辑保持不变。
- `acting` 非法时只丢弃微表演，保留合法正文及合法预设动作。
- AI 没返回 `acting` 时使用当前情绪基线和本地待机行为，不随机补一个“大动作”。
- 首版复用现有七种 emotion；`LookThinking` 等属于行为，不通过扩张情绪枚举来伪装。

示例：

```json
{
  "text": "这个主意太棒啦，我们可以试试看！",
  "emotion": "happy",
  "intensity": 0.65,
  "expression": "",
  "motion": "",
  "acting": {
    "gaze": "audience",
    "gesture": "nod",
    "beats": [
      { "at": 0.55, "action": "emphasize", "strength": 0.45 }
    ]
  }
}
```

### 4.2 Prompt 与生成约束

- 在现有 JSON 契约上增加 `acting` 说明，不要求模型解释参数或动画数学细节。
- Prompt 强调“少而自然”：大多数回复 `gesture=none`、0~2 个 beats 即可。
- 严肃、安慰或平静内容默认减少头部动作和扫视幅度。
- `performance_only` 主播模式同样支持 `acting`，且正文不可变原则不变。
- AI 请求仍一条任务一次；生成慢时不阻塞本地待机动画。

## 5. 本地微表情控制器

建议新增独立模块，逻辑上不依赖 Vue 组件：

```text
src/avatar/acting/
  types.ts                 语义类型、归一化通道值、配置类型
  emotions.ts              七类情绪 → 通道基线
  gestures.ts              nod/shake/glance 等语义动作曲线
  idle.ts                  眨眼、扫视、呼吸、头部微漂移
  parameters.ts            参数扫描、每皮肤映射、范围换算
  AvatarActingController.ts 状态机、仲裁、平滑、更新与清理
```

### 5.1 控制器职责

```ts
interface ActingFrameInput {
  nowMs: number;
  speech: "idle" | "speaking" | "singing";
  speechProgress?: number; // 0~1，仅当前 taskId 有效
}

interface AvatarActingController {
  setModel(model: AvatarLive2DModel, profile: ActingModelProfile): void;
  applyPlan(taskId: string, plan: ActingPlan, emotion: string, intensity: number): void;
  setSpeechState(taskId: string | null, state: "idle" | "speaking" | "singing", progress?: number): void;
  update(input: ActingFrameInput): void;
  reset(): void;
  dispose(): void;
}
```

内部状态分四层：

1. **情绪基线**：由 emotion + intensity 得出嘴角、眉毛、眼睑、头部等目标值。
2. **语义动作**：一次性点头、摇头、思考、瞥视及语音节拍。
3. **待机生命感**：随机眨眼、短扫视、呼吸和微弱重心变化。
4. **实际输出**：每层经过通道仲裁后，做范围钳制和平滑，写入 Cubism。

### 5.2 情绪基线

首版只定义少量可解释映射，避免堆积难调的魔法数字。例如：

| emotion | 嘴角/眉毛 | 眼部 | 头部与节奏 |
| --- | --- | --- | --- |
| neutral | 接近中立 | 正常眨眼和注视 | 小幅漂移 |
| gentle | 轻微嘴角上扬、眉毛放松 | 眼睑略收敛 | 动作慢、幅度小 |
| happy | 嘴角上扬、眉形放松 | 眼神略活跃 | 可接受小幅点头 |
| excited | 更明显的嘴角和眉毛抬升 | 睁眼略大、扫视略快 | 能量高但限制最大幅度 |
| moved | 温和嘴角、眉毛轻抬 | 眨眼略慢 | 头部稍前倾或轻点 |
| surprised | 眉毛抬升 | 睁眼、短暂停顿 | 先轻微后仰再回中立 |
| calm | 接近中立 | 眨眼与扫视放慢 | 漂移和呼吸幅度降低 |

所有目标值必须乘以皮肤映射倍率和用户总强度，不能只按标准参数硬编码。

### 5.3 语义动作与待机行为

- 点头、摇头、歪头使用短时脉冲曲线或阻尼弹簧，不用永久循环的正弦摆动。
- 扫视先快后慢，停留片刻后回归注视目标；避免眼球每帧随机跳动。
- 眨眼使用随机间隔，并限制最小间隔；说话、惊讶和专注可改变频率。
- 头部待机漂移采用低频、可复现种子的平滑噪声，避免肉眼可见的固定周期。
- 情绪在任务结束后保持短时间，再平滑回归中立，不能一帧复位。
- AI 暂无新计划时，待机层继续运行；AI 失败不能导致角色冻结。

### 5.4 语音节拍时钟

`SpeechQueue` 在音频解码后已经知道 `audioBuffer.duration`，据此增加：

- `onItemStart(taskId, text, durationMs)`；
- `onItemProgress(taskId, progress)`，限制在约 10Hz；
- `onItemEnd(taskId, ok, error)` 继续作为结束信号。

规则：

- `acting.beats[].at` 乘实际音频时长得到执行时间，不使用估算文本时长。
- 没有 TTS 的表演使用本地固定展示时长，建议 4 秒。
- 当前任务被停止、取消或过期时，立即失效其未执行节拍。
- 进度事件只用于低频同步；每帧插值由渲染窗口本地完成。
- 主窗口只播放一次音频，皮套窗口只接收状态，不各自入队或发声。

## 6. 皮肤参数适配

### 6.1 标准通道

| 语义通道 | 首选参数 | 其他候选/说明 |
| --- | --- | --- |
| mouthForm | `ParamMouthForm` | 微笑与嘴角下沉；不是 mouthOpen |
| gazeX/Y | `ParamEyeBallX/Y` | 眼球注视和扫视 |
| eyeOpenL/R | `ParamEyeLOpen/ROpen` | 眨眼、睁眼程度 |
| browY_L/R | `ParamBrowLY/RY` | 眉毛上下 |
| browAngle_L/R | `ParamBrowLAngle/RAngle` | 皱眉、舒缓 |
| browForm_L/R | `ParamBrowLForm/RForm` | 眉形 |
| headYaw | `ParamAngleX` | 左右转头 |
| headPitch | `ParamAngleY` | 点头、低头、仰头 |
| headRoll | `ParamAngleZ` | 歪头 |
| bodyYaw/Roll | `ParamBodyAngleX/Z` | 小幅身体随动 |
| breath | `ParamBreath` | 呼吸 |

### 6.2 参数扫描与映射

模型加载后读取 Core 参数的：

```text
id / minimumValue / maximumValue / defaultValue
```

每个皮肤生成 `ActingModelProfile`：

```ts
interface ActingParameterBinding {
  parameterId: string;
  min: number;
  max: number;
  defaultValue: number;
  scale: number;                 // 皮肤幅度修正
  mode: "override" | "additive";
}

interface ActingModelProfile {
  modelId: string;
  bindings: Partial<Record<ActingChannel, ActingParameterBinding>>;
}
```

规则：

- 标准 id 自动匹配；非标准命名允许在第二个页签的高级设置中手动绑定。
- 每皮肤配置独立保存，不能因换肤把旧皮肤参数 id 套用过来。
- `override` 用于嘴形、眉毛等明确目标；`additive` 用于叠加在动作/物理结果上的小幅头部和眼部行为。
- 所有最终值按模型真实 min/max 钳制；缺参数、非法值和 NaN 一律跳过。
- AI Prompt 不接收原始参数表，也不因某皮肤缺参数而改变回复正文。

## 7. 渲染注入顺序与通道仲裁

### 7.1 注入顺序

上游渲染器一帧内会依次执行 motion、expression、drag、eyeBlink、physics、pose，然后更新模型并 draw。

因此微表情不能简单地只在当前 `baseUpdate()` 前写一次参数，否则可能被后续 motion/expression 覆盖。实现时应提供明确钩子：

```text
motion / expression / physics / pose 求值
        ↓
读取当前参数（additive 通道需要）
        ↓
ActingController.update + TTS mouth 写入
        ↓
Cubism model.update / draw
```

`AvatarWindow.vue` 和 `StagePreview.vue` 必须使用同一注入语义。换模型、销毁画布和停止渲染时同步 dispose 控制器。

### 7.2 仲裁优先级

优先级按“通道”判断，不是整个角色一刀切：

1. 演唱口型；
2. TTS RMS 口型；
3. 主播手动控制；
4. 大幅 motion / 特殊 expression；
5. AI 微表演；
6. 本地待机生命感。

具体规则：

- `ParamMouthOpenY` 只归演唱/TTS/手动预览口型控制，AI acting 永远不写。
- motion 正在明显控制头部时，微表演头部通道降低幅度或暂停；其他不冲突通道可继续。
- expression 控制眉毛/嘴形时，微表演按 additive 或屏蔽规则处理，不做无条件覆盖。
- 唱歌期间禁止身体大动作和语义头部节拍，只保留配置允许的轻微生命感。
- 手动重置、换肤、停止当前任务时，取消对应计时器和节拍，不能遗留到下一任务。

## 8. 第二个「直播互动」页签改造

只修改现有 `src/App.vue` 中 `live2dSection !== "skin"` 对应区域，不新增 `live2dSection` 选项。

建议页面结构：

### 8.1 AI 拟人驱动

- 总开关：默认关闭，首次由主播明确启用。
- 总强度：0~100%，默认中低强度。
- 独立通道：眨眼、视线、眉毛、嘴形、头部、身体、呼吸。
- 待机生命感开关；关闭 AI 时也可单独使用本地生命感。
- 演示：中立、温柔、开心、兴奋、感动、惊讶、平静；点头、摇头、思考、瞥视。
- 当前皮肤能力状态：已支持通道、缺失通道、手动参数映射入口。

现有“说话时同步口型”保留，开关移到面板标题右侧。机械调度映射行已下线：页面固定为 AI 全托管，不再提供按事件逐项配表情的入口。`dispatchMode` 字段仍保留在配置中以兼容历史数据，但 UI 不再暴露，读取时一律按 `ai` 处理。

### 8.2 互动表演编排

在同一页签下方增加配置区，实际落地为「行为插件」工位：

- 左侧固定六个分类：礼物、弹幕关键词、观众进场、新增关注、弹幕点歌、定时，带条数角标。
- 右侧是当前分类的条目列表；点条目整行展开编排，同一时间只展开一条。
- 每条触发器可编排多个步骤：表演（情绪/表情/动作/强度/acting/播报文本）、粒子、字幕、点歌（可指定听原唱或让 AI 唱）。
- 每个触发器有独立冷却、启用开关与「模拟」按钮；删除需二次确认。
- 触发器配置支持导出/导入 JSON。
- 首批礼物竖切通过「+ 礼物」新建：礼物名/冷却 → 表演 + 粒子 + 字幕 + 语音，不再有独立的「礼物表演」卡片。
- 触发器复用现有事件采集、去重和限流思路；真实事件受全局总开关控制。
- 演示只驱动本地预览/皮套与队列演练，不公屏发送。

### 8.3 现有玩法

「AI 互动剧场」「你画我猜」已整体下线（前端组件、样式、`api.ts` 与 Rust `games.rs` 及其命令均已删除），页签内不再保留该区域。

## 9. 后续互动插件运行时

微表情底座验收后，再把行为抽象为插件能力，而不是让各插件直接操作渲染对象：

```ts
interface PluginContext {
  perform(input: {
    text?: string;
    acting?: ActingPlan;
    expression?: string;
    motion?: string;
    outputs: OutputPolicy;
  }): Promise<{ taskId: string }>;

  burst(input: { effect: string; durationMs: number }): Promise<void>;
  subtitle(text: string): Promise<void>;
}
```

约束：

- `perform` 必须进入统一回复队列，使文本、TTS 和 avatar 使用同一 taskId。
- 插件不得直接调用 `SpeechQueue.enqueue`、`bridge.enqueue` 或各自 emit 一套观众输出。
- 粒子爆发采用独立轻量事件，主预览和皮套窗口各自管理 canvas 生命周期；不得为了临时特效永久修改装扮图层。
- 行为插件有启用状态、触发条件、冷却和演示入口。
- 现有五个显示插件的迁移放在运行时稳定之后，不与第一阶段捆绑。

## 10. 配置与兼容

### 10.1 全局联动配置

在 `Live2dLinkage` 增加可选 `acting`：

```ts
interface ActingSettings {
  enabled: boolean;             // 默认 false
  idleLifeEnabled: boolean;     // 可独立启用
  intensity: number;            // 0~1
  channels: {
    blink: boolean;
    gaze: boolean;
    brows: boolean;
    mouthForm: boolean;
    head: boolean;
    body: boolean;
    breath: boolean;
  };
}
```

- 旧配置缺字段时由 `normalizeLinkage` 补默认值。
- 默认关闭 AI acting，避免升级后现有直播间动作突然改变。
- 参数映射按皮肤单独持久化，参考现有 AI 表演允许清单的存储方式，不与全局 linkage 混成一份。
- 不持久化运行中的节拍、任务和语音状态；重启不补播。

## 11. 分阶段实施与验收

### 阶段一：本地微表情底座（不接 AI）

任务：

1. 参数扫描、每皮肤映射、非法参数保护。
2. `AvatarActingController`、情绪基线、平滑和回中立。
3. 眨眼、扫视、呼吸、头部微漂移。
4. 点头、摇头、思考、瞥视等本地语义动作。
5. 双窗口渲染注入与 motion/expression/physics 仲裁。
6. 第二个页签的最小演示控制和通道开关。

验收：

- 不依赖 `.exp3.json`，支持对应参数的皮肤也能微笑、动眼球、点头。
- 没有 AI 请求时仍可演示；AI 配置为空不影响功能。
- TTS 张嘴与原来一致，无嘴部争抢。
- 动作播放时无参数无限叠加、NaN、突然跳变或模型消失。
- 切皮肤后旧映射和旧计时器不生效。

### 阶段二：AI 语义协议与语音联动

任务：

1. `Performance.acting`、Prompt、解析、枚举和范围校验。
2. `assistant-performance` 携带 acting，主窗口按 taskId 协调。
3. SpeechQueue 实际时长和低频进度，执行语义节拍。
4. 无 TTS、TTS 失败、停止、过期和迟到结果处理。
5. 主播“AI 仅匹配表演”支持 acting。

验收：

- 开心/温柔/惊讶等回复呈现不同且自然的微表情。
- AI 不返回 acting 或返回非法字段时，正文和口型不受影响。
- 节拍跟随真实音频，不在合成等待期间提前表演。
- 停止当前语音后，未执行节拍不会继续播。
- 渲染循环没有 LLM 调用、IPC 或 Vue 响应式写入。

### 阶段三：同页互动表演竖切

任务：

1. 第二个页签内增加行为插件工位（左侧分类、右侧条目、就地展开编辑）。
2. 礼物触发、冷却、去重、全局开关和模拟演示。
3. `PluginContext.perform/burst/subtitle`，语音与 avatar 统一入队。
4. 临时粒子生命周期与双窗口同步。

验收：

- 火箭可触发一次“微表情/动作 + 彩带 + 字幕 + 语音答谢”完整表演。
- 连击礼物遵守冷却，不重复发声，不泄漏 canvas 和计时器。
- 演示、模拟和非演练模式均不会误发真实公屏。
- 全部配置仍位于原第二个页签。

### 阶段四：扩展触发器与迁移旧插件

- 弹幕关键词、进场、关注和定时触发。
- 通用步骤编辑、配置导入导出。
- 旧礼物映射迁移到统一运行时。
- 点歌已并入触发器（`song` 步骤，可选听原唱/让 AI 唱）；故事与抽奖已整体下线，不再收编。
- 五个显示插件通过统一的 `PluginContext` 出口驱动表演，插件自身的展示配置仍由各自 Panel 维护。

## 12. 测试方案

### 12.1 纯逻辑与单元测试

- 七种 emotion 的通道目标均在合法范围，强度 0 时无 AI 微表情输出。
- gaze/gesture/beat 枚举、最大值、8 条上限、200ms 合并和 NaN 防护。
- 点头/摇头/瞥视曲线最终回中立，不无限累积。
- 眨眼和扫视有最小间隔，随机种子可复现。
- 参数 min/max/default 映射、缺参数、非标准 id 和 additive 钳制。
- 旧 Performance 无 acting 时行为兼容；非法 acting 不影响正文。
- 配置 normalize、默认关闭、换肤配置隔离。

### 12.2 渲染集成测试

- motion/expression/physics 求值后，acting 输出符合通道仲裁。
- TTS RMS 始终只控制 mouthOpen，acting 只控制 mouthForm。
- 30fps 下长期运行数值稳定，窗口隐藏/销毁后不再更新。
- 主预览与皮套窗口都能表演，语音和回复队列回执只发生一次。
- 切换皮肤、停止任务、关闭窗口后无旧回调和计时器。

### 12.3 端到端场景

- 本地演示开心 + 点头：嘴角、眉毛、眼球和头部可见，无预设表情文件依赖。
- AI 安慰回复：动作收敛，不随机跳舞或大幅挥手。
- AI 请求缓慢或失败：角色仍有自然待机，不冻结。
- 唱歌与 TTS 交替：口型归属正确，头部节拍按配置抑制。
- 火箭真实/模拟事件：完整表演只触发一次，冷却和总开关正确。
- 演练模式：本地表演正常，真实公屏无发送。

每阶段门槛沿用项目标准：

```text
pnpm test
pnpm run check:extension
pnpm build
cargo fmt --check && cargo test && cargo clippy -- -D warnings
```

## 13. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 不同皮肤参数名和范围不同 | 自动标准映射 + 每皮肤手动绑定 + min/max 钳制 |
| motion/expression 覆盖微表情 | 在求值后、draw 前注入；按通道 additive/屏蔽，而非全局抢占 |
| 角色“抽搐”或过度表演 | 中低默认强度、阻尼平滑、节拍上限、最小间隔、回中立 |
| 待机动作显得机械循环 | 随机间隔、平滑噪声、不同通道不同周期，禁止所有通道同相正弦 |
| AI 延迟导致表演慢半拍 | 本地待机不等 AI；任务有效期检查；语音未开始前不执行节拍 |
| 双窗口重复输出 | 只在主窗口入队和发声；渲染窗口仅消费展示事件 |
| AI 写错参数导致模型异常 | AI 只能输出语义枚举；原始参数绑定只由本地配置产生 |
| 升级后直播间行为突变 | acting 默认关闭，旧配置保留，分阶段启用 |
| 范围一次过大 | 微表情底座、AI 协议、礼物竖切、旧插件迁移分四阶段交付 |

## 14. 实施约定

1. 方案评审通过后再创建新分支；分支内按阶段小步提交，不先做泛化插件市场。
2. 第一阶段只证明本地微表情可用，不接 AI、不做礼物插件，提前暴露模型参数和渲染顺序问题。
3. 所有 UI 改造都落在现有第二个「直播互动」页签。
4. 任何面向观众的文本、语音和 Live2D 表演继续由统一回复队列协调。
5. 任何 AI 失败都不得影响既有正文、TTS 口型和主播手动控制。
6. 本文未覆盖的产品行为回到上游计划核对；若与本文的“AI 微表情”和“第二页签”约定冲突，以本文评审后的版本为准。

## 15. 实现状态（2026-11-22）

四阶段主体已全部落地，分支 `feature/ai-acting-controller`。

### 15.1 已交付

- **阶段一**：`src/avatar/acting/` 控制器、七种情绪基线、语义动作、待机生命感、双窗口同帧参数注入（Core `update()` 内、motion/expression/physics 之后写入）。
- **阶段二**：`Performance.acting`、Prompt 说明、Rust 侧枚举/范围/beats 校验、`assistant-performance` 携带 acting、SpeechQueue 时长与进度驱动节拍。
- **阶段三**：行为插件工位（左侧六分类、右侧条目、就地展开）、`PluginContext` 出口、礼物竖切、临时粒子 canvas 双窗口同步与用完释放。
- **阶段四**：礼物/关键词/进场/关注/定时五类触发器、步骤编排（表演/粒子/字幕/点歌）、冷却与去重、旧礼物映射自动迁移、配置导入导出。

### 15.2 与原方案的差异

- 机械调度映射行已删除，页面固定 AI 全托管；`dispatchMode` 仅保留在配置中以兼容历史数据。
- 「礼物表演」独立卡片已取消，改为行为插件「礼物」分类下的条目，用「+ 礼物」新建。
- 全局播放模式已删除：点歌或点唱由关键词（点歌关键词/点唱关键词）或步骤的 `songMode` 决定，写入 `song.play_mode`。
- 「AI 互动剧场」「你画我猜」及 Rust `games.rs` 已整体下线。
- 页面收敛为两个面板：「直播互动预设」（口型、行为插件）与「AI 拟人驱动」（预设表情AI调度、AI 拟人、待机生命感、允许清单、通道、演示、参数绑定）。

### 15.3 遗留项收尾

| 原遗留 | 处理 |
| --- | --- |
| 每皮肤参数映射无持久化、无手动绑定 | 已实现 `save_acting_bindings` / `get_acting_bindings` 与「参数绑定」折叠区（17 通道） |
| 五个显示插件未走统一出口 | 已提供公共 `PluginContext`，礼物映射与行为触发器统一走它，插件可通过 `usePluginContext()` 使用 |
| 配置导入导出被删除 | 已在行为插件工位恢复「导出/导入 JSON」 |
| beats 无上限/合并/NaN 过滤，acting 无单测 | 已加 `sanitize_beats`（8 条上限、200ms 合并、非有限值过滤）与 `tests/acting.test.mjs` |
| 门槛脚本未纳入 | 已加 `npm run check`（build + test + check:extension + rustfmt + clippy -D warnings） |

### 15.4 验证命令

```bash
npm run check   # 构建、单测、扩展语法、rustfmt、clippy
```
