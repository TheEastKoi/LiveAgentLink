# 开发日志 / 换机交接

> 最后更新：2026-11-23（A4：时间轴高级编辑）
> 分支：`feature/ai-acting-controller`（基于 `main`，已推送）
> 远端：`git@gitee.com:the-east-koi/live-agent-link.git`

这份日志给「换一台机器继续干」用：先看第 1 节把环境跑起来，第 2 节是当前进度，第 3 节是踩过的坑，第 4 节是待办。

---

## 1. 环境与启动

### 1.1 依赖安装

**不要用 pnpm**，本机 corepack 找不到 pnpm 会直接失败；仓库是 pnpm 风格 lock，但用 npm 安装后能正常构建：

```bash
npx --yes npm@10 install --legacy-peer-deps
```

如果 npm 报 `Cannot read properties of null (reading 'matches')`，说明 `node_modules` 是 pnpm 结构且与 npm 冲突，删掉 `node_modules` 后重装即可。

### 1.2 开发运行

```bash
npm run dev          # vite 单跑前端（无 Tauri，invoke 会报错，仅供看 UI）
npm run tauri dev    # 完整应用（需要 Rust 工具链）
```

### 1.3 构建与发布（Windows）

```bash
# 1) 前端产物
npm run build

# 2) release exe（必须带 custom-protocol，否则内嵌前端不生效，会去连 127.0.0.1 报拒绝连接）
export PATH="$HOME/.cargo/bin:$PATH"
touch src-tauri/build.rs
CARGO_INCREMENTAL=0 cargo build --release -j 8 \
  --manifest-path src-tauri/Cargo.toml --features custom-protocol

# 3) 启动（exe 被占用时先结束进程）
powershell -NoProfile -Command "Get-Process live-agent-link -ErrorAction SilentlyContinue | Stop-Process -Force"
powershell -NoProfile -Command "Start-Process -FilePath 'E:\git_code\liveagentlink\src-tauri\target\release\live-agent-link.exe' -WorkingDirectory 'E:\git_code\liveagentlink'"
```

产物：`src-tauri/target/release/live-agent-link.exe`（含动作编排资源后约 46MB）。

### 1.4 质量门禁

```bash
npm run check    # build + test + check:extension + check:rust(fmt + clippy -D warnings)
```

分项：`npm run build` / `npm test` / `npm run check:extension` / `npm run check:rust`。

### 1.5 语音服务（本地 TTS）

点歌与 AI 播报依赖本机 Breeze TTS（`http://127.0.0.1:7860`）：

```bat
E:\models\start-breeze.bat
```

没启动时表现为「没声音」，不影响界面与动作。

---

## 2. 当前进度

### 2.1 AI 拟人与直播互动（已全部完成）

`docs/AI拟人与直播互动特效技术方案.md` 的四阶段已交付，细节与差异见该文档第 15 节。实现落点：

| 能力 | 位置 |
| --- | --- |
| 拟人控制器（情绪基线/语义动作/待机生命感/通道仲裁） | `src/avatar/acting/` |
| 每皮肤参数绑定持久化 | `src-tauri/src/lib.rs`（`save_acting_bindings`/`get_acting_bindings`）+ `src/avatar/acting/parameters.ts` |
| 行为触发器（礼物/关键词/进场/关注/定时、表演/粒子/字幕/点歌） | `src/avatar/behaviors/` |
| 统一插件出口 `PluginContext` | `src/avatar/plugins/context.ts` |
| 点歌（自然语言意图、歌单连播、AI 推荐） | `src-tauri/src/songs.rs`、`song_intent.rs`、`src/live-assistant/LiveAssistant.vue` |
| 皮套窗口场景同步 | `src/avatar/link.ts`（`normalizeLinkage` 的 `preserveScene`） |

### 2.2 动作编排工具（已完成，本轮）

- 入口：Live2D → **动作编排**（第三子标签）
- 面板：`src/avatar/motion-editor/MotionEditor.vue`
- 编解码：`src/avatar/motion-editor/core/motion3.ts`（段格式与 Cubism 一致，导出重算三个计数）
- 可编排参数：`core/params.ts`（过滤物理参数，当前模型 86 项；`collectAllParams` 提供全量参数供映射目标选择）
- 视频动捕：`capture/face.ts`（MediaPipe FaceLandmarker，本地资源在 `public/mediapipe/`）
- 全身动捕：`capture/pose.ts` + `capture/pose-math.ts`（MediaPipe PoseLandmarker，手臂/身体特征纯函数可单测；`drawPosePreview` 骨架预览叠加在模型预览区，可见点亮色/不可见灰色）
- 动捕映射：`capture/mapping.ts`（特征→目标参数/增益/反向/惯性，按皮肤存 localStorage；面板「动捕映射」按钮打开；支持模板导出/导入 JSON）
- 动捕滤波：`capture/filter.ts`（One Euro 去抖 + 弹簧-阻尼惯性，转换层统一施加；capture/face.ts、capture/pose.ts 只出原始量）
- 时间轴编辑：框选（轨道空白拖动）、多帧成组拖动、复制/粘贴（剪贴板对齐播放头、可跨曲线）、批量删除；属性面板仅单选时显示
- 导出后自动刷新动作列表（`loadLive2dState(true)`，无需手动重新扫描）
- 后端：`read_motion_editor_model` / `save_motion3`（`src-tauri/src/lib.rs`）
- CLI：`tools/live2d-motion/`（`probe` / `roundtrip` / `bake`，tsx 直跑，零依赖）

姿态模型文件：`public/mediapipe/models/pose_landmarker.task`（lite，约 5.5MB；Google 源不可达时可用 hf-mirror 的 litert-community/MediaPipe-PoseLandmarker-Lite 替代下载）

