// 直播弹幕 Mock 服务：模拟抖音直播间的弹幕/进场/点赞/礼物/关注事件，
// 通过软件本机桥接（http://127.0.0.1:8765/v1/frames）注入，
// 与浏览器插件完全同一条通道，无需打开直播间即可调试整个助手链路。
//
// 用法：先启动 live-agent-link 软件，再运行  node mock/live-mock.js
// 然后浏览器打开 http://127.0.0.1:8790 操作控制台。
// 桥接令牌自动读取（环境变量 MOCK_TOKEN > mock/token.txt > 软件数据库），读不到可在页面手动填。

const http = require("http");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const BRIDGE = process.env.MOCK_BRIDGE || "http://127.0.0.1:8765";
const DB = path.join(
  process.env.APPDATA || path.join(process.env.USERPROFILE, "AppData/Roaming"),
  "com.liveagentlink.desktop/live-agent-link.db",
);

// ---------- 桥接令牌自动发现 ----------
function findToken() {
  if (process.env.MOCK_TOKEN) return process.env.MOCK_TOKEN.trim();
  const tokenFile = path.join(__dirname, "token.txt");
  if (fs.existsSync(tokenFile)) {
    const value = fs.readFileSync(tokenFile, "utf8").trim();
    if (value) return value;
  }
  try {
    // Windows 命令行嵌套引号不可靠：落临时 py 文件再执行
    const script = path.join(require("os").tmpdir(), "lal_mock_token.py");
    fs.writeFileSync(
      script,
      "import sqlite3,json\n" +
        `print(json.loads(sqlite3.connect(r'${DB}').execute("select payload from settings where key='bridge_token'").fetchone()[0]))\n`,
    );
    const out = execSync(`python "${script}"`, { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
    if (out) return out;
  } catch {
    /* 读不到就交给页面手动填 */
  }
  return "";
}

// ---------- 最小 protobuf 编码器（与 src-tauri/src/protocol.rs 的 prost 定义同构） ----------
function varint(n) {
  let v = BigInt(n);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return Buffer.from(out);
}
const tag = (field, wire) => varint((field << 3) | wire);
const pstr = (field, s) => {
  const b = Buffer.from(String(s), "utf8");
  return Buffer.concat([tag(field, 2), varint(b.length), b]);
};
const pbytes = (field, b) => Buffer.concat([tag(field, 2), varint(b.length), b]);
const pu64 = (field, n) => Buffer.concat([tag(field, 0), varint(n)]);
const pmsg = (field, parts) => {
  const b = Buffer.concat(parts);
  return Buffer.concat([tag(field, 2), varint(b.length), b]);
};

// ---------- 事件构造 ----------
const state = {
  roomId: "7707308963397864207",
  msgId: 1,
  memberCount: 128,
  likeTotal: 0,
  log: [],
};
const nowSec = () => Math.floor(Date.now() / 1000);
const common = (method) => [
  pstr(1, method),
  pu64(2, state.msgId++),
  pu64(3, BigInt(state.roomId)),
  pu64(4, nowSec()),
];
const userMsg = (u) => [
  pu64(1, BigInt(u.id)),
  pstr(3, u.nick),
  pu64(6, u.level),
  pmsg(9, [pstr(1, u.avatar || "https://mock.local/avatar.png")]),
  pmsg(22, [pu64(3, u.fan ? 2 : 0)]),
  pmsg(23, [pu64(6, Math.min(u.level, 60))]),
];

const BUILDERS = {
  chat(u, { text }) {
    return ["WebcastChatMessage", Buffer.concat([
      pmsg(1, common("WebcastChatMessage")),
      pmsg(2, userMsg(u)),
      pstr(3, text),
    ])];
  },
  member(u) {
    state.memberCount += 1;
    return ["WebcastMemberMessage", Buffer.concat([
      pmsg(1, common("WebcastMemberMessage")),
      pmsg(2, userMsg(u)),
      pu64(3, state.memberCount),
      pstr(11, "来了"),
    ])];
  },
  like(u, { count = 5 }) {
    state.likeTotal += count;
    return ["WebcastLikeMessage", Buffer.concat([
      pmsg(1, common("WebcastLikeMessage")),
      pu64(2, count),
      pu64(3, state.likeTotal),
      pmsg(5, userMsg(u)),
    ])];
  },
  follow(u) {
    return ["WebcastSocialMessage", Buffer.concat([
      pmsg(1, common("WebcastSocialMessage")),
      pmsg(2, userMsg(u)),
      pu64(4, 1),
      pu64(6, 1),
    ])];
  },
  gift(u, { gift }) {
    return ["WebcastGiftMessage", Buffer.concat([
      pmsg(1, common("WebcastGiftMessage")),
      pu64(2, BigInt(gift.id)),
      pu64(5, 1), // repeat_count
      pu64(6, 1), // combo_count
      pmsg(7, userMsg(u)),
      pu64(9, 1), // repeat_end = 1：组合结束，助手只在这一帧触发
      pu64(11, 0), // group_id（组合 id，不是数量）
      pmsg(12, [
        pstr(2, `送出了${gift.name}`),
        pu64(5, BigInt(gift.id)),
        pu64(12, BigInt(gift.diamonds)),
        pstr(16, gift.name),
      ]),
    ])];
  },
};

// PushFrame{payload_type:"pb", payload: Response{messages:[...]}}
function encodeFrame(method, payload) {
  const wireMessage = Buffer.concat([pstr(1, method), pbytes(2, payload)]);
  const response = pmsg(1, [wireMessage]);
  const pushFrame = Buffer.concat([pstr(7, "pb"), pbytes(8, response)]);
  return pushFrame.toString("base64");
}

async function sendEvent(kind, viewer, extra = {}) {
  const build = BUILDERS[kind];
  if (!build) throw new Error(`未知事件类型：${kind}`);
  const [method, payload] = build(viewer, extra);
  const body = JSON.stringify({
    b64: encodeFrame(method, payload),
    socketUrl: `wss://mock.local/webcast/im/push/v2/?room_id=${state.roomId}`,
    pageUrl: `https://live.douyin.com/${state.roomId}`,
    title: "Mock 直播间",
    tabId: 1,
  });
  // 软件没开（或刚重启）时桥接会连不上，这里不能把整个 mock 进程带崩
  let res = null;
  try {
    res = await fetch(`${BRIDGE}/v1/frames`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-live-agent-token": state.token,
      },
      body,
    });
  } catch (error) {
    const entry = { time: new Date().toLocaleTimeString(), kind, nick: viewer.nick, status: 0, ok: false, error: "桥接未连接" };
    state.log.unshift(entry);
    if (state.log.length > 50) state.log.pop();
    console.warn("[frames] 桥接未连接，事件已丢弃", String(error && error.message ? error.message : error));
    return { status: 0, entry };
  }
  const entry = { time: new Date().toLocaleTimeString(), kind, nick: viewer.nick, status: res.status, ok: res.status === 202 };
  state.log.unshift(entry);
  if (state.log.length > 50) state.log.pop();
  return { status: res.status, entry };
}

