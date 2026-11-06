<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

import type { GameSnapshot, SongSnapshot } from "../live-assistant/types";

interface BoardItem {
  id: string;
  kind: string;
  nickname: string;
  text: string;
  ts: number;
}
interface BoardState {
  events: BoardItem[];
  replies: BoardItem[];
  games: GameSnapshot;
  songs: SongSnapshot;
}

const state = ref<BoardState>({
  events: [],
  replies: [],
  games: {
    story: { active: false, topic: "", step: 0, maxSteps: 0, phase: "idle", narration: "", options: [], votes: { A: 0, B: 0, C: 0, D: 0 }, voteEndsAt: 0, lastChoice: "" },
    draw: { active: false, round: 0, maxRounds: 0, category: "", hint: "", strokes: [], revealed: 0, totalStrokes: 0, roundEndsAt: 0, nextRoundAt: 0, winner: "", scores: {}, lastAnswer: "" },
  },
  songs: { current: null, queue: [], elapsedMs: 0, lastError: "" },
});
const clock = ref(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
let timer = 0;

async function refresh(): Promise<void> {
  try {
    const response = await fetch("/board/state", { cache: "no-store" });
    if (response.ok) state.value = await response.json();
    clock.value = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  } catch {}
}

onMounted(() => {
  document.body.classList.toggle("board-transparent", new URLSearchParams(location.search).get("transparent") === "1");
  void refresh();
  timer = window.setInterval(() => void refresh(), 1000);
});

onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="obs-board">
    <header class="obs-header"><div><span class="obs-live-dot" />LIVE AGENT LINK<span class="obs-room">我的直播间</span></div><time>{{ clock }}</time></header>
    <main class="obs-grid">
      <section class="obs-feed"><div class="obs-panel-title"><span>实时弹幕</span><small>CHAT STREAM</small></div><div class="obs-feed-list"><div v-for="item in [...state.replies.slice(0, 8), ...state.events.slice(0, 20)].sort((a,b) => b.ts-a.ts)" :key="item.id" class="obs-message" :class="item.kind"><div><strong>{{ item.nickname }}</strong><span>{{ item.kind }}</span></div><p>{{ item.text }}</p></div><div v-if="!state.events.length" class="obs-empty">等待直播间事件…</div></div></section>
      <section class="obs-center"><div v-if="state.games.story.active" class="obs-story"><span class="obs-badge">互动剧场 · {{ state.games.story.step }}/{{ state.games.story.maxSteps }}</span><h2>{{ state.games.story.topic }}</h2><p>{{ state.games.story.narration }}</p><div class="obs-story-options"><div v-for="(option,index) in state.games.story.options" :key="index"><strong>{{ "ABCD"[index] }}</strong><span>{{ option }}</span><small>{{ state.games.story.votes["ABCD"[index] as "A" | "B" | "C" | "D"] }} 票</small></div></div></div><div v-else-if="state.games.draw.active" class="obs-draw"><span class="obs-badge">你画我猜</span><svg viewBox="0 0 1000 620"><path v-for="(stroke,index) in state.games.draw.strokes" :key="index" :d="stroke" fill="rgba(113,144,202,.2)" stroke="#91a9e6" stroke-width="6" /></svg><p>{{ state.games.draw.winner || state.games.draw.hint }}</p></div><div v-else class="obs-idle"><div class="obs-idle-mark">LA</div><strong>直播智能体运行中</strong><span>弹幕 · 规则 · AI · 语音</span></div></section>
      <aside class="obs-side"><div class="obs-song"><div class="obs-panel-title"><span>当前播放</span><small>QQ MUSIC</small></div><div v-if="state.songs.current"><h2>{{ state.songs.current.title }}</h2><p>{{ state.songs.current.artist }}</p><span>点歌人：{{ state.songs.current.requestedBy }}</span></div><div v-else class="obs-empty">暂无播放</div></div><div class="obs-queue"><div class="obs-panel-title"><span>点歌队列</span><small>{{ state.songs.queue.length }} 首</small></div><div v-for="(song,index) in state.songs.queue.slice(0, 5)" :key="song.id" class="obs-queue-item"><span>{{ index + 1 }}</span>{{ song.title }}<small>{{ song.requestedBy }}</small></div></div></aside>
    </main>
    <footer class="obs-footer"><span>Rust 本地核心</span><span>规则回复 · 互动玩法 · 亲密度 · 点歌</span><span>演练模式由应用统一控制</span></footer>
  </div>
</template>
