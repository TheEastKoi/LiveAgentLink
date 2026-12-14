import test from "node:test";
import assert from "node:assert/strict";

import { AvatarActingController, defaultSettings } from "../src/avatar/acting/AvatarActingController.ts";
import { buildGiftChoreographyResources } from "../src/avatar/behaviors/aiChoreographer.ts";
import { normalizeBehaviorStep, VITALITY_STEP_OPTIONS } from "../src/avatar/behaviors/types.ts";
import { CAMERA_FX_ACTIONS, CameraFxController } from "../src/avatar/camera/fx.ts";
import { AVATAR_EFFECTS } from "../src/avatar/effects.ts";
import {
  deriveHeadAndMouthAnchor,
  normalizeThrowableAssetId,
  resolveThrowableAsset,
  THROWABLE_ASSETS,
  ThrowablePhysicsEngine,
} from "../src/avatar/physics/throwable.ts";
import { danceQueueManager, extractDanceRequestQuery } from "../src/avatar/plugins/danceQueue.ts";
import { summarizeStep } from "../src/avatar/plugins/giftMenu.ts";
import { PropsController } from "../src/avatar/props/controller.ts";
import { GestureLayer } from "../src/avatar/acting/gestures.ts";
import { FlameOverrideController } from "../src/avatar/flame/override.ts";
import { defaultFlameConfig } from "../src/avatar/flame/types.ts";
import {
  defaultGoalBarConfig,
  defaultGoalBarFeverFlameConfig,
  FeverDanceCycler,
} from "../src/avatar/plugins/goalBar.ts";
import { shouldStartPcmStream } from "../src/speech.ts";
import { PendingSubtitleSync } from "../src/live-assistant/subtitleSync.ts";
import {
  EXPRESSIVE_MOOD_POOL,
  VITALITY_STATE_CATALOG,
  VITALITY_VISUAL_THEMES,
  VitalityEngine,
} from "../src/avatar/vitality.ts";

function fakeActingModel(ids) {
  const written = new Map();
  const n = ids.length;
  return {
    written,
    model: {
      model: {
        getModel: () => ({
          parameters: {
            ids,
            count: n,
            minimumValues: Array.from({ length: n }, () => -1),
            maximumValues: Array.from({ length: n }, () => 1),
            defaultValues: Array.from({ length: n }, () => 0),
          },
        }),
      },
      getParameterValue: (id) => written.get(id) ?? 0,
      setParameterRaw: (id, value) => {
        written.set(id, value);
      },
    },
  };
}

test("VitalityEngine 支持 11 种活体状态切换、临时状态到期回落与投喂解除饿态", () => {
  assert.equal(VITALITY_STATE_CATALOG.length, 11);
  const engine = new VitalityEngine({}, 10_000);

  for (const meta of VITALITY_STATE_CATALOG) {
    const snap = engine.setState(meta.id, 15_000, 10_000);
    assert.equal(snap.status, meta.id);
    assert.equal(snap.statusLabel, meta.label);
  }

  // 切换到「馋嘴求投喂」并在投喂后立即解除饿态
  const hungry = engine.setState("hungry", 20_000, 20_000);
  assert.equal(hungry.status, "hungry");
  assert.ok(hungry.moodRemainingMs > 0);
  const afterFeed = engine.recordInteraction("feed", 1, 22_000);
  assert.notEqual(afterFeed.status, "hungry");

  // 切换到「得意臭屁」，超过 durationMs 后自动回落到常规能量档
  engine.setState("proud", 10_000, 30_000);
  assert.equal(engine.snapshot(35_000).status, "proud");
  const expired = engine.tick(41_000);
  assert.notEqual(expired.status, "proud");
});

