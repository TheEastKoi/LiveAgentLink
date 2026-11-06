<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";

import { api } from "../api";
import type { GameSnapshot } from "./types";

const emptyGame = (): GameSnapshot => ({
  story: { active: false, topic: "", step: 0, maxSteps: 0, phase: "idle", narration: "", options: [], votes: { A: 0, B: 0, C: 0, D: 0 }, voteEndsAt: 0, lastChoice: "" },
  draw: { active: false, round: 0, maxRounds: 0, category: "", hint: "", strokes: [], revealed: 0, totalStrokes: 0, roundEndsAt: 0, nextRoundAt: 0, winner: "", scores: {}, lastAnswer: "" },
});
const game = ref<GameSnapshot>(emptyGame());
const topic = ref("深海鲸鱼岛的海底宝藏");
const busy = ref(false);
const now = ref(Date.now());
const voteRemaining = computed(() => Math.max(0, Math.ceil((game.value.story.voteEndsAt - now.value) / 1000)));
let timer = 0;

async function startStory(): Promise<void> {
  busy.value = true;
  try {
    game.value = await api.startStory(topic.value);
  } catch (error) {
    ElMessage.error(`剧场开演失败：${String(error)}`);
  } finally {
    busy.value = false;
  }
}

async function startDraw(): Promise<void> {
  game.value = await api.startDraw();
}

async function stop(): Promise<void> {
  game.value = await api.stopGames();
}

onMounted(async () => {
  game.value = await api.gameSnapshot();
  timer = window.setInterval(async () => {
    now.value = Date.now();
    try {
      game.value = await api.tickGames();
    } catch {}
  }, 500);
});

onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="games-grid">
    <section class="panel story-stage">
      <div class="panel-header"><div><h2 class="panel-title">AI 互动剧场</h2><p class="panel-subtitle">4～6 幕 · 观众用 A/B/C/D 或 1～4 投票</p></div><div class="panel-heading-actions"><span class="ai-badge" title="由配置的 AI 模型生成剧情">AI</span><span class="soft-badge">{{ game.story.active ? `第 ${game.story.step}/${game.story.maxSteps} 幕` : "未开演" }}</span></div></div>
      <div class="panel-body"><div class="story-controls"><el-input v-model="topic" placeholder="剧场主题" /><el-button type="primary" :loading="busy" @click="startStory">现在开演</el-button><el-button @click="stop">收场</el-button></div><div class="story-card"><span class="story-topic">{{ game.story.topic || "等待主题" }}</span><p>{{ game.story.narration || "输入主题，调用 Rust AI 客户端生成第一幕。" }}</p><div class="story-options"><div v-for="(option,index) in game.story.options" :key="index"><strong>{{ "ABCD"[index] }}</strong><span>{{ option }}</span><small>{{ game.story.votes["ABCD"[index] as "A" | "B" | "C" | "D"] }} 票</small></div></div></div><div class="story-status"><span>{{ game.story.phase === "voting" ? `投票剩余 ${voteRemaining} 秒` : game.story.phase }}</span><span v-if="game.story.lastChoice">上轮选择 {{ game.story.lastChoice }}</span></div></div>
    </section>
    <section class="panel draw-stage">
      <div class="panel-header"><div><h2 class="panel-title">你画我猜</h2><p class="panel-subtitle">内置简笔画 · 第一个猜中的观众获得 10 分</p></div><span class="soft-badge">{{ game.draw.active ? `第 ${game.draw.round}/${game.draw.maxRounds} 题` : "未开局" }}</span></div>
      <div class="panel-body"><div class="draw-controls"><span>观众发送“你画我猜”也可开局</span><el-button type="primary" @click="startDraw">开始一局</el-button><el-button @click="stop">结束</el-button></div><div class="drawing-paper"><svg viewBox="0 0 1000 620" role="img" aria-label="你画我猜画面"><path v-for="(stroke,index) in game.draw.strokes" :key="index" :d="stroke" fill="rgba(119,151,205,.16)" stroke="#476484" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" /></svg><div v-if="!game.draw.strokes.length" class="drawing-hint">逐笔揭晓的画面会显示在这里</div></div><div class="draw-info"><span>{{ game.draw.category }} · 笔画 {{ game.draw.revealed }}/{{ game.draw.totalStrokes }}</span><span>{{ game.draw.winner ? `${game.draw.winner} 猜中 ${game.draw.lastAnswer}` : game.draw.hint }}</span></div><div class="score-list"><span v-for="(score,user) in game.draw.scores" :key="user">{{ user }}：{{ score }} 分</span></div></div>
    </section>
  </div>
</template>