CLI 用法示例：

```bash
npx tsx tools/live2d-motion/src/cli.ts probe --model "live2D/DeepSeek鲸鱼娘/DeepSeek"
npx tsx tools/live2d-motion/src/cli.ts roundtrip --motion "live2D/DeepSeek鲸鱼娘/DeepSeek/Animation/IDLE.motion3.json"
npx tsx tools/live2d-motion/src/cli.ts bake --model "live2D/DeepSeek鲸鱼娘/DeepSeek" --spec spec.json --name 我的动作
```

### 2.3 最近提交（新→旧）

```
3dd2b89 fix(motion-editor): MediaPipe 入口改用 .js 扩展名，避免自定义协议 MIME 拒绝
a107591 fix(motion-editor): 时长校验改用显式有限性判断，满足 clippy
50667c9 feat(motion-editor): 视频动捕（MediaPipe 人脸）与本地运行时资源
782c7a4 feat(motion-editor): 动作编排面板、motion3 编解码与 CLI
321e2ee docs(acting): 同步方案文档到当前实现，补实现状态与差异说明
485eca6 chore(check): 增加 npm run check 门禁
5110555 feat(behaviors): 触发器配置支持导出与导入，修正 songMode 持久化
4fcf564 refactor(plugins): 五插件统一走 PluginContext 出口
bda7367 feat(acting): 每皮肤参数绑定持久化，皮肤命名不同可手动指定
fe1db8f test(acting): 补拟人控制器单测与节拍解析防护
```

---

## 3. 踩过的坑

1. **release 必须带 `--features custom-protocol`**，否则 exe 内嵌前端不生效，启动后报 `127.0.0.1 拒绝连接`。
2. **`cargo build --release` 偶发 rustc 崩溃** `exit 0xc0000005 / 0x80000003`：直接重跑；仍失败用 `cargo clean -p live-agent-link`。
3. **exe 被运行中进程占用**：`拒绝访问 (os error 5)`，先结束 `live-agent-link` 进程再编。
4. **ServBay 自带 cargo/rustc 会抢先**：必须 `export PATH="$HOME/.cargo/bin:$PATH"`，否则报 `E0514 found crate compiled by an incompatible version of rustc`。
5. **MSYS 下 `tasklist //FI` 不可用**：查进程用 PowerShell `Get-Process live-agent-link`。
6. **PowerShell `-Command` 里的 `$_` 会被 bash 展开**：整段用单引号包裹。
7. **MSYS heredoc `python - <<'PY'` 有时静默不执行**：改用 `python -c "..."` 或脚本文件。
8. **`git add -A` 曾因仓库根 `CON` 失败**：该文件已清理；若再出现，逐路径 `git add`。
9. **Live2D 渲染注入顺序**：acting 参数必须写在 motion/expression 之后、`model.update()` 之前；写口型用 `setParameterRaw`，不要用 `setParameter`（后者会触发 `model.update()`，包装层会无限递归）。
10. **MediaPipe 走 Tauri 自定义协议**：入口必须是 `.js`（`.mjs` 可能被 MIME 拒绝），wasm 与模型放 `public/` 下随 dist 打包。

---

## 4. 待办 / 待确认

- **动作编排**：视频动捕（人脸 + 全身）与「导出后立即出现在动作列表」需要真机实测（无 Tauri 的浏览器预览里参数列表为空属正常）。
- **全身动捕映射调参**：手臂默认目标 LArm/RArm/LForearm/RForearm，增益 0.35、钳制 ±35（小臂 0~45）是拍脑袋初值，需按鲸鱼娘实际效果在「动捕映射」里校准；左右方向反了就用「反向」开关。
- **CLI 未覆盖视频输入**：目前只有 `probe`/`roundtrip`/`bake`；若要让 CLI 吃视频，建议复用面板导出的关键帧 JSON，避免在 Node 侧引入 MediaPipe 原生依赖。
- **应用日志未落盘**：后端目前没有日志文件，出问题只能靠复现；建议后续加滚动日志。
- **参数绑定的折叠状态不记忆**：每次进页面默认收起。
- **导入配置为整体替换**：目前不支持与现有触发器合并。
- **音乐版权与平台条款**：点歌走 QQ 音乐公开接口与本地客户端，商用需自行评估。

---

## 5. 常用校验

```bash
npm test                 # 48 例（behaviors 9 + acting 8 + import/export 1 + motion3 10 + 其余）
cargo test --manifest-path src-tauri/Cargo.toml --lib    # 131 passed / 1 ignored
npm run check            # 全量门禁
```

---

## 6. 本轮（动作编排）验证结果

| 项 | 命令/方式 | 结果 |
| --- | --- | --- |
| 类型检查 | `npx vue-tsc --noEmit` | 通过，无输出 |
| 前端测试 | `npm test` | 48 通过 / 0 失败 |
| Rust 测试 | `cargo test --lib` | 131 通过 / 1 ignored |
| 门禁 | `npm run check` | 通过（build + test + extension + fmt + clippy） |
| CLI probe | `npx tsx tools/live2d-motion/src/cli.ts probe --model ...` | 输出 86 个可编排参数 |
| CLI roundtrip | 对 `IDLE.motion3.json` | `21 / 518 / 1473`，再解析一致 |
| CLI bake | 3 秒双曲线临时动作 | `2 / 5 / 17`，roundtrip 一致，已清理 |
| MediaPipe | 无头环境创建 FaceLandmarker（CPU） | 返回 ok |
| UI 回归 | 无头浏览器切三个子标签 | 皮肤管理/直播互动/动作编排均正常渲染；浏览器预览下的 invoke 报错属预期（无 Tauri） |
