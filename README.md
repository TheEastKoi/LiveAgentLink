# LiveAgentLink

Windows 本地直播 AI 场控助手，使用 Tauri 2 + Rust + Vue 3。主窗口包含直播弹幕助手、AI、语音、Live2D 和日志，另有独立透明皮套窗口。

## 直播弹幕助手

当前页签已实现真实的本地处理链路：

- 浏览器扩展旁路读取当前抖音页面 WebSocket，不读取 Cookie，不构造签名
- 绑定“我的直播间”，隔离其他房间；事件去重，旧消息不自动回复
- 弹幕、礼物、进场、关注、点赞、在线人数和累计观看
- 关键词/正则规则、模板变量、随机或轮换话术、礼物条件
- 全局间隔、每分钟上限、单用户限流、规则冷却、每人一次
- 默认演练模式；真实公屏发送统一经过 Rust 队列和本机扩展
- OpenAI 兼容 AI 回复、TTS 播报、Token 统计、CSV 和配置导出
- 自动暖场、亲密度、跨场观众记忆与 SQLite 持久化
- Rust 点歌队列、QQ 音乐搜索、礼物插队和本机客户端调用
- AI 互动剧场、弹幕投票、你画我猜及积分
- OBS Vue 背景板（`/board`）、DSH 桌宠气泡/动作、Webhook 和 OBS 虚拟摄像头控制

业务逻辑由 Rust 实现，界面由 Vue 实现；浏览器扩展只负责页面输入/输出桥接，不运行 Node 业务服务。RVC 和 Cubism 渲染仍待接入。真实直播间、AI、音乐客户端、DSH 和 OBS 的实际连接依赖本机配置。

## 今晚使用

1. 启动应用：

   ```bash
   pnpm install
   pnpm tauri dev
   ```

2. 进入“直播弹幕助手 → 直播事件”，绑定 `https://live.douyin.com/你的房间号`。
3. 点击“复制地址与令牌”。
4. 在 Chrome/Edge 打开扩展管理页，开启开发者模式，选择“加载已解压的扩展程序”，目录为项目根目录下的 `extension`。浏览器不允许脚本代替用户完成这一步。
5. 点击扩展图标，粘贴本机地址和令牌，保存后刷新直播间。
6. 在“回复规则”中启用需要的规则，保持“演练模式”开启，再打开“自动回复”。
7. 在“风控与设置”检查演练记录。确认无误且了解平台风险后，才关闭演练模式。

扩展只读取当前页面事件，并通过页面现有输入框发送纯文本。抖音协议或页面结构变化可能导致功能失效。不要用于无人挂机、批量控评或规避平台风控。

## 其他能力

- Edge-TTS 音色、语速、音量设置及顺序播放
- 独立透明置顶皮套窗口，支持拖拽、缩放、位置锁定和右键菜单
- 情绪标签、强度和口型参数的跨窗口调试
- SQLite 本地配置与全局自动化总开关

## 检查

```bash
pnpm test
pnpm run check:extension
pnpm build
cd src-tauri
cargo fmt --check
cargo clippy -- -D warnings
```

## 第三方说明

直播协议、规则和工具模块移植自 [Hh-huan/dy-bot](https://github.com/Hh-huan/dy-bot)，采用 MIT License。版权与许可文本见 `licenses/dy-bot-LICENSE`。

完整产品方案见 [plan.md](plan.md)。
