// 动作编排真实浏览器交互回归（无第三方依赖）。
// 前置：npm run dev -- --host 127.0.0.1 --port 1420，以及 Chrome --remote-debugging-port=9224。
// 运行：node tests/motion-editor-e2e.mjs
// 可选：MOTION_TEST_VIDEO=<视频绝对路径>，启用真实 MediaPipe 人脸 + 全身动捕。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const CDP_HTTP = process.env.MOTION_TEST_CDP ?? "http://127.0.0.1:9224";
const APP_URL = process.env.MOTION_TEST_URL ?? "http://127.0.0.1:1420/";
const ARTIFACT_DIR = resolve(".motion-test-artifacts");
const VIDEO = process.env.MOTION_TEST_VIDEO ? resolve(process.env.MOTION_TEST_VIDEO) : "";
mkdirSync(ARTIFACT_DIR, { recursive: true });

const results = [];
const exceptions = [];
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
  }

  async open() {
    await new Promise((resolveOpen, reject) => {
      this.ws.addEventListener("open", resolveOpen, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        else pending.resolve(message.result);
      } else if (message.method === "Runtime.exceptionThrown") {
        exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        exceptions.push(message.params.args.map((item) => item.value ?? item.description ?? item.type).join(" "));
      }
    });
  }

  send(method, params = {}, timeoutMs = 30000) {
    const id = this.nextId++;
    return new Promise((resolveSend, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveSend, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, timeoutMs = 30000) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    }, timeoutMs);
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  }

  close() {
    this.ws.close();
  }
}

const targets = await fetch(`${CDP_HTTP}/json/list`).then((response) => response.json());
const target = targets.find((item) => item.type === "page" && item.url.startsWith(APP_URL));
if (!target) throw new Error(`未找到 ${APP_URL} 对应的 Chrome 页面`);
const cdp = new Cdp(target.webSocketDebuggerUrl);
await cdp.open();
await cdp.send("Runtime.enable");
await cdp.send("Page.enable");
await cdp.send("DOM.enable");
await cdp.send("Emulation.setDeviceMetricsOverride", {
  width: 1600,
  height: 1100,
  deviceScaleFactor: 1,
  mobile: false,
});

const initialMotions = ["IDLE", "举手切默认手", "竖手指切出来动画", "竖手指切回默认", "脱捕", "默认手切举手"];
const mockSource = `(() => {
  const test = window.__motionTest = {
    calls: [], saved: [], motions: ${JSON.stringify(initialMotions)},
  };
  let callbackId = 0;
  let eventId = 0;
  const callbacks = new Map();
  const model = {
    id: "DeepSeek鲸鱼娘/DeepSeek",
    name: "DeepSeek鲸鱼娘",
    modelFile: "大肥鱼.model3.json",
    icon: null,
    expressions: [],
  };
  const state = () => ({
    root: "E:\\\\git_code\\\\liveagentlink\\\\live2D",
    bridgeBase: "http://127.0.0.1:8765",
    currentModelId: model.id,
    linkage: {},
    models: [{ ...model, motions: test.motions.map((name) => "Animation/" + name + ".motion3.json") }],
  });
  const invoke = async (cmd, args = {}) => {
    test.calls.push({ cmd, args });
    if (cmd === "get_live2d_state") return state();
    if (cmd === "read_motion_editor_model") {
      const response = await fetch("http://127.0.0.1:8765/live2d/DeepSeek%E9%B2%B8%E9%B1%BC%E5%A8%98/DeepSeek/%E5%A4%A7%E8%82%A5%E9%B1%BC.cdi3.json");
      if (!response.ok) throw new Error("cdi3 读取失败 " + response.status);
      return { cdi: await response.json(), motions: [...test.motions] };
    }
    if (cmd === "save_motion3") {
      const parsed = JSON.parse(args.json);
      test.saved.push({ modelId: args.modelId, name: args.name, json: args.json, parsed });
      if (!test.motions.includes(args.name)) test.motions.push(args.name);
      test.motions.sort();
      return "Animation/" + args.name + ".motion3.json";
    }
    if (cmd === "get_settings") return {};
    if (cmd === "list_rules") return [];
    if (cmd === "mock_state") return { running: false, port: 8790 };
    if (cmd === "get_ai_performance_allow") return { motions: [], expressions: [] };
    if (cmd === "get_acting_bindings") return {};
    if (cmd === "plugin:event|listen") return ++eventId;
    if (cmd.startsWith("plugin:event|")) return null;
    return null;
  };
  window.__TAURI_INTERNALS__ = {
    invoke,
    convertFileSrc: (path) => path,
    transformCallback: (callback, once = false) => {
      const id = ++callbackId;
      callbacks.set(id, (data) => { callback(data); if (once) callbacks.delete(id); });
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
})();`;
await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: mockSource });
await cdp.send("Page.bringToFront");
await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp.send("Page.navigate", { url: APP_URL });

