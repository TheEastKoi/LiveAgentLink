import test from "node:test";
import assert from "node:assert/strict";

import {
  buildGiftChoreographyResources,
  buildRuleBasedBehaviorChoreography,
  buildRuleBasedGiftChoreography,
  parseAndValidateAiChoreography,
  parseAndValidateBehaviorChoreography,
  selectRepresentativeGifts,
} from "../src/avatar/behaviors/aiChoreographer.ts";
import {
  ALL_CHOREOGRAPHABLE_KINDS,
  resolveCategoryPlugins,
  resolveTriggerPlugins,
  summarizeTriggerCondition,
} from "../src/avatar/behaviors/pluginMapping.ts";
import {
  createBehaviorStep,
  createBehaviorTrigger,
  normalizeBehaviorStep,
} from "../src/avatar/behaviors/types.ts";
import { extractGiftMenuItems } from "../src/avatar/plugins/giftMenu.ts";

test("BehaviorStep 支持 vitality 与 plugin_fx 的创建、归一化与菜单摘要", () => {
  const vitStep = createBehaviorStep("vitality");
  assert.equal(vitStep.kind, "vitality");
  assert.equal(vitStep.vitalityAction, "boost");
  assert.equal(vitStep.vitalityAmount, 20);

  const plugStep = normalizeBehaviorStep({
    kind: "plugin_fx",
    pluginFxAction: "goal_charge",
    pluginFxAmount: 30,
  });
  assert.equal(plugStep?.kind, "plugin_fx");
  assert.equal(plugStep?.pluginFxAction, "goal_charge");
  assert.equal(plugStep?.pluginFxAmount, 30);

  const awakenTrig = Object.assign(createBehaviorTrigger("gift"), {
    id: "t-vit",
    match: "嘉年华",
    steps: [
      Object.assign(createBehaviorStep("vitality"), { vitalityAction: "awaken" }),
      Object.assign(createBehaviorStep("plugin_fx"), { pluginFxAction: "goal_fever" }),
    ],
  });
  const items = extractGiftMenuItems([awakenTrig], { maxItems: 6 }, "douyin");
  assert.equal(items[0].summary, "活体觉醒 + 全民狂热");
});

test("selectRepresentativeGifts 按抖音/TikTok 价值梯度选取候选礼物", () => {
  const dyPicks = selectRepresentativeGifts([], "douyin", 6);
  assert.equal(dyPicks.length, 6);
  for (let i = 1; i < dyPicks.length; i += 1) {
    assert.ok(dyPicks[i].diamondCount >= dyPicks[i - 1].diamondCount);
  }
  assert.ok(dyPicks.some((g) => g.name === "小心心"));
  assert.ok(dyPicks.some((g) => g.name === "嘉年华"));

  const ttPicks = selectRepresentativeGifts([], "tiktok", 6);
  assert.equal(ttPicks.length, 6);
  assert.ok(ttPicks.some((g) => g.name === "Heart"));
  assert.ok(ttPicks.some((g) => g.diamondCount >= 1000));
});

