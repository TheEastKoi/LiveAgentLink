import test from "node:test";
import assert from "node:assert/strict";

import { DanceQueueEngine } from "../src/avatar/plugins/danceQueue.ts";
import { audioBeatEngine, BeatDetector } from "../src/avatar/audio/beat.ts";
import { createBehaviorStep, createBehaviorTrigger, normalizeBehaviorSettings } from "../src/avatar/behaviors/types.ts";
import { extractGiftMenuItems } from "../src/avatar/plugins/giftMenu.ts";

test("DanceQueueEngine 支持 FIFO、VIP 插队不打断当前曲目与双窗口同 taskId 去重", () => {
  const started = [];
  let stopped = 0;
  const queue = new DanceQueueEngine({
    onStartDance: (item) => started.push(item),
    onStopDance: () => {
      stopped += 1;
    },
  });

  const d1 = queue.enqueue({ danceId: "d1", danceName: "极乐净土", requestedBy: "路人A" }, 1000);
  const d2 = queue.enqueue({ danceId: "d2", danceName: "科目三", requestedBy: "路人B" }, 1010);
  const vip = queue.enqueue({ danceId: "d3", danceName: "爱你", requestedBy: "榜一大哥", priority: true }, 1020);
  assert.ok(d1 && d2 && vip);
  assert.equal(started.length, 1);
  assert.equal(started[0].id, d1.id);

  // 双渲染窗口同一支舞先后触发两次 ended（相同 taskId）-> 严格只切一次到 VIP 曲目
  assert.equal(queue.onEnded(d1.id, "d1"), true);
  assert.equal(queue.onEnded(d1.id, "d1"), false);
  assert.equal(started.length, 2);
  assert.equal(started[1].id, vip.id);

  // 切到下一首普通曲目
  queue.skip();
  assert.equal(started.length, 3);
  assert.equal(started[2].id, d2.id);

  queue.clear();
  assert.equal(stopped, 1);
  assert.equal(queue.snapshot().current, null);
  assert.equal(queue.snapshot().queue.length, 0);
});

test("BeatDetector 低频突峰识别节拍并在静音期衰减归零", () => {
  const detector = new BeatDetector();
  // 前置静音基线
  for (let i = 0; i < 5; i += 1) {
    const f = detector.sampleEnergy(0.05, 1000 + i * 20);
    assert.equal(f.isBeat, false);
  }
  // 构造 40-180Hz 强鼓点频谱（fftSize=512, sampleRate=48000 -> binHz=93.75 -> idx=1..2）
  const bins = new Uint8Array(256);
  bins[1] = 240;
  bins[2] = 225;
  const hit = detector.sampleSpectrum(bins, 48_000, 512, 1200);
  assert.equal(hit.isBeat, true);
  assert.ok(hit.beatPulse >= 0.6);
  assert.ok(hit.beatLevel > 0.5);

  // 静音持续 2 秒后衰减回落
  let last = hit;
  for (let t = 1250; t <= 3250; t += 50) {
    last = detector.sampleEnergy(0, t);
  }
  assert.ok(last.beatPulse < 0.02);
  assert.ok(last.beatLevel < 0.02);
});

test("audioBeatEngine 联动点歌台：应用内音乐优先、外部系统环回可驱动节拍且开关控制归零", () => {
  const frames = [];
  audioBeatEngine.configureHost({ emitBeat: (f) => frames.push(f) });
  audioBeatEngine.setInAppSongActive(false);
  audioBeatEngine.setEnabled(true);

  const f1 = audioBeatEngine.sampleExternalEnergy(0.85, 5000);
  assert.equal(f1.isBeat, true);
  assert.ok(f1.beatLevel > 0.5);
  assert.ok(frames.length >= 1);

  // 点歌台应用内音乐接管时，忽略外部系统采集防双倍叠加
  audioBeatEngine.setInAppSongActive(true, "晴天");
  assert.equal(audioBeatEngine.getBgmState().inAppSongActive, true);
  assert.equal(audioBeatEngine.getBgmState().inAppSongTitle, "晴天");
  const blocked = audioBeatEngine.sampleExternalEnergy(0.9, 5300);
  assert.equal(blocked.beatLevel, 0);
  assert.equal(blocked.isBeat, false);

  // 关闭应用内音乐 + clearBeat 广播归零帧
  audioBeatEngine.setInAppSongActive(false);
  audioBeatEngine.clearBeat();
  assert.deepEqual(frames[frames.length - 1], { beatLevel: 0, beatPulse: 0, isBeat: false });

  // 关闭音画律动开关后外部能量不产生节拍
  audioBeatEngine.setEnabled(false);
  const offFrame = audioBeatEngine.sampleExternalEnergy(0.95, 6000);
  assert.equal(offFrame.beatLevel, 0);
  audioBeatEngine.setEnabled(true);
});

test("BehaviorSettings 与 giftMenu 正确序列化和摘要 throw / prop 动作", () => {
  const throwStep = createBehaviorStep("throw");
  assert.equal(throwStep.throwAssetId, "tomato");
  const propStep = createBehaviorStep("prop");
  assert.equal(propStep.propId, "crown");

  const trig = Object.assign(createBehaviorTrigger("gift"), {
    id: "t-throw",
    label: "丢番茄",
    match: "番茄",
    steps: [
      { ...throwStep, throwAssetId: "boba", throwMode: "feed", throwCount: 2 },
      { ...propStep, propId: "crown", durationMs: 6000 },
    ],
  });

  const normalized = normalizeBehaviorSettings({ enabled: true, triggers: [trig] });
  assert.equal(normalized.triggers[0].steps[0].throwAssetId, "boba");
  assert.equal(normalized.triggers[0].steps[0].throwMode, "feed");
  assert.equal(normalized.triggers[0].steps[1].propId, "crown");

  const items = extractGiftMenuItems(normalized.triggers, { maxItems: 6, showKeywords: true });
  assert.equal(items.length, 1);
  assert.equal(items[0].icon, "🎯");
  assert.equal(items[0].summary, "投喂美食 + 佩戴限时贴纸");
});
