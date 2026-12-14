import test from "node:test";
import assert from "node:assert/strict";

import { PollBattleEngine } from "../src/avatar/plugins/pollBattle.ts";
import { VipSpotlightEngine } from "../src/avatar/plugins/vipSpotlight.ts";
import { applyRemoteItem, createFeed } from "../src/avatar/plugins/feed.ts";
import { normalizeScenes } from "../src/avatar/link.ts";

test("PollBattleEngine 支持弹幕 1-8 投票防刷票、允许改票与阵营拔河判定胜者", () => {
  let finished = null;
  const engine = new PollBattleEngine({
    onFinished: (snap) => {
      finished = snap;
    },
  });

  engine.startPoll(
    "下一支舞",
    ["极乐净土", "科目三", "爱你", "KDA", "傻狗摇", "恋爱条件", "my legs", "芒种"],
    30,
    1000,
  );
  assert.equal(engine.snapshot(1050).options.length, 8);
  assert.equal(engine.recordChat("u1", "1", 1100), true);
  // allowVoteSwitch=false 时同一用户重复投票不累加
  assert.equal(engine.recordChat("u1", "2", 1200), false);
  assert.equal(engine.recordChat("u2", "6", 1300), true);
  assert.equal(engine.recordChat("u3", "8!", 1400), true);
  assert.equal(engine.recordChat("u4", "8", 1450), true);

  const afterEnd = engine.tick(35_000);
  assert.equal(afterEnd?.winnerId, "opt-8");
  assert.equal(finished?.winnerLabel, "芒种");

  // 阵营拔河：礼物推进左右进度
  engine.configure({ mode: "battle", leftKeywords: "玫瑰", rightKeywords: "火箭", battleStepPerGift: 10 });
  engine.startBattle("天使 vs 恶魔", "天使", "恶魔", 30, 40_000);
  assert.equal(engine.recordGift("小玫瑰", 2, 1, 41_000), true);
  const snap = engine.snapshot(41_000);
  assert.ok(snap.options[0].votes > snap.options[1].votes);
});

test("VipSpotlightEngine 维护本场 Top3、大礼物致谢飞卡与老粉回归徽章", () => {
  const vip = new VipSpotlightEngine({}, { minSpotlightDiamonds: 50, cardHoldSec: 5 });
  vip.recordGift({ userId: "u1", nickname: "Alice", giftName: "小玫瑰", count: 2, diamonds: 1 }, 1000);
  vip.recordGift({ userId: "u2", nickname: "Boss", avatar: "https://a.png", giftName: "银河", count: 1, diamonds: 1000 }, 2000);
  vip.recordMember({ nickname: "OldFan", streak: 7, title: "铁粉" }, 2500);

  let snap = vip.snapshot(3000);
  assert.equal(snap.top3.length, 2);
  assert.equal(snap.top3[0].userId, "u2");
  assert.equal(snap.spotlightCard?.nickname, "Boss");
  assert.equal(snap.welcomeBanner?.streak, 7);

  // 超时后飞卡与回归徽章自动消失
  vip.tick(10_000);
  snap = vip.snapshot(10_000);
  assert.equal(snap.spotlightCard, null);
  assert.equal(snap.welcomeBanner, null);
});

test("双语字幕 translation 字段传播与按比例场景 ratio 规范化保持", () => {
  const feed = createFeed();
  applyRemoteItem(feed, "subtitles", {
    id: "sub-1",
    text: "Thank you for the galaxy!",
    translation: "谢谢老板送的星河！",
    kind: "ai",
    ts: Date.now(),
  });
  assert.equal(feed.subtitles[0].translation, "谢谢老板送的星河！");

  const scenes = normalizeScenes(
    [
      { id: "s1", name: "竖屏排版", ratio: "9:16", decorations: [] },
      { id: "s2", name: "横屏排版", ratio: "invalid-ratio", decorations: [] },
    ],
    [],
  );
  assert.equal(scenes[0].ratio, "9:16");
  assert.equal(scenes[1].ratio, undefined);
});