/**
 * 向软件桥接注入多平台事件（/v1/platform-event），用于联调 Phase 5 TikTok / 小红书适配。
 */
async function sendPlatformEvent(platform, raw, pageUrl) {
  const nick = raw.nickname || platform;
  try {
    const res = await fetch(`${BRIDGE}/v1/platform-event`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-live-agent-token": state.token,
      },
      body: JSON.stringify({
        platform,
        tabId: 1,
        pageUrl,
        raw,
      }),
    });
    const entry = {
      time: new Date().toLocaleTimeString(),
      kind: `${platform}:${raw.kind}`,
      nick,
      status: res.status,
      ok: res.status === 202,
    };
    state.log.unshift(entry);
    if (state.log.length > 50) state.log.pop();
    return { status: res.status, entry };
  } catch {
    const entry = {
      time: new Date().toLocaleTimeString(),
      kind: `${platform}:${raw.kind}`,
      nick,
      status: 0,
      ok: false,
    };
    state.log.unshift(entry);
    if (state.log.length > 50) state.log.pop();
    return { status: 0, entry };
  }
}

/**
 * 冒充浏览器扩展上报页面状态（/v1/page）：
 * 软件只把「页面已连接 + tabId」当作可发送目标，缺这步时出站队列写入会被拒（bridge.rs enqueue）。
 */