async function waitFor(expression, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await sleep(100);
  }
  throw new Error(`等待超时：${expression}`);
}

async function clickText(selector, text, exact = true) {
  const found = await cdp.evaluate(`(() => {
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const node = nodes.find((item) => item.getClientRects().length && (${JSON.stringify(text)} ? (item.textContent || "").trim() ${exact ? "===" : ".includes("} ${JSON.stringify(text)}${exact ? "" : ")"} : true));
    if (!node) return false;
    node.click();
    return true;
  })()`);
  if (!found) throw new Error(`找不到可点击元素：${selector} / ${text}`);
  await sleep(100);
}

async function clickSelector(selector, index = 0) {
  const found = await cdp.evaluate(`(() => {
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((item) => item.getClientRects().length);
    const node = nodes[${index}];
    if (!node) return false;
    (node.querySelector?.(".el-select__wrapper") ?? node).click();
    return true;
  })()`);
  if (!found) throw new Error(`找不到元素：${selector}[${index}]`);
  await sleep(100);
}

async function setInput(selector, value, index = 0) {
  const found = await cdp.evaluate(`(() => {
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((item) => item.getClientRects().length);
    const input = nodes[${index}];
    if (!input) return false;
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, ${JSON.stringify(String(value))});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.blur();
    return true;
  })()`);
  if (!found) throw new Error(`找不到输入框：${selector}[${index}]`);
  await sleep(100);
}

async function rect(selector, index = 0, ratio = 0.5) {
  const value = await cdp.evaluate(`(() => {
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((item) => item.getClientRects().length);
    const node = nodes[${index}];
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return { x: rect.left + rect.width * ${ratio}, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, left: rect.left };
  })()`);
  if (!value) throw new Error(`元素无布局：${selector}[${index}]`);
  return value;
}

async function fire(selector, type, point, index = 0) {
  await cdp.evaluate(`(() => {
    const target = ${selector === "window" ? "window" : `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((item) => item.getClientRects().length)[${index}]`};
    if (!target) throw new Error("事件目标不存在");
    const EventType = ${type === "dblclick" ? "MouseEvent" : "PointerEvent"};
    target.dispatchEvent(new EventType(${JSON.stringify(type)}, {
      bubbles: true, clientX: ${point.x}, clientY: ${point.y}, button: 0,
      buttons: ${type === "pointerup" ? 0 : 1}, pointerId: 1,
    }));
  })()`);
}

async function seekLane(ratio, trackIndex = 0) {
  const point = await rect(".motion-lane", trackIndex, ratio);
  await fire(".motion-lane", "pointerdown", point, trackIndex);
  await fire("window", "pointerup", point);
  await sleep(100);
}

async function doubleClickLane(ratio, trackIndex = 0) {
  const point = await rect(".motion-lane", trackIndex, ratio);
  await fire(".motion-lane", "dblclick", point, trackIndex);
  await sleep(100);
}

async function boxSelect(from, to, trackIndex = 0) {
  const start = await rect(".motion-lane", trackIndex, from);
  const end = await rect(".motion-lane", trackIndex, to);
  await fire(".motion-lane", "pointerdown", start, trackIndex);
  for (let step = 1; step <= 5; step += 1) {
    await fire("window", "pointermove", { x: start.x + (end.x - start.x) * step / 5, y: start.y });
  }
  await fire("window", "pointerup", end);
  await sleep(100);
}

async function dragSelected(deltaRatio, trackIndex = 0) {
  const start = await rect(".motion-lane", trackIndex);
  const keySelector = `.motion-track:nth-child(${trackIndex + 1}) .motion-key.active`;
  const key = await rect(keySelector, 0);
  await fire(keySelector, "pointerdown", key, 0);
  for (let step = 1; step <= 6; step += 1) {
    await fire("window", "pointermove", { x: key.x + start.width * deltaRatio * step / 6, y: key.y });
  }
  await fire("window", "pointerup", { x: key.x + start.width * deltaRatio, y: key.y });
  await sleep(100);
}

async function keyTimes(trackIndex = 0) {
  return cdp.evaluate(`[...document.querySelectorAll(${JSON.stringify(`.motion-track:nth-child(${trackIndex + 1}) .motion-key`)})].map((node) => Number.parseFloat(node.style.left) / 100)`);
}