test("PropsController 与 BehaviorStep 完整支持全部新增活体状态且跨槽位切换绝不串态", () => {
  assert.equal(VITALITY_STEP_OPTIONS.length, 13);
  for (const meta of VITALITY_STATE_CATALOG) {
    const mappedAction = meta.id === "awakened" ? "awaken" : meta.id;
    assert.ok(
      VITALITY_STEP_OPTIONS.some((opt) => opt.id === mappedAction),
      `VITALITY_STEP_OPTIONS 缺少状态 ${meta.id}`,
    );
  }
  for (const opt of VITALITY_STEP_OPTIONS) {
    const step = normalizeBehaviorStep({ kind: "vitality", vitalityAction: opt.id });
    assert.equal(step?.vitalityAction, opt.id);
  }

  const props = new PropsController();
  // halo 槽（dizzy_stars）切到 bubble 槽（hungry）时必须先清理 dizzy_stars，不能同时存在两个
  props.setVitalityStatus("dizzy", 1000);
  assert.deepEqual(
    props.sample(1100).map((p) => p.propId),
    ["dizzy_stars"],
  );

  props.setVitalityStatus("hungry", 1500);
  assert.deepEqual(
    props.sample(1600).map((p) => p.propId),
    ["hungry"],
  );

  // 再切到 proud（eyes 槽），hungry 必须清除
  props.setVitalityStatus("proud", 2000);
  assert.deepEqual(
    props.sample(2100).map((p) => p.propId),
    ["proud"],
  );

  // 再切到 focused（crown 槽），proud（eyes 槽）必须清除
  props.setVitalityStatus("focused", 2200);
  assert.deepEqual(
    props.sample(2300).map((p) => p.propId),
    ["focused"],
  );

  // 再切到 awakened（同 crown 槽），确保平滑接替
  props.setVitalityStatus("awakened", 2500);
  assert.deepEqual(
    props.sample(2600).map((p) => p.propId),
    ["crown"],
  );

  // 回到 normal 时，所有活体状态挂件归零
  props.setVitalityStatus("normal", 3000);
  assert.equal(props.sample(3100).length, 0);

  // 墨镜再次点击支持立即摘除（toggle: true）
  props.activate({ propId: "sunglasses", durationMs: 10_000, toggle: true }, 4000);
  assert.equal(props.sample(4050).some((p) => p.propId === "sunglasses"), true);
  props.activate({ propId: "sunglasses", durationMs: 10_000, toggle: true }, 4100);
  assert.equal(props.sample(4150).some((p) => p.propId === "sunglasses"), false);
});

test("ThrowablePhysicsEngine 与 THROWABLE_ASSETS、AVATAR_EFFECTS、行为插件/AI编排白名单完全同步", () => {
  assert.equal(THROWABLE_ASSETS.length, 11);
  assert.equal(THROWABLE_ASSETS.some((a) => a.id === "confetti_bomb"), false);
  // 旧配置 confetti_bomb 平滑回落到 star，不崩溃
  assert.equal(normalizeThrowableAssetId("confetti_bomb"), "star");

  const physics = new ThrowablePhysicsEngine();
  const anchor = { centerX: 200, footY: 420, height: 320 };
  for (const id of ["lollipop", "riceball", "water", "rose"]) {
    assert.equal(normalizeThrowableAssetId(id), id);
    physics.spawn({ assetId: id, count: 1 }, 400, 480, anchor, 1000);
  }
  assert.equal(physics.isActive(), true);

  // 粒子爆发 & AI 编排白名单同步包含 fireworks（放烟花）
  assert.ok(AVATAR_EFFECTS.some((e) => e.id === "fireworks" && e.label === "放烟花"));
  const catalog = buildGiftChoreographyResources({ platform: "douyin" });
  assert.ok(catalog.bursts.some((b) => b.id === "fireworks" && b.label === "放烟花"));
  assert.equal(catalog.vitalityActions.length, 13);
  assert.equal(catalog.throwables.length, 11);

  // 行为步骤完整保留 throwMode: "kiss"、burst: "fireworks"、vitality: "normal" 且摘要文案准确
  const kissStep = normalizeBehaviorStep({ kind: "throw", throwAssetId: "rose", throwMode: "kiss" });
  assert.equal(kissStep?.throwMode, "kiss");
  assert.equal(summarizeStep(kissStep), "甜蜜飞吻");

  const fwStep = normalizeBehaviorStep({ kind: "burst", effect: "fireworks", durationMs: 3600 });
  assert.equal(fwStep?.effect, "fireworks");
  assert.equal(summarizeStep(fwStep), "放烟花");

  const normalStep = normalizeBehaviorStep({ kind: "vitality", vitalityAction: "normal" });
  assert.equal(normalStep?.vitalityAction, "normal");
  assert.equal(summarizeStep(normalStep), "恢复日常待机");
});