async function postPage() {
  if (!state.token) return;
  await fetch(`${BRIDGE}/v1/page`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-live-agent-token": state.token },
    body: JSON.stringify({
      pageUrl: `https://live.douyin.com/${state.roomId}`,
      title: "Mock 直播间",
      hasInput: true,
      tabId: 1,
    }),
  }).catch(() => {});
}

/**
 * 把 mock 房间绑定到软件桥接（等价于浏览器扩展点「链接直播间」）。
 * 软件只接收「已绑定房间」的帧，不绑定的话事件会被静默丢弃（bridge.rs accepts_event）。
 */
async function bindRoom() {
  if (!state.token) return { ok: false, reason: "缺少令牌" };
  try {
    const res = await fetch(`${BRIDGE}/v1/bind`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-live-agent-token": state.token,
      },
      body: JSON.stringify({
        roomUrl: `https://live.douyin.com/${state.roomId}`,
        pageUrl: `https://live.douyin.com/${state.roomId}`,
      }),
    });
    const text = await res.text();
    console.log(`[bind] ${res.status} ${text}`);
    void postPage();
    if (res.ok) startDefaultAuto();
    return { ok: res.ok, status: res.status, body: text };
  } catch (error) {
    console.log(`[bind] 失败：${error.message}`);
    return { ok: false, reason: String(error.message) };
  }
}

// ---------- 假观众池 ----------
const VIEWERS = [
  { id: 100001, nick: "辣条小王子", level: 12, fan: true },
  { id: 100002, nick: "不吃香菜aaa", level: 3, fan: false },
  { id: 100003, nick: "榜一大哥David", level: 45, fan: true },
  { id: 100004, nick: "路过的吃瓜群众", level: 1, fan: false },
  { id: 100005, nick: "娜娜酱☆", level: 28, fan: true },
  { id: 100006, nick: "人间清醒er", level: 8, fan: false },
  { id: 100007, nick: "sugar_糖糖", level: 19, fan: true },
  { id: 100008, nick: "摸鱼小能手", level: 5, fan: false },
  { id: 100009, nick: "老粉头子 boom", level: 33, fan: true },
  { id: 100010, nick: "今天也要加油鸭", level: 2, fan: false },
];
const CHAT_POOL = [
  "主播好可爱", "今天播到几点呀", "这个皮套好好看", "666666", "哈哈哈笑死我了",
  "前排围观", "主播声音好好听", "刚进来，错过什么了吗", "求 BGM 名字", "点了点了",
  "这操作可以啊", "新人报到", "中午好呀", "主播哪里人", "关注啦，常来玩",
];
const GIFTS = [
  { id: 463, name: "小心心", diamonds: 1 },
  { id: 2001, name: "玫瑰", diamonds: 1 },
  { id: 2002, name: "大啤酒", diamonds: 2 },
  { id: 165, name: "棒棒糖", diamonds: 9 },
  { id: 2006, name: "鲜花", diamonds: 10 },
  { id: 2007, name: "蛋糕", diamonds: 29 },
  { id: 2008, name: "墨镜", diamonds: 99 },
  { id: 2009, name: "跑车", diamonds: 1200 },
  { id: 2004, name: "火箭", diamonds: 10001 },
  { id: 789, name: "嘉年华", diamonds: 30000 },
];

const BILINGUAL_CHATS = [
  "Hello! Cute avatar today, where are you from?",
  "Wah so cute lah! Can dance next?",
  "こんにちは！今日の衣装とてもかわいいですね！",
  "主播今天声音好好听，来一首甜蜜的歌",
  "GG bro that was hilarious!",
];

const SAFETY_TEST_CHATS = [
  { nick: "Test_User_666", text: "fuck you idiot scammer" },
  { nick: "广告号_vx9988", text: "加我微信免费领取外挂源码" },
];

// ---------- 自动播放 ----------
let autoTimer = null;
/** 绑定成功后默认自动刷事件：软件里一开 mock 就能看到弹幕/礼物/进场等效果。
 *  想安静调试手动发事件时，用 MOCK_AUTO=0 启动，或在控制台页面关掉「开启」。 */