async function upload(selector, file) {
  const documentNode = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const node = await cdp.send("DOM.querySelector", { nodeId: documentNode.root.nodeId, selector });
  if (!node.nodeId) throw new Error(`找不到上传控件：${selector}`);
  await cdp.send("DOM.setFileInputFiles", { nodeId: node.nodeId, files: [resolve(file)] });
}

async function screenshot(name) {
  const image = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(resolve(ARTIFACT_DIR, `${name}.png`), Buffer.from(image.data, "base64"));
}

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, status: "passed" });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, status: "failed", error: String(error?.stack ?? error) });
    console.error(`FAIL ${name}: ${error?.message ?? error}`);
  }
}

await waitFor(`document.querySelectorAll(".tab-item").length > 0`);
await clickText(".tab-item", "Live2D", false);
await clickText(".live2d-sub-tabs button", "动作编排");
await waitFor(`document.querySelectorAll(".motion-param").length > 0`, 30000);

await test("模型参数与真实 Live2D 预览加载", async () => {
  assert.equal(await cdp.evaluate(`document.querySelectorAll(".motion-param").length`), 86);
  await waitFor(`document.querySelector(".motion-canvas-host canvas")`, 30000);
  assert.equal(await cdp.evaluate(`document.querySelector(".motion-error")?.textContent ?? ""`), "");
});

await test("参数搜索、添加与重复添加", async () => {
  await setInput('.motion-params input[placeholder="搜索参数"]', "ParamAngleX");
  assert.ok(await cdp.evaluate(`document.querySelectorAll(".motion-param").length >= 1`));
  await clickText(".motion-param-id", "ParamAngleX");
  assert.equal(await cdp.evaluate(`document.querySelectorAll(".motion-track").length`), 1);
  assert.deepEqual(await keyTimes(), [0, 1]);
  await clickText(".motion-param-id", "ParamAngleX");
  assert.equal(await cdp.evaluate(`document.querySelectorAll(".motion-track").length`), 1);
  await setInput('.motion-params input[placeholder="搜索参数"]', "ParamAngleY");
  await clickText(".motion-param-id", "ParamAngleY");
  assert.equal(await cdp.evaluate(`document.querySelectorAll(".motion-track").length`), 2);
  await setInput('.motion-params input[placeholder="搜索参数"]', "");
});

await test("seek、添加关键帧、属性时间与数值编辑", async () => {
  await clickSelector(".motion-track-name", 0);
  await seekLane(0.25);
  assert.match(await cdp.evaluate(`document.querySelector(".motion-time").textContent`), /1\.50s/);
  await clickText(".motion-transport button", "添加关键帧");
  assert.equal((await keyTimes()).length, 3);
  const numberInputs = `.motion-transport .el-input-number input`;
  await setInput(numberInputs, "0.35", 0);
  await setInput(numberInputs, "12", 1);
  const times = await keyTimes();
  assert.ok(Math.abs(times[1] - 0.35) < 0.002, JSON.stringify(times));
  assert.equal(await cdp.evaluate(`document.querySelectorAll(${JSON.stringify(numberInputs)})[1].value`), "12");
  await doubleClickLane(0.6);
  assert.equal((await keyTimes()).length, 4);
});

await test("框选、复制、跨轨粘贴与播放头对齐", async () => {
  await boxSelect(0.3, 0.65, 0);
  assert.equal(await cdp.evaluate(`document.querySelectorAll(".motion-track:nth-child(1) .motion-key.active").length`), 2);
  await clickText(".motion-transport button", "复制");
  await clickSelector(".motion-track-name", 1);
  await seekLane(0.1, 1);
  await clickText(".motion-transport button", "粘贴");
  assert.equal((await keyTimes(1)).length, 4);
  const times = await keyTimes(1);
  assert.ok(Math.abs(times[1] - 0.1) < 0.002, JSON.stringify(times));
  assert.ok(Math.abs(times[2] - 0.35) < 0.002, JSON.stringify(times));
});

await test("多帧成组拖动与批量删除", async () => {
  await boxSelect(0.3, 0.65, 0);
  const before = (await keyTimes()).filter((time) => time >= 0.29 && time <= 0.66);
  await dragSelected(0.05, 0);
  const after = (await keyTimes()).filter((time) => time >= 0.34 && time <= 0.71);
  assert.equal(after.length, before.length);
  for (let index = 0; index < before.length; index += 1) {
    assert.ok(Math.abs(after[index] - before[index] - 0.05) < 0.01, `${before} -> ${after}`);
  }
  await clickText(".motion-transport button", "删除");
  assert.equal((await keyTimes()).length, 2);
});