test("AvatarActingController 为新增活体状态输出区分性微表情并保护 AI 语音主计划不被瞬时动作覆盖", () => {
  const settings = defaultSettings();
  settings.enabled = true;
  settings.idleLifeEnabled = false;
  const controller = new AvatarActingController(settings);

  const { written, model } = fakeActingModel([
    "ParamAngleX",
    "ParamAngleY",
    "ParamAngleZ",
    "ParamBrowLY",
    "ParamBrowRY",
    "ParamMouthForm",
    "ParamEyeLOpen",
    "ParamEyeROpen",
  ]);
  controller.rebuildProfile("m-test", model, {});

  // 验证 proud(仰头微笑) vs pout(偏头嘟嘴) 区分明显
  controller.update({
    nowMs: 1000,
    speech: "idle",
    vitalityStatus: "proud",
    vitalityIntensity: 1,
  });
  const proudPitch = written.get("ParamAngleY") ?? 0;
  const proudMouth = written.get("ParamMouthForm") ?? 0;

  controller.update({
    nowMs: 1200,
    speech: "idle",
    vitalityStatus: "pout",
    vitalityIntensity: 1,
  });
  const poutMouth = written.get("ParamMouthForm") ?? 0;
  assert.ok(proudPitch > 0 && proudMouth > poutMouth);

  // 音画冲突保护测试：正式 AI 任务说话期间收到 prereact-/plugin- 瞬时计划，不应顶掉主 AI 节拍任务
  controller.applyPlan(
    "ai-task-101",
    {
      gaze: "audience",
      gesture: "nod",
      beats: [{ at: 0.5, action: "emphasize", strength: 0.8 }],
    },
    "happy",
    0.85,
  );
  controller.update({ nowMs: 1300, speech: "speaking", mouthOpen: 0.4 });
  controller.setSpeechDuration("ai-task-101", 6000);
  assert.ok(controller.currentVitalityMouth(1300, "hungry", 1) > 0.05);
  assert.equal(controller.currentVitalityMouth(1300, "focused", 1), 0);

  // 突发礼物的瞬时预反应与插件触发到达
  controller.applyPlan(
    "prereact-999",
    { gaze: "audience", gesture: "excitedBounce", beats: [{ at: 0.15, action: "emphasize", strength: 0.7 }] },
    "surprised",
    0.8,
  );
  controller.applyPlan(
    "plugin-888",
    { gaze: "left", gesture: "shake", beats: [] },
    "pout",
    0.9,
  );

  // 设置 AI 进度到 0.6，若主任务未被覆盖，此处 beats 仍可正常推进到 0.5 节点并保持说话情绪不跳变成 pout
  controller.setSpeechProgress("ai-task-101", 0.6);
  controller.update({ nowMs: 1400, speech: "speaking", mouthOpen: 0.5 });
  assert.ok((written.get("ParamMouthForm") ?? 0) >= 0);
});

