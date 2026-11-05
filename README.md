# LiveAgentLink

Windows 本地直播 AI 场控助手。当前为第一阶段 MVP：Tauri 2 + Rust + Vue 3，已打通本地模拟事件、规则匹配、SQLite 持久化和 Edge-TTS 顺序播报。

## 当前能力

- 模拟进场、关注、弹幕、礼物和定时事件
- 按事件类型与关键词正则匹配规则
- 支持 `{nick}`、`{content}`、`{giftName}`、`{giftCount}` 模板变量
- 规则增删改、启停与本地 SQLite 持久化
- Edge-TTS 音色、语速、音量设置及顺序播放队列
- 默认演练模式；尚未实现真实直播间采集或自动公屏发送

## 开发环境

- Rust 1.85+
- Node.js 20+
- pnpm 12+
- Windows 10/11 与 WebView2

## 启动

```bash
pnpm install
pnpm tauri dev
```

规则和设置保存在系统应用数据目录下的 `live-agent-link.db`。Edge-TTS 需要网络连接。

## 检查

```bash
pnpm build
cd src-tauri
cargo fmt --check
cargo check
```

完整产品方案见 [plan.md](plan.md)。