await test("至少保留两个关键帧的删除保护", async () => {
  await boxSelect(0, 1, 0);
  await clickText(".motion-transport button", "删除");
  assert.equal((await keyTimes()).length, 2);
  await waitFor(`[...document.querySelectorAll(".el-message")].some((node) => node.textContent.includes("至少保留两个"))`);
});

await test("播放、暂停、非循环到尾与循环回绕", async () => {
  await clickText(".motion-transport button", "播放");
  await sleep(350);
  await clickText(".motion-transport button", "暂停");
  const paused = await cdp.evaluate(`document.querySelector(".motion-time").textContent`);
  await sleep(200);
  assert.equal(await cdp.evaluate(`document.querySelector(".motion-time").textContent`), paused);
  await setInput(".motion-toolbar .el-input-number input", "0.2");
  await seekLane(0.9, 0);
  await clickText(".motion-transport button", "播放");
  await sleep(350);
  assert.equal(await cdp.evaluate(`document.querySelector(".motion-time").textContent`), "0.20s / 0.20s");
  await clickSelector(".motion-toolbar .el-switch", 0);
  await seekLane(0.9, 0);
  await clickText(".motion-transport button", "播放");
  await sleep(350);
  assert.equal(await cdp.evaluate(`document.querySelector(".motion-transport button").textContent.trim()`), "暂停");
  await clickText(".motion-transport button", "暂停");
  await clickSelector(".motion-toolbar .el-switch", 0);
  await setInput(".motion-toolbar .el-input-number input", "2");
});

await test("线性插值导出、计数、动作列表自动刷新", async () => {
  await clickSelector(".motion-toolbar .el-select", 2);
  await clickText(".el-select-dropdown__item", "线性");
  await setInput('input[placeholder="动作名"]', "E2E线性动作");
  await clickText(".motion-toolbar button", "导出动作");
  await waitFor(`window.__motionTest.saved.length === 1`);
  const saved = await cdp.evaluate(`window.__motionTest.saved[0].parsed`);
  assert.equal(saved.Meta.Duration, 2);
  assert.equal(saved.Meta.CurveCount, 2);
  assert.equal(saved.Meta.TotalSegmentCount, 4);
  assert.equal(saved.Meta.TotalPointCount, 6);
  for (const curve of saved.Curves) {
    for (let position = 2; position < curve.Segments.length; position += 3) {
      assert.equal(curve.Segments[position], 0);
    }
  }
  assert.ok(await cdp.evaluate(`window.__motionTest.motions.includes("E2E线性动作")`));
  assert.ok(await cdp.evaluate(`window.__motionTest.calls.some((call, index, calls) => call.cmd === "save_motion3" && calls.slice(index + 1).some((later) => later.cmd === "get_live2d_state"))`));
});

await test("空动作名不会导出", async () => {
  await setInput('input[placeholder="动作名"]', "");
  await clickText(".motion-toolbar button", "导出动作");
  await waitFor(`[...document.querySelectorAll(".el-message")].some((node) => node.textContent.includes("请填写动作名"))`);
  assert.equal(await cdp.evaluate(`window.__motionTest.saved.length`), 1);
});

await test("现有 IDLE 导入与再导出", async () => {
  await clickSelector(".motion-toolbar .el-select", 1);
  await clickText(".el-select-dropdown__item", "IDLE");
  await waitFor(`document.querySelectorAll(".motion-track").length === 21`);
  assert.equal(await cdp.evaluate(`document.querySelectorAll(".motion-key").length`), 539);
  assert.match(await cdp.evaluate(`document.querySelector(".motion-time").textContent`), /5\.98s/);
  await setInput('input[placeholder="动作名"]', "E2E_IDLE副本");
  await clickText(".motion-toolbar button", "导出动作");
  await waitFor(`window.__motionTest.saved.length === 2`);
  const saved = await cdp.evaluate(`window.__motionTest.saved[1].parsed`);
  assert.equal(saved.Meta.CurveCount, 21);
  assert.equal(saved.Meta.TotalSegmentCount, 518);
  assert.equal(saved.Meta.TotalPointCount, 539);
  assert.ok(saved.Curves.every((curve) => curve.Segments.at(-2) <= saved.Meta.Duration));
});