test("parseAndValidateAiChoreography 解析代码块 JSON 并剔除或修正幻觉资源 ID", () => {
  const catalog = buildGiftChoreographyResources({
    platform: "douyin",
    expressions: ["流泪", "爱心眼"],
    motions: ["Idle"],
    dances: [{ id: "dance-1", name: "KDA卡莎8s" }],
    decorations: [
      {
        id: "d1",
        kind: "plugin",
        pluginId: "goal-bar",
        enabled: true,
        src: "",
        name: "充能条",
        role: "overlay",
        x: 0,
        y: 0,
        width: 20,
        height: 10,
        zIndex: 10,
        opacity: 100,
        rotation: 0,
        fontFamily: "",
        fontColor: "#fff",
        fontSize: 16,
        strokeColor: "",
        strokeWidth: 0,
        bold: false,
      },
    ],
  });

  const aiText = `\`\`\`json
  {
    "summary": "测试分层方案",
    "triggers": [
      {
        "label": "小心心",
        "match": "小心心",
        "diamondCount": 1,
        "cooldownSec": 1,
        "steps": [
          { "kind": "sfx", "sfxId": "not_real_sfx" },
          { "kind": "vitality", "vitalityAction": "boost", "vitalityAmount": 15 },
          { "kind": "perform", "expression": "不存在的表情", "motion": "Idle", "emotion": "happy" }
        ]
      },
      {
        "label": "嘉年华",
        "match": "嘉年华",
        "diamondCount": 30000,
        "steps": [
          { "kind": "dance", "danceId": "KDA卡莎8s" },
          { "kind": "plugin_fx", "pluginFxAction": "goal_fever" }
        ]
      }
    ]
  }
  \`\`\``;

  const plan = parseAndValidateAiChoreography(aiText, catalog);
  assert.equal(plan.summary, "测试分层方案");
  assert.equal(plan.triggers.length, 2);
  assert.equal(plan.triggers[0].steps[0].sfxId, "coin_combo");
  assert.equal(plan.triggers[0].steps[2].expression, null);
  assert.equal(plan.triggers[0].steps[2].motion, "Idle");
  assert.equal(plan.triggers[1].steps[0].danceId, "dance-1");
  assert.equal(plan.triggers[1].steps[1].pluginFxAction, "goal_fever");
});

test("buildRuleBasedGiftChoreography 按钻石价值梯级调度音效/投掷/贴纸/火焰/舞蹈/活体/插件", () => {
  const catalog = buildGiftChoreographyResources({
    platform: "tiktok",
    expressions: ["Smile"],
    motions: ["Wave"],
    dances: [{ id: "d1", name: "StarDance" }],
  });
  const gifts = selectRepresentativeGifts([], "tiktok", 5);
  const plan = buildRuleBasedGiftChoreography(gifts, catalog, "搞笑砸脸");

  assert.equal(plan.triggers.length, 5);
  assert.equal(plan.triggers[0].match, "Heart");
  assert.ok(plan.triggers[0].steps.some((s) => s.kind === "sfx"));
  assert.ok(plan.triggers[0].steps.some((s) => s.kind === "throw" && s.throwMode === "hit"));
  const last = plan.triggers[plan.triggers.length - 1];
  assert.ok(last.steps.some((s) => s.kind === "flame_burst"));
  assert.ok(last.steps.some((s) => s.kind === "vitality" && s.vitalityAction === "awaken"));
  assert.ok(last.steps.some((s) => s.kind === "plugin_fx"));
});

test("pluginMapping 正确标注分类与触发器关联的插件及开启状态", () => {
  const sampleDecorations = [
    {
      id: "dec-gift",
      kind: "plugin",
      pluginId: "gift",
      enabled: true,
      src: "",
      name: "礼物互动",
      role: "overlay",
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      zIndex: 10,
      opacity: 100,
      rotation: 0,
      fontFamily: "",
      fontColor: "#fff",
      fontSize: 14,
      strokeColor: "",
      strokeWidth: 0,
      bold: false,
    },
    {
      id: "dec-goal",
      kind: "plugin",
      pluginId: "goal-bar",
      enabled: false,
      src: "",
      name: "全民充能条",
      role: "overlay",
      x: 0,
      y: 0,
      width: 20,
      height: 10,
      zIndex: 10,
      opacity: 100,
      rotation: 0,
      fontFamily: "",
      fontColor: "#fff",
      fontSize: 14,
      strokeColor: "",
      strokeWidth: 0,
      bold: false,
    },
  ];

  const catBadges = resolveCategoryPlugins("goal_reached", sampleDecorations);
  const goalBadge = catBadges.find((b) => b.id === "goal-bar");
  const giftBadge = catBadges.find((b) => b.id === "gift");
  assert.ok(goalBadge && !goalBadge.enabled);
  assert.ok(giftBadge && giftBadge.enabled);

  const kwTrig = Object.assign(createBehaviorTrigger("keyword"), {
    id: "kw-dance",
    match: "跳舞",
    steps: [
      Object.assign(createBehaviorStep("dance"), { danceId: "d1" }),
      Object.assign(createBehaviorStep("subtitle"), { text: "马上开跳！" }),
    ],
  });
  const trigBadges = resolveTriggerPlugins(kwTrig, sampleDecorations);
  assert.ok(trigBadges.some((b) => b.id === "gift" && b.enabled));
  assert.ok(trigBadges.some((b) => b.id === "dance-queue" && !b.enabled));
  assert.ok(trigBadges.some((b) => b.id === "subtitle"));
  assert.equal(summarizeTriggerCondition(kwTrig), "关键词：跳舞");
});