function startDefaultAuto() {
  if (process.env.MOCK_AUTO === "0") return;
  if (autoTimer) return;
  autoTick(Number(process.env.MOCK_RATE) || 18, ["chat", "chat", "member", "like", "gift", "follow"]);
  console.log("[mock] 已自动开始刷事件（约 18 条/分钟，可在控制台页面关闭）");
}
function autoTick(ratePerMin, scenes) {
  const interval = Math.max(200, Math.floor(60000 / Math.max(1, ratePerMin)));
  clearInterval(autoTimer);
  if (!scenes.length) return;
  autoTimer = setInterval(() => {
    const v = VIEWERS[Math.floor(Math.random() * VIEWERS.length)];
    const scene = scenes[Math.floor(Math.random() * scenes.length)];
    if (scene === "chat") {
      const text = CHAT_POOL[Math.floor(Math.random() * CHAT_POOL.length)];
      void sendEvent("chat", v, { text });
    } else if (scene === "gift") {
      const gift = GIFTS[Math.floor(Math.random() * 3)]; // 自动模式不出火箭
      void sendEvent("gift", v, { gift });
    } else if (scene === "like") {
      void sendEvent("like", v, { count: 1 + Math.floor(Math.random() * 20) });
    } else {
      void sendEvent(scene, v);
    }
  }, interval);
}