await test("映射配置、按皮肤持久化与模板导出", async () => {
  await clickText(".motion-toolbar button", "动捕映射");
  await waitFor(`document.querySelectorAll(".motion-mapping-row").length === 19`);
  await setInput(".motion-mapping-row .el-input-number input", "25", 0);
  const storage = await cdp.evaluate(`localStorage.getItem("motion-capture-mapping:DeepSeek鲸鱼娘/DeepSeek")`);
  assert.equal(JSON.parse(storage).mappings.find((item) => item.key === "headX").gain, 25);
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: ARTIFACT_DIR });
  await clickText(".el-dialog button", "导出模板");
  await sleep(500);
  const file = readdirSync(ARTIFACT_DIR).find((name) => name.startsWith("motion-capture-mapping-") && name.endsWith(".json"));
  assert.ok(file, "未下载映射模板");
  const template = JSON.parse(readFileSync(resolve(ARTIFACT_DIR, file), "utf8"));
  assert.equal(template.version, 1);
  assert.equal(template.mappings.find((item) => item.key === "headX").gain, 25);
});

await test("模板导入与非法模板错误处理", async () => {
  const valid = resolve(ARTIFACT_DIR, "mapping-import.json");
  const template = JSON.parse(readFileSync(readdirSync(ARTIFACT_DIR).filter((name) => name.startsWith("motion-capture-mapping-")).map((name) => resolve(ARTIFACT_DIR, name))[0], "utf8"));
  template.filter.beta = 2.5;
  template.mappings.find((item) => item.key === "headX").gain = 18;
  writeFileSync(valid, JSON.stringify(template));
  await upload('.motion-editor input[type="file"][accept*="json"]', valid);
  await waitFor(`JSON.parse(localStorage.getItem("motion-capture-mapping:DeepSeek鲸鱼娘/DeepSeek")).filter.beta === 2.5`);
  assert.equal(JSON.parse(await cdp.evaluate(`localStorage.getItem("motion-capture-mapping:DeepSeek鲸鱼娘/DeepSeek")`)).mappings.find((item) => item.key === "headX").gain, 18);
  const invalid = resolve(ARTIFACT_DIR, "mapping-invalid.json");
  writeFileSync(invalid, "{not json");
  await upload('.motion-editor input[type="file"][accept*="json"]', invalid);
  await waitFor(`[...document.querySelectorAll(".el-message")].some((node) => node.textContent.includes("模板导入失败"))`);
  assert.equal(JSON.parse(await cdp.evaluate(`localStorage.getItem("motion-capture-mapping:DeepSeek鲸鱼娘/DeepSeek")`)).filter.beta, 2.5);
  await screenshot("mapping-dialog");
  await clickSelector(".el-dialog__close", 0);
});

await test("非法视频输入显示错误且不中断页面", async () => {
  const invalid = resolve(ARTIFACT_DIR, "invalid-video.mp4");
  writeFileSync(invalid, "not a video");
  await upload('.motion-editor input[type="file"][accept="video/*"]', invalid);
  await waitFor(`[...document.querySelectorAll(".el-message")].some((node) => node.textContent.includes("视频动捕失败"))`, 15000);
  assert.equal(await cdp.evaluate(`document.querySelector(".motion-toolbar button").disabled`), false);
});

if (!VIDEO || !existsSync(VIDEO)) {
  results.push({ name: "真实 MediaPipe 人脸与全身视频动捕", status: "skipped", reason: "未提供 MOTION_TEST_VIDEO" });
  console.log("SKIP 真实 MediaPipe 人脸与全身视频动捕（未提供视频）");
} else await test("真实 MediaPipe 人脸与全身视频动捕", async () => {
  await upload('.motion-editor input[type="file"][accept="video/*"]', VIDEO);
  await waitFor(`document.querySelector(".motion-toolbar button").textContent.includes("识别中")`, 15000);
  await waitFor(`!document.querySelector(".motion-toolbar button").textContent.includes("识别中")`, 180000);
  const message = await cdp.evaluate(`[...document.querySelectorAll(".el-message")].map((node) => node.textContent).join("\\n")`);
  assert.ok(!message.includes("视频动捕失败"), message);
  assert.ok(await cdp.evaluate(`document.querySelectorAll(".motion-track").length >= 5`));
  const ids = await cdp.evaluate(`[...document.querySelectorAll(".motion-track-name")].map((node) => node.textContent.trim())`);
  assert.ok(ids.some((id) => /AngleX|胸腔/.test(id)), JSON.stringify(ids));
  await screenshot("video-capture-result");
});

await screenshot("motion-editor-final");
const report = {
  startedAt: new Date().toISOString(),
  appUrl: APP_URL,
  results,
  exceptions,
  summary: {
    passed: results.filter((item) => item.status === "passed").length,
    failed: results.filter((item) => item.status === "failed").length,
    skipped: results.filter((item) => item.status === "skipped").length,
  },
};
writeFileSync(resolve(ARTIFACT_DIR, "e2e-report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.summary));
cdp.close();
if (report.summary.failed) process.exitCode = 1;