test("11 种活体视觉主题唯一、头嘴锚点位于上部头部、飞吻吸收不弹飞、推脸特写从容停留", () => {
  // 1. 全部 11 种活体视觉主题具备独立 stageClass 与 motif
  const motifs = new Set();
  const stageClasses = new Set();
  for (const meta of VITALITY_STATE_CATALOG) {
    const theme = VITALITY_VISUAL_THEMES[meta.id];
    assert.ok(theme, `missing theme for ${meta.id}`);
    motifs.add(theme.motif);
    stageClasses.add(theme.stageClass);
  }
  assert.equal(motifs.size, 11);
  assert.equal(stageClasses.size, 11);

  // 2. 校准后的头部/嘴部锚点落在全身顶部 20% 内，不再偏移到胸口
  const anchor = { centerX: 400, footY: 500, height: 400 };
  const topY = anchor.footY - anchor.height;
  const head = deriveHeadAndMouthAnchor(anchor);
  assert.ok(head.headY < topY + anchor.height * 0.15);
  assert.ok(head.mouthY < topY + anchor.height * 0.2);
  assert.ok(head.mouthY > head.headY);

  // 3. rose 默认模式为 kiss，飞入中心后触发柔和 kiss 吸收事件，绝不走 hit 弹飞
  assert.equal(resolveThrowableAsset("rose").defaultMode, "kiss");
  const engine = new ThrowablePhysicsEngine();
  engine.spawn({ assetId: "rose", count: 1 }, 800, 600, anchor, 1000);
  let kissEvent = null;
  for (let ms = 1016; ms <= 2200; ms += 16) {
    const impacts = engine.step(0.016, 800, 600, anchor, ms);
    if (impacts.length > 0) {
      kissEvent = impacts[0];
      break;
    }
  }
  assert.equal(kissEvent?.mode, "kiss");
  assert.equal(kissEvent?.impulse.eyeCloseMs, undefined);

  // 4. 推脸特写默认时长 >= 3000ms，在 1.6s(t=0.5) 处保持清晰推近停留
  const zoomDef = CAMERA_FX_ACTIONS.find((a) => a.id === "zoom_punch");
  assert.ok((zoomDef?.defaultDurationMs ?? 0) >= 3000);
  const cam = new CameraFxController();
  cam.trigger({ action: "zoom_punch", strength: 1.0, durationMs: 3200 }, 1000);
  const midFrame = cam.sample(2600);
  assert.equal(midFrame.active, true);
  assert.ok(midFrame.zoomOffset > 0.25);
});

