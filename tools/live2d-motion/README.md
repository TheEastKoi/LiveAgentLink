# Live2D 动作编排 CLI

与前端「动作编排」面板共用 `src/avatar/motion-editor/core` 的编解码逻辑，只做文件级操作，不依赖浏览器。

## 运行

在仓库根目录：

```bash
npx tsx tools/live2d-motion/src/cli.ts probe --model "live2D/DeepSeek鲸鱼娘/DeepSeek"
npx tsx tools/live2d-motion/src/cli.ts roundtrip --motion "live2D/DeepSeek鲸鱼娘/DeepSeek/Animation/IDLE.motion3.json"
npx tsx tools/live2d-motion/src/cli.ts bake --model "live2D/DeepSeek鲸鱼娘/DeepSeek" --spec spec.json --name 神之8秒
```

## 命令

| 命令 | 作用 |
| --- | --- |
| `probe` | 打印模型的可编排参数（来自 `.cdi3.json`）与 `Animation/` 下已有动作 |
| `roundtrip` | 解析 → 序列化 → 再解析，校验曲线/段/点三个计数一致 |
| `bake` | 按 JSON 关键帧规格生成 `Animation/<name>.motion3.json`，`--force` 覆盖 |

## bake 规格

```json
{
  "duration": 8,
  "fps": 60,
  "loop": false,
  "interpolate": "bezier",
  "curves": [
    { "id": "ParamAngleX", "keys": [{ "ms": 0, "value": 0 }, { "ms": 1200, "value": 15 }, { "ms": 3000, "value": -10 }] },
    { "id": "ParamEyeLOpen", "keys": [{ "t": 0, "value": 1 }, { "t": 0.5, "value": 0.2 }] }
  ]
}
```

`keys` 里 `ms` 是毫秒（按 `duration` 归一化），`t` 是 0~1 的归一化时间，二选一。
`interpolate` 支持 `linear` / `bezier` / `stepped` / `inverseStepped`。

## 约束

- 只能编排控制器参数；物理参数（头发、裙子、尾巴、胸）写进动作会被运行时物理求值覆盖，导出前会用 `findUneditableCurves` 提示。
- 导出后应用下次扫描模型即可见，无需重启。