test("parseAndValidateBehaviorChoreography 多分类校验与 enter 进场防打扰护栏", () => {
  const catalog = buildGiftChoreographyResources({
    platform: "douyin",
    expressions: ["Smile"],
    motions: ["Idle"],
    dances: [{ id: "d1", name: "Ghost" }],
  });

  const rawJson = JSON.stringify({
    summary: "全场景联动测试",
    triggers: [
      {
        kind: "enter",
        label: "轻迎宾",
        cooldownSec: 2,
        steps: [
          { kind: "flame_burst", flamePreset: "gold" },
          { kind: "dance", danceId: "d1" },
          { kind: "camera_fx", cameraAction: "shake" },
          { kind: "subtitle", text: "欢迎 {user}" },
        ],
      },
      {
        kind: "timer",
        label: "暖场",
        intervalSec: 5,
        cooldownSec: 1,
        steps: [{ kind: "subtitle", text: "点关注不迷路" }],
      },
      {
        kind: "like_milestone",
        label: "赞数",
        threshold: 3,
        steps: [{ kind: "vitality", vitalityAction: "boost", vitalityAmount: 20 }],
      },
      {
        kind: "chat_surge",
        label: "刷屏",
        threshold: 2,
        windowSec: 1,
        steps: [{ kind: "plugin_fx", pluginFxAction: "goal_fever" }],
      },
    ],
  });

  const plan = parseAndValidateBehaviorChoreography(rawJson, catalog, [
    "enter",
    "timer",
    "like_milestone",
    "chat_surge",
  ]);
  assert.equal(plan.triggers.length, 4);

  const enterTrig = plan.triggers.find((t) => t.kind === "enter");
  assert.ok(enterTrig);
  assert.ok(enterTrig.cooldownSec >= 10);
  assert.ok(!enterTrig.steps.some((s) => s.kind === "flame_burst" || s.kind === "dance" || s.kind === "camera_fx"));
  assert.ok(enterTrig.steps.some((s) => s.kind === "subtitle"));

  const timerTrig = plan.triggers.find((t) => t.kind === "timer");
  assert.ok(timerTrig && timerTrig.intervalSec >= 60);

  const likeTrig = plan.triggers.find((t) => t.kind === "like_milestone");
  assert.ok(likeTrig && (likeTrig.threshold ?? 0) >= 20);

  const surgeTrig = plan.triggers.find((t) => t.kind === "chat_surge");
  assert.ok(surgeTrig && (surgeTrig.threshold ?? 0) >= 5 && (surgeTrig.windowSec ?? 0) >= 5);
});

test("buildRuleBasedBehaviorChoreography 覆盖全部 8 类触发器并产出合法步骤", () => {
  const catalog = buildGiftChoreographyResources({
    platform: "douyin",
    expressions: ["Smile"],
    motions: ["Wave"],
    dances: [{ id: "d1", name: "Ghost" }],
  });
  const gifts = selectRepresentativeGifts([], "douyin", 4);
  const plan = buildRuleBasedBehaviorChoreography({
    categories: ALL_CHOREOGRAPHABLE_KINDS,
    gifts,
    catalog,
    counts: {
      gift: 4,
      keyword: 4,
      like_milestone: 2,
      chat_surge: 2,
      goal_reached: 2,
      enter: 1,
      follow: 1,
      timer: 2,
    },
  });

  const kinds = new Set(plan.triggers.map((t) => t.kind));
  assert.equal(kinds.size, 8);
  assert.equal(plan.triggers.length, 18);
  const enterTrig = plan.triggers.find((t) => t.kind === "enter");
  assert.ok(enterTrig && enterTrig.cooldownSec >= 10);
  assert.ok(!enterTrig.steps.some((s) => s.kind === "flame_burst" || s.kind === "dance"));
});