test("跳舞期间强制关闭活力状态且暂停衰减，同时观众弹幕点舞精确入队并带防刷屏冷却", () => {
  // 1. 犯困或处于临时状态时开始跳舞，应立刻切回 normal 并清空 sleepyFactor / stateIntensity
  const engine = new VitalityEngine({}, 10_000);
  engine.setState("sleepy", 0, 10_000);
  assert.equal(engine.snapshot(10_100).status, "sleepy");
  const snapDancing = engine.setDancing(true, 11_000);
  assert.equal(snapDancing.status, "normal");
  assert.equal(snapDancing.sleepyFactor, 0);
  assert.equal(snapDancing.stateIntensity, 0);

  // 跳舞 60 秒期间不会衰减掉回 sleepy
  const midDance = engine.tick(71_000);
  assert.equal(midDance.status, "normal");
  assert.equal(midDance.sleepyFactor, 0);

  // 舞毕后重新开始 20s 保护倒计时
  const snapAfter = engine.setDancing(false, 72_000);
  assert.equal(snapAfter.status, "normal");

  // 2. 弹幕点舞关键词提取与入队冷却校验
  assert.equal(extractDanceRequestQuery("点舞 恋爱条件"), "恋爱条件");
  assert.equal(extractDanceRequestQuery("排舞: KDA"), "KDA");
  assert.equal(extractDanceRequestQuery("今天天气真好"), "");

  const started = [];
  danceQueueManager.configureHost({
    startDance: (id) => started.push(id),
    stopDance: () => {},
    pushState: () => {},
    resolveDanceName: (q) =>
      q.toLowerCase().includes("kda")
        ? { id: "dance-mx0xpanl", name: "KDA卡莎8s" }
        : q.includes("傻狗")
          ? { id: "dance-mx255vkt", name: "傻狗摇" }
          : null,
  });
  danceQueueManager.syncDecorations([
    {
      id: "dq-1",
      kind: "plugin",
      name: "舞蹈点播台",
      src: "",
      effect: "",
      text: "",
      color: "#ffffff",
      fontSize: 8,
      fontFamily: "",
      strokeColor: "",
      strokeWidth: 0,
      bold: false,
      pluginId: "dance-queue",
      pluginConfig: {},
      role: "overlay",
      x: 0,
      y: 0,
      width: 25,
      height: 22,
      zIndex: 12,
      opacity: 100,
      rotation: 0,
      enabled: true,
    },
  ]);

  const itemBlocked = danceQueueManager.tryEnqueueFromChat("点舞 KDA", "鲸鱼宝", 200_000);
  assert.equal(itemBlocked, null);
  const directFrenzy = danceQueueManager.enqueue("dance-mx0xpanl", "全民狂热", 999);
  assert.equal(directFrenzy?.danceId, "dance-mx0xpanl");
  assert.equal(directFrenzy?.priority, true);
  danceQueueManager.clear();

  danceQueueManager.syncDecorations([
    {
      id: "dq-1",
      kind: "plugin",
      name: "舞蹈点播台",
      src: "",
      effect: "",
      text: "",
      color: "#ffffff",
      fontSize: 8,
      fontFamily: "",
      strokeColor: "",
      strokeWidth: 0,
      bold: false,
      pluginId: "dance-queue",
      pluginConfig: { allowChatRequest: true },
      role: "overlay",
      x: 0,
      y: 0,
      width: 25,
      height: 22,
      zIndex: 12,
      opacity: 100,
      rotation: 0,
      enabled: true,
    },
  ]);

  const item1 = danceQueueManager.tryEnqueueFromChat("点舞 KDA", "鲸鱼宝", 200_000);
  assert.equal(item1?.danceId, "dance-mx0xpanl");
  assert.equal(item1?.requestedBy, "鲸鱼宝");
  // 6s 内连刷点舞冷却拦截
  assert.equal(danceQueueManager.tryEnqueueFromChat("点舞 傻狗摇", "路人甲", 202_000), null);
  // 过 6s 后正常排入队尾
  const item2 = danceQueueManager.tryEnqueueFromChat("排舞 傻狗摇", "路人甲", 207_000);
  assert.equal(item2?.danceId, "dance-mx255vkt");
  assert.equal(danceQueueManager.snapshot().queue.length, 1);
  danceQueueManager.clear();
});