// ---------- 控制台页面 ----------
const PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>直播弹幕 Mock 控制台</title>
<style>
  body { font-family: system-ui, "Microsoft YaHei", sans-serif; max-width: 860px; margin: 24px auto; padding: 0 16px; background: #f6f7f9; color: #222; }
  h1 { font-size: 20px; } h2 { font-size: 15px; margin: 18px 0 8px; }
  fieldset { background: #fff; border: 1px solid #e2e4e8; border-radius: 8px; margin-bottom: 12px; padding: 12px 14px; }
  label { font-size: 13px; color: #555; margin-right: 10px; display: inline-flex; gap: 4px; align-items: center; }
  input[type=text], input[type=number], select { padding: 5px 8px; border: 1px solid #cbd0d6; border-radius: 5px; font-size: 13px; }
  button { padding: 6px 14px; border: 0; border-radius: 5px; background: #4a7dff; color: #fff; font-size: 13px; cursor: pointer; margin: 3px 4px 3px 0; }
  button:hover { background: #3567e8; }
  button.gray { background: #8a93a3; }
  #log { background: #1e2126; color: #b7f0c0; font-family: Consolas, monospace; font-size: 12px; border-radius: 8px; padding: 10px 12px; height: 220px; overflow: auto; white-space: pre-wrap; }
  .row { margin: 6px 0; }
  .tip { font-size: 12px; color: #999; }
</style>
</head>
<body>
<h1>🎭 直播弹幕 Mock 控制台</h1>
<p class="tip">事件注入软件桥接（${BRIDGE}），房间号需与软件绑定一致。软件弹幕来源建议保持「浏览器插件」模式。</p>

<fieldset>
  <h2>连接设置</h2>
  <div class="row">
    <label>桥接令牌 <input type="text" id="token" style="width:280px"></label>
    <label>房间号 <input type="text" id="roomId" style="width:200px"></label>
    <button onclick="saveConn()" class="gray">保存设置</button>
    <span id="connState" class="tip"></span>
  </div>
</fieldset>

<fieldset>
  <h2>手动事件</h2>
  <div class="row">
    <label>观众 <select id="viewer"></select></label>
  </div>
  <div class="row">
    <input type="text" id="chatText" style="width:320px" placeholder="弹幕内容，留空随机">
    <button onclick="fire('chat')">发弹幕</button>
    <button onclick="fire('member')">进场</button>
    <button onclick="fire('follow')">关注</button>
    <button onclick="fire('like')">点赞</button>
    <select id="giftSel"></select>
    <button onclick="fire('gift')">送礼物</button>
  </div>
  <div class="row">
    <button onclick="burst()">模拟一波高潮：3 人进场 + 5 条弹幕 + 1 个礼物</button>
    <button onclick="fireCombo()">连发 10 次礼物（连击升调 + 充能狂热）</button>
  </div>
</fieldset>

<fieldset>
  <h2>Phase 1 ~ 5 全阶段互动测试</h2>
  <div class="row">
    <button onclick="runScenario('/api/like-wave')">疯狂点赞 ×5（充能/续命）</button>
    <button onclick="runScenario('/api/vip-whale')">VIP 大哥刷火箭（皇冠位+觉醒）</button>
    <button onclick="runScenario('/api/poll-wave')">弹幕刷 1/2/3 投票</button>
    <button onclick="runScenario('/api/battle-wave')">阵营拔河对刷礼物</button>
  </div>
  <div class="row">
    <button onclick="runScenario('/api/bilingual-wave')">中英日新多语弹幕（双语字幕）</button>
    <button onclick="runScenario('/api/song-request')">粉丝弹幕点歌（点歌 晴天）</button>
    <button onclick="runScenario('/api/safety-test')">违禁钓鱼弹幕（测安全护栏拦截）</button>
  </div>
  <div class="row">
    <button onclick="runPlatform('tiktok_share')">TikTok 分享直播间（Share）</button>
    <button onclick="runPlatform('tiktok_gift')">TikTok 送 Rose / Galaxy</button>
    <button onclick="runPlatform('tiktok_subscribe')">TikTok SuperFan 订阅</button>
    <button onclick="runPlatform('xhs_gift')">小红书 薯友送礼+弹幕</button>
  </div>
</fieldset>

<fieldset>
  <h2>自动播放</h2>
  <div class="row">
    <label><input type="checkbox" id="autoOn"> 开启</label>
    <label>速度 <input type="number" id="rate" value="12" min="1" max="120" style="width:64px"> 条/分钟</label>
    <label><input type="checkbox" name="scene" value="chat" checked> 弹幕</label>
    <label><input type="checkbox" name="scene" value="member" checked> 进场</label>
    <label><input type="checkbox" name="scene" value="like"> 点赞</label>
    <label><input type="checkbox" name="scene" value="gift"> 礼物</label>
    <label><input type="checkbox" name="scene" value="follow"> 关注</label>
  </div>
</fieldset>

<h2>发送日志</h2>
<div id="log"></div>

<script>
let conn = { token: "", roomId: "7707308963397864207" };
const $ = (id) => document.getElementById(id);
const viewers = ${JSON.stringify(VIEWERS)};
const gifts = ${JSON.stringify(GIFTS)};
const chatPool = ${JSON.stringify(CHAT_POOL)};

async function init() {
  conn = await (await fetch("/api/conn")).json();
  $("token").value = conn.token; $("roomId").value = conn.roomId;
  $("viewer").innerHTML = viewers.map(v => '<option value="' + v.id + '">' + v.nick + '（Lv.' + v.level + '）</option>').join("");
  $("giftSel").innerHTML = gifts.map(g => '<option value="' + g.id + '">' + g.name + '（' + g.diamonds + '钻）</option>').join("");
  setInterval(refreshLog, 1000);
  checkConn();
}
async function saveConn() {
  conn = { token: $("token").value.trim(), roomId: $("roomId").value.trim() };
  await fetch("/api/conn", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(conn) });
  checkConn();
}
async function checkConn() {
  const res = await fetch("/api/probe");
  $("connState").textContent = await res.text();
}
const viewer = () => viewers.find(v => v.id === Number($("viewer").value));
const gift = () => gifts.find(g => g.id === Number($("giftSel").value));
async function fire(kind) {
  const body = { kind, viewerId: viewer().id };
  if (kind === "chat") body.text = $("chatText").value.trim() || chatPool[Math.floor(Math.random()*chatPool.length)];
  if (kind === "gift") body.giftId = gift().id;
  await fetch("/api/fire", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(body) });
  $("chatText").value = "";
}
async function burst() {
  await fetch("/api/burst", { method: "POST" });
}
async function fireCombo() {
  await fetch("/api/gift-combo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ viewerId: viewer().id, giftId: gift().id, count: 10, intervalMs: 180 }),
  });
}
async function runScenario(endpoint) {
  await fetch(endpoint, { method: "POST" });
}
async function runPlatform(action) {
  await fetch("/api/platform-sim", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action }),
  });
}
async function refreshLog() {
  const log = await (await fetch("/api/log")).json();
  $("log").textContent = log.map(e => "[" + e.time + "] " + (e.ok ? "✓" : "✗" + e.status) + " " + e.kind + "  " + e.nick).join("\\n") || "（暂无）";
}
$("autoOn").onchange = $("rate").onchange = applyAuto;
document.querySelectorAll("input[name=scene]").forEach(el => el.onchange = applyAuto);
function applyAuto() {
  fetch("/api/auto", { method: "POST", headers: {"Content-Type":"application/json"},
    body: JSON.stringify({ on: $("autoOn").checked, rate: Number($("rate").value),
      scenes: [...document.querySelectorAll("input[name=scene]:checked")].map(el => el.value) }) });
}
init();
</script>
</body>
</html>`;

// ---------- HTTP 服务 ----------
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const json = (data, code = 200) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
    res.end(typeof data === "string" ? data : JSON.stringify(data));
  };
  if (url.pathname === "/" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(PAGE);
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    let data = {};
    try { data = JSON.parse(body || "{}"); } catch { /* 忽略 */ }
    switch (url.pathname) {
      case "/api/conn":
        if (req.method === "POST") {
          if (typeof data.token === "string") state.token = data.token.trim();
          if (typeof data.roomId === "string" && /^\d{5,25}$/.test(data.roomId)) state.roomId = data.roomId.trim();
          if (state.token) await bindRoom();
        }
        json({ token: state.token, roomId: state.roomId });
        break;
      case "/api/bind": {
        json(await bindRoom());
        break;
      }
      case "/api/probe": {
        try {
          const r = await fetch(`${BRIDGE}/v1/health`);
          json(r.ok ? "✅ 软件桥接已连接" : "⚠️ 桥接响应异常", r.ok ? 200 : 502);
        } catch {
          json("❌ 软件未启动或桥接未就绪（先启动 live-agent-link）", 502);
        }
        break;
      }
      case "/api/fire": {
        const v = VIEWERS.find((x) => x.id === Number(data.viewerId)) || VIEWERS[0];
        const extra = {};
        if (data.kind === "chat") extra.text = String(data.text || "").slice(0, 100) || CHAT_POOL[0];
        if (data.kind === "gift") extra.gift = GIFTS.find((g) => g.id === Number(data.giftId)) || GIFTS[0];
        try {
          const r = await sendEvent(data.kind, v, extra);
          json(r.entry, r.ok ? 200 : 502);
        } catch (e) {
          json({ error: String(e) }, 500);
        }
        break;
      }
      case "/api/burst": {
        const picks = [...VIEWERS].sort(() => Math.random() - 0.5);
        const jobs = [];
        for (let i = 0; i < 3; i++) jobs.push(sendEvent("member", picks[i]));
        for (let i = 0; i < 5; i++) {
          const v = picks[Math.floor(Math.random() * picks.length)];
          jobs.push(sendEvent("chat", v, { text: CHAT_POOL[Math.floor(Math.random() * CHAT_POOL.length)] }));
        }
        jobs.push(sendEvent("gift", picks[3], { gift: GIFTS[2] }));
        await Promise.all(jobs);
        json({ ok: true });
        break;
      }
      case "/api/gift-combo": {
        const v = VIEWERS.find((x) => x.id === Number(data.viewerId)) || VIEWERS[0];
        const giftItem = GIFTS.find((g) => g.id === Number(data.giftId)) || GIFTS[0];
        const count = Math.min(50, Math.max(2, Number(data.count) || 10));
        const intervalMs = Math.min(1000, Math.max(80, Number(data.intervalMs) || 180));
        void (async () => {
          for (let i = 0; i < count; i += 1) {
            await sendEvent("gift", v, { gift: giftItem });
            if (i < count - 1) {
              await new Promise((resolve) => setTimeout(resolve, intervalMs));
            }
          }
        })();
        json({ ok: true, count, gift: giftItem.name });
        break;
      }
      case "/api/like-wave": {
        const jobs = [];
        for (let i = 0; i < 5; i += 1) {
          const v = VIEWERS[i % VIEWERS.length];
          jobs.push(sendEvent("like", v, { count: 25 }));
        }
        await Promise.all(jobs);
        json({ ok: true });
        break;
      }
      case "/api/vip-whale": {
        const whale = VIEWERS[2];
        const rocket = GIFTS.find((g) => g.name === "火箭") || GIFTS[GIFTS.length - 1];
        await sendEvent("gift", whale, { gift: rocket });
        json({ ok: true });
        break;
      }
      case "/api/poll-wave": {
        const choices = ["1", "2", "3", "1", "2"];
        await Promise.all(
          choices.map((text, idx) => sendEvent("chat", VIEWERS[idx % VIEWERS.length], { text })),
        );
        json({ ok: true });
        break;
      }
      case "/api/battle-wave": {
        const rose = GIFTS.find((g) => g.name === "玫瑰") || GIFTS[1];
        const sportsCar = GIFTS.find((g) => g.name === "跑车") || GIFTS[7];
        await Promise.all([
          sendEvent("gift", VIEWERS[0], { gift: rose }),
          sendEvent("gift", VIEWERS[1], { gift: rose }),
          sendEvent("gift", VIEWERS[2], { gift: sportsCar }),
        ]);
        json({ ok: true });
        break;
      }
      case "/api/bilingual-wave": {
        await Promise.all(
          BILINGUAL_CHATS.map((text, idx) => sendEvent("chat", VIEWERS[idx % VIEWERS.length], { text })),
        );
        json({ ok: true });
        break;
      }
      case "/api/song-request": {
        await sendEvent("chat", VIEWERS[4], { text: "点歌 晴天" });
        json({ ok: true });
        break;
      }
      case "/api/safety-test": {
        await Promise.all(
          SAFETY_TEST_CHATS.map((item, idx) =>
            sendEvent(
              "chat",
              { id: 900001 + idx, nick: item.nick, level: 2, fan: false },
              { text: item.text },
            ),
          ),
        );
        json({ ok: true });
        break;
      }
      case "/api/platform-sim": {
        const action = String(data.action || "tiktok_share");
        if (action === "tiktok_share") {
          const r = await sendPlatformEvent(
            "tiktok",
            { kind: "share", userId: "tt-101", nickname: "Chloe_SG" },
            "https://www.tiktok.com/@mockhost/live",
          );
          json(r.entry, r.ok ? 200 : 502);
        } else if (action === "tiktok_subscribe") {
          const r = await sendPlatformEvent(
            "tiktok",
            { kind: "subscribe", userId: "tt-102", nickname: "JasonTan_SG", tier: "SuperFan" },
            "https://www.tiktok.com/@mockhost/live",
          );
          json(r.entry, r.ok ? 200 : 502);
        } else if (action === "tiktok_gift") {
          const r = await sendPlatformEvent(
            "tiktok",
            {
              kind: "gift",
              userId: "tt-103",
              nickname: "Kai_MY",
              giftId: "tt-rose",
              giftName: "Rose",
              count: 5,
              diamondValue: 5,
              repeatEnd: true,
            },
            "https://www.tiktok.com/@mockhost/live",
          );
          json(r.entry, r.ok ? 200 : 502);
        } else {
          await sendPlatformEvent(
            "xiaohongshu",
            {
              kind: "gift",
              userId: "xhs-201",
              nickname: "早安薯宝",
              giftName: "小红薯",
              count: 1,
              diamondValue: 10,
            },
            "https://www.xiaohongshu.com/live/mock",
          );
          const r2 = await sendPlatformEvent(
            "xiaohongshu",
            {
              kind: "chat",
              userId: "xhs-201",
              nickname: "早安薯宝",
              text: "好治愈的声音呀，点个赞！",
            },
            "https://www.xiaohongshu.com/live/mock",
          );
          json(r2.entry, r2.ok ? 200 : 502);
        }
        break;
      }
      case "/api/auto":
        autoTick(Number(data.rate) || 12, Array.isArray(data.scenes) ? data.scenes : []);
        json({ ok: true });
        break;
      case "/api/log":
        json(state.log);
        break;
      default:
        json({ error: "not found" }, 404);
    }
  });
});

state.token = findToken();
// 单次请求失败不该带走整个 mock 进程（软件重启、桥接断开都可能触发）
process.on("unhandledRejection", (reason) => {
  console.warn("[mock] 未处理的异步错误（已忽略）", String(reason && reason.message ? reason.message : reason));
});

server.listen(MOCK_PORT, "127.0.0.1", () => {
  console.log(`直播弹幕 Mock 已启动： http://127.0.0.1:${MOCK_PORT}`);
  console.log(`目标桥接： ${BRIDGE}${state.token ? "（令牌已自动读取）" : "（令牌未找到，请在页面手动填写）"}`);
  if (state.token) bindRoom().catch(() => {});
  // 每 5 秒冒充扩展上报页面状态，让软件认为「直播间页面已连接」（tabId=1）
  setInterval(() => { void postPage(); }, 5000);
});
