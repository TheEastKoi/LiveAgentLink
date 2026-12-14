import test from "node:test";
import assert from "node:assert/strict";

import { ThrowablePhysicsEngine } from "../src/avatar/physics/throwable.ts";
import { PropsController } from "../src/avatar/props/controller.ts";
import { AvatarActingController, defaultSettings } from "../src/avatar/acting/AvatarActingController.ts";
import { VitalityEngine } from "../src/avatar/vitality.ts";

test("ThrowablePhysicsEngine hit 碰撞头部产生后仰冲量并最终回落销毁", () => {
  const engine = new ThrowablePhysicsEngine();
  const anchor = { centerX: 400, footY: 520, height: 420 };
  engine.spawn({ assetId: "tomato", mode: "hit", count: 1 }, 800, 600, anchor, 1000);
  assert.equal(engine.isActive(), true);

  let hitEvents = [];
  for (let i = 1; i <= 45; i += 1) {
    const events = engine.step(1 / 60, 800, 600, anchor, 1000 + i * 16);
    hitEvents.push(...events);
  }
  assert.equal(hitEvents.length, 1);
  assert.equal(hitEvents[0].mode, "hit");
  assert.ok((hitEvents[0].impulse.eyeCloseMs ?? 0) > 0);
  assert.ok(Math.abs(hitEvents[0].impulse.angleX ?? 0) > 0.2);

  // 持续推进直到弹飞出界且撞击星芒消失，自动停帧
  for (let i = 46; i <= 260; i += 1) {
    engine.step(1 / 60, 800, 600, anchor, 1000 + i * 16);
  }
  assert.equal(engine.isActive(), false);
});

test("ThrowablePhysicsEngine feed 喂食嘴部产生咀嚼冲量并自动停帧", () => {
  const engine = new ThrowablePhysicsEngine();
  const anchor = { centerX: 400, footY: 520, height: 420 };
  engine.spawn({ assetId: "boba", mode: "feed", count: 1 }, 800, 600, anchor, 2000);
  assert.equal(engine.isActive(), true);

  let feedEvents = [];
  for (let i = 1; i <= 50; i += 1) {
    const events = engine.step(1 / 60, 800, 600, anchor, 2000 + i * 16);
    feedEvents.push(...events);
  }
  assert.equal(feedEvents.length, 1);
  assert.equal(feedEvents[0].mode, "feed");
  assert.ok((feedEvents[0].impulse.chewMs ?? 0) > 0);

  for (let i = 51; i <= 260; i += 1) {
    engine.step(1 / 60, 800, 600, anchor, 2000 + i * 16);
  }
  assert.equal(engine.isActive(), false);
});

test("PropsController 支持同槽位替换、情绪气泡 3.5s 冷却与困倦 zzz 状态", () => {
  const props = new PropsController();
  props.activate({ propId: "crown", durationMs: 5000 }, 10_000);
  props.activate({ propId: "cat_ears", durationMs: 5000 }, 10_100);
  let active = props.sample(10_500);
  assert.equal(active.length, 1);
  assert.equal(active[0].propId, "cat_ears");

  // 情绪冒泡 + 冷却防刷屏
  assert.equal(props.notifyEmotion("curious", 0.8, 11_000), "question");
  assert.equal(props.notifyEmotion("happy", 0.8, 12_000), null);
  assert.equal(props.notifyEmotion("happy", 0.8, 15_000), "heart");

  // 困倦自动挂上 sleepy，解除后清除
  props.setSleepy(true, 16_000);
  active = props.sample(16_100);
  assert.ok(active.some((item) => item.propId === "sleepy"));
  props.setSleepy(false, 17_000);
  active = props.sample(17_100);
  assert.ok(!active.some((item) => item.propId === "sleepy"));

  // 超期后自然清空
  assert.equal(props.sample(30_000).length, 0);
});

test("AvatarActingController 支持受击/咀嚼冲量、音频律动与困倦闭眼，且不受主开关禁用影响", () => {
  const ids = [
    "ParamAngleX",
    "ParamAngleY",
    "ParamAngleZ",
    "ParamEyeLOpen",
    "ParamEyeROpen",
    "ParamBodyAngleX",
  ];
  const params = new Map(ids.map((id) => [id, id.includes("Eye") ? 1 : 0]));
  const fakeModel = {
    model: {
      getModel: () => ({
        parameters: {
          ids,
          count: ids.length,
          minimumValues: ids.map((id) => (id.includes("Eye") ? 0 : -30)),
          maximumValues: ids.map((id) => (id.includes("Eye") ? 1 : 30)),
          defaultValues: ids.map((id) => (id.includes("Eye") ? 1 : 0)),
        },
      }),
    },
    getParameterValue: (id) => params.get(id) ?? (id.includes("Eye") ? 1 : 0),
    setParameterRaw: (id, val) => {
      params.set(id, val);
    },
  };

  const settings = defaultSettings();
  settings.enabled = false;
  const controller = new AvatarActingController(settings);
  controller.rebuildProfile("demo", fakeModel);

  controller.applyImpulse({ angleX: 0.9, angleY: 0.5, bodyX: 0.4, eyeCloseMs: 220, durationMs: 580 }, 5000);
  for (let i = 1; i <= 6; i += 1) {
    controller.update({ nowMs: 5000 + i * 16, speech: "idle", mouthOpen: 0, beatLevel: 0.9, sleepyFactor: 0 });
  }
  const pose = controller.currentHeadPose();
  assert.ok(Math.abs(pose.yaw) > 0.05 || Math.abs(pose.pitch) > 0.05);

  controller.applyImpulse({ angleY: 0.16, chewMs: 920, durationMs: 420 }, 6000);
  assert.ok(controller.currentChewMouth(6150) > 0.05);

  for (let i = 1; i <= 15; i += 1) {
    controller.update({ nowMs: 7500 + i * 32, speech: "idle", mouthOpen: 0, beatLevel: 0, sleepyFactor: 1 });
  }
  assert.ok((params.get("ParamEyeLOpen") ?? 1) < 0.7);
});

test("VitalityEngine 120s 保护期后缓慢衰减进困倦，互动触发回血苏醒与满格觉醒", () => {
  let revived = 0;
  let awakened = 0;
  const engine = new VitalityEngine(
    {
      onRevived: () => {
        revived += 1;
      },
      onAwakened: () => {
        awakened += 1;
      },
    },
    1000,
  );
  engine.setEnergy(22, 1000);
  // 120s 保护期内能量不衰减也不犯困（允许在表现态间自然切换）
  const snapInGrace = engine.tick(110_000);
  assert.notEqual(snapInGrace.status, "sleepy");
  assert.equal(snapInGrace.sleepyFactor, 0);
  assert.equal(snapInGrace.energy, 22);
  // 超出 120s 保护期并持续闲置 99s -> 缓慢掉入 <15 困倦区间
  const sleepy = engine.tick(220_000);
  assert.equal(sleepy.status, "sleepy");
  assert.ok(sleepy.sleepyFactor > 0.2);

  // 投喂高能互动立即唤醒（>=40 触发 onRevived）
  const afterFeed = engine.recordInteraction("feed", 3, 221_000);
  assert.equal(revived, 1);
  assert.equal(afterFeed.status, "normal");

  // 再补满至 100 -> 觉醒
  const peak = engine.recordInteraction("gift", 20, 222_000);
  assert.equal(peak.status, "awakened");
  assert.equal(awakened, 1);
});