test("shouldStartPcmStream 仅按首包后的真实解码 RTF 判断，PendingSubtitleSync 精确对齐开播时刻", () => {
  // 1. 剥离首包 1.7s prefill 后，真实 decode_RTF = 0.27 / 0.34 = 0.794 < 0.96，第 3 块即流畅流式开播
  assert.equal(
    shouldStartPcmStream({
      chunkCount: 3,
      bufferedDurationSec: 0.51,
      decodeElapsedSec: 0.27,
      decodeAudioSec: 0.34,
    }),
    true,
  );
  // 真实解码明显慢于实时（RTF = 2.94）时不零碎开播，等整句缓冲无缝播完
  assert.equal(
    shouldStartPcmStream({
      chunkCount: 4,
      bufferedDurationSec: 0.68,
      decodeElapsedSec: 1.5,
      decodeAudioSec: 0.51,
    }),
    false,
  );
  // 缓冲块不足 3 块不提前开播
  assert.equal(
    shouldStartPcmStream({
      chunkCount: 2,
      bufferedDurationSec: 0.34,
      decodeElapsedSec: 0.12,
      decodeAudioSec: 0.17,
    }),
    false,
  );

  // 2. PendingSubtitleSync：waitForTts=true 先暂存，等 onSpeechStart 时才推屏
  const emitted = [];
  const sync = new PendingSubtitleSync((text, tag, translation) => {
    emitted.push({ text, tag, translation });
  }, 0);

  sync.onSubtitle({
    taskId: "t1",
    text: "你好呀主人～",
    tag: "ai",
    waitForTts: true,
  });
  assert.equal(emitted.length, 0);
  sync.onSpeechStart("t1");
  assert.equal(emitted.length, 1);
  assert.deepEqual(emitted[0], { text: "你好呀主人～", tag: "ai", translation: undefined });

  // waitForTts=false 立即推屏
  sync.onSubtitle({
    taskId: "t2",
    text: "纯字幕播报",
    tag: "tts",
    waitForTts: false,
  });
  assert.equal(emitted.length, 2);

  // TTS 启动前失败时在 onSpeechEnd(ok=false) 自动放出文字不丢字
  sync.onSubtitle({
    taskId: "t3",
    text: "失败兜底字幕",
    tag: "ai",
    waitForTts: true,
  });
  assert.equal(emitted.length, 2);
  sync.onSpeechEnd("t3", false);
  assert.equal(emitted.length, 3);
  assert.equal(emitted[2].text, "失败兜底字幕");

  // 竞态：若 onSpeechStart 先于 onSubtitle 到达，onSubtitle 应立即放行
  sync.onSpeechStart("t4");
  sync.onSubtitle({
    taskId: "t4",
    text: "先声后字竞态放行",
    tag: "ai",
    waitForTts: true,
  });
  assert.equal(emitted.length, 4);

  // clearAll 清理尚未开始的挂起字幕且不再放出
  sync.onSubtitle({
    taskId: "t5",
    text: "被中断字幕",
    tag: "ai",
    waitForTts: true,
  });
  sync.clearAll();
  sync.onSpeechStart("t5");
  assert.equal(emitted.length, 4);
});

test("说话手势不产生生硬后仰双抖、充能火焰随进度递增、60秒狂热自动轮播不同舞蹈", () => {
  // 1. excitedBounce / leanIn 保持轻快点头且绝不产生抬头后仰尖峰（headPitch <= 0.15）
  const gl = new GestureLayer();
  gl.trigger("excitedBounce", 1, 1000);
  let maxPitch = -99;
  for (let ms = 1000; ms <= 2200; ms += 30) {
    const sample = gl.sample(ms);
    if ((sample.headPitch ?? 0) > maxPitch) maxPitch = sample.headPitch ?? 0;
  }
  assert.ok(maxPitch <= 0.15, `excitedBounce headPitch 过高: ${maxPitch}`);

  // 2. FlameOverrideController：强度、高度、扩散、速度、余烬与透明度随充能比例单调递增至狂热
  const ctrl = new FlameOverrideController();
  const base = defaultFlameConfig();
  ctrl.updateState({ energyRatio: 0, feverActive: false, coupleFlame: true });
  const f0 = ctrl.resolveConfig(base, 1000);
  const op0 = ctrl.resolveOpacity(0.9, true, 1000);

  ctrl.updateState({ energyRatio: 0.5, feverActive: false, coupleFlame: true });
  const f50 = ctrl.resolveConfig(base, 1000);
  const op50 = ctrl.resolveOpacity(0.9, true, 1000);

  ctrl.updateState({ energyRatio: 1.0, feverActive: true, coupleFlame: true });
  const f100 = ctrl.resolveConfig(base, 1000);
  const op100 = ctrl.resolveOpacity(0.9, true, 1000);

  assert.ok(f0.intensity < f50.intensity && f50.intensity < f100.intensity);
  assert.ok(f0.flameHeight < f50.flameHeight && f50.flameHeight < f100.flameHeight);
  assert.ok(f0.spread < f50.spread && f50.spread < f100.spread);
  assert.ok(f0.embers < f50.embers && f50.embers < f100.embers);
  assert.ok(op0 < op50 && op50 < op100);

  // 3. 默认狂热时长 = 60s（1分钟），且 FeverDanceCycler 连续切舞绝不连续重复同一支
  assert.equal(defaultGoalBarConfig().feverDurationSec, 60);
  const cycler = new FeverDanceCycler();
  const pool = ["d1", "d2", "d3"];
  const picked = [
    cycler.pickNext(pool, "d2"),
    cycler.pickNext(pool, "d2"),
    cycler.pickNext(pool, "d2"),
    cycler.pickNext(pool, "d2"),
  ];
  assert.equal(picked[0], "d2");
  for (let i = 1; i < picked.length; i += 1) {
    assert.notEqual(picked[i], picked[i - 1]);
  }
});

test("默认边缘贴光归零且联动充能火焰实时继承 GoalBar 火焰调参与不透明度", () => {
  assert.equal(defaultFlameConfig().rimGlow, 0);
  assert.equal(defaultGoalBarFeverFlameConfig().rimGlow, 0);

  const ctrl = new FlameOverrideController();
  ctrl.updateState({
    energyRatio: 0.5,
    feverActive: false,
    coupleFlame: true,
    config: {
      preset: "blue",
      layerMode: "behind",
      rimGlow: 0,
      zoneTop: 0.2,
    },
    opacity: 0.5,
  });

  // 后续仅更新节拍 beatPulse 时不能丢失之前下发的火焰配置与不透明度
  ctrl.updateState({ beatPulse: 0.4 });

  const resolved = ctrl.resolveConfig(ctrl.getCoupledBaseConfig(defaultFlameConfig()), 1000);
  assert.equal(resolved.preset, "blue");
  assert.equal(resolved.layerMode, "behind");
  assert.equal(resolved.rimGlow, 0);
  assert.equal(resolved.zoneTop, 0.2);

  // opacity: 0.5 缩放联动透明度；opacity: 0 关闭联动火焰
  const fullCtrl = new FlameOverrideController();
  fullCtrl.updateState({ energyRatio: 0.5, feverActive: false, coupleFlame: true, opacity: 1 });
  assert.ok(ctrl.resolveCoupledAmbientOpacity() > 0);
  assert.ok(
    Math.abs(ctrl.resolveCoupledAmbientOpacity() - fullCtrl.resolveCoupledAmbientOpacity() * 0.5) < 0.001,
  );

  ctrl.updateState({ opacity: 0 });
  assert.equal(ctrl.resolveCoupledAmbientOpacity(), 0);
});

test("静默 5 分钟内不易犯困并在 8 种表现态之间自动轮换且不连续重复", () => {
  let seed = 0.13;
  const detRng = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  const engine = new VitalityEngine({}, 10_000, detRng);
  const seenMoods = [];

  // 每秒推进，持续 5 分钟（300 秒）完全无互动
  for (let sec = 1; sec <= 300; sec += 1) {
    const snap = engine.tick(10_000 + sec * 1000);
    assert.notEqual(snap.status, "sleepy", `第 ${sec}s 不应过早犯困`);
    if (EXPRESSIVE_MOOD_POOL.includes(snap.status)) {
      if (seenMoods[seenMoods.length - 1] !== snap.status) {
        seenMoods.push(snap.status);
      }
    }
  }

  assert.ok(seenMoods.length >= 4, `5 分钟内至少自动轮换 4 种表现态，实际: ${seenMoods.join(",")}`);
  assert.ok(new Set(seenMoods).size >= 4, `不同表现态种类不足: ${seenMoods.join(",")}`);
  for (let i = 1; i < seenMoods.length; i += 1) {
    assert.notEqual(seenMoods[i], seenMoods[i - 1]);
  }

  // 关闭开关后停止自动轮换
  const disabledEngine = new VitalityEngine({}, 10_000, detRng);
  disabledEngine.setEnabled(false, 10_000);
  for (let sec = 1; sec <= 120; sec += 1) {
    assert.equal(disabledEngine.tick(10_000 + sec * 1000).status, "normal");
  }

  // 超过 11 分钟完全零互动才会进入犯困
  const late = engine.tick(10_000 + 700_000);
  assert.equal(late.status, "sleepy");
});
