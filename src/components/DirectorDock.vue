<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { emit } from "@tauri-apps/api/event";
import { ElMessage } from "element-plus";

import { api } from "../api";
import UiIcon from "./UiIcon.vue";
import { audioBeatEngine } from "../avatar/audio/beat";
import { DEFAULT_DIRECTOR_HOTKEYS, PushToTalkController } from "../avatar/director/ptt";
import { stopDance } from "../avatar/link";
import { pluginContext } from "../avatar/plugins/context";
import { pushSubtitle } from "../avatar/plugins/feed";
import { pollBattleManager } from "../avatar/plugins/pollBattle";
import type {
  AnalyticsSummary,
  MiniGameKind,
  MiniGameSnapshot,
  PersonaModifierSnapshot,
  SafetyConfig,
} from "../live-assistant/types";

const props = withDefaults(
  defineProps<{
    globalEnabled?: boolean;
    savingGlobal?: boolean;
  }>(),
  {
    globalEnabled: true,
    savingGlobal: false,
  },
);

const emitToParent = defineEmits<{
  "update:globalEnabled": [value: boolean];
}>();

const expanded = ref(false);
const activePanel = ref<"deck" | "game" | "safety" | "analytics">("deck");
const pttActive = ref(false);
const pttHandback = ref(false);
const micLevel = ref(0);
const hotkeys = ref({ ...DEFAULT_DIRECTOR_HOTKEYS });

const personaState = ref<PersonaModifierSnapshot>({ presets: [], active: [] });
const minigameState = ref<MiniGameSnapshot>({
  status: "idle",
  kind: null,
  prompt: "",
  hint: "",
  remainingSec: 0,
  questionsUsed: 0,
});
const safetyConfig = ref<SafetyConfig>({
  enabled: true,
  blockSlurs: true,
  sanitizeNicknames: true,
  customBlockedWords: [],
});
const customWordInput = ref("");
const analytics = ref<AnalyticsSummary>({
  totalTriggers: 0,
  totalAttributedDiamonds: 0,
  topActions: [],
  bestGiftAction: null,
  coldestSlots: [],
  recentRecords: [],
});

const hasTauriIpc = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const ptt = new PushToTalkController({
  onStart: async () => {
    pttActive.value = true;
    pttHandback.value = false;
    if (hasTauriIpc) {
      void api.stopCurrentReplyOutput().catch(() => undefined);
      void api.setInteractionOutputBlocked(true, "ptt");
      void emit("avatar-speaking", true);
    }
  },
  onHandback: async () => {
    pttHandback.value = false;
    if (hasTauriIpc) {
      void emit("avatar-speaking", false);
      void emit("avatar-tts-mouth", 0);
      void api.setInteractionOutputBlocked(false, "ptt");
    }
  },
  onLevel: (level, active) => {
    micLevel.value = level;
    pttActive.value = active;
    if (!active) pttHandback.value = ptt.isHandingBack();
    if (hasTauriIpc && active) {
      void emit("avatar-tts-mouth", level);
    }
  },
  onError: (msg) => ElMessage.warning(msg),
});

async function refreshDirectorData(): Promise<void> {
  if (!hasTauriIpc) return;
  try {
    const [p, g, s, a] = await Promise.all([
      api.listPersonaModifiers(),
      api.getMinigameState(),
      api.getSafetyConfig(),
      api.getAnalyticsSummary(),
    ]);
    personaState.value = p;
    minigameState.value = g;
    safetyConfig.value = s;
    analytics.value = a;
    customWordInput.value = s.customBlockedWords.join(", ");
  } catch {
    // 非桌面宿主环境忽略
  }
}

function onPttDown(): void {
  void ptt.press();
}

function onPttUp(): void {
  ptt.release();
  pttHandback.value = ptt.isHandingBack();
}

function triggerPanicStop(): void {
  ptt.release();
  audioBeatEngine.pauseBgm();
  if (hasTauriIpc) {
    void api.stopCurrentReplyOutput().catch(() => undefined);
    void api.clearPendingReplyTasks().catch(() => undefined);
    void stopDance().catch(() => undefined);
    void emit("avatar-speaking", false);
    void emit("avatar-tts-mouth", 0);
    void api.setInteractionOutputBlocked(false, "ptt");
  }
  ElMessage.info("已紧急静音并清空等待队列");
}

function quickSfx(sfxId: string): void {
  void pluginContext.playSfx(sfxId, { volume: 0.9 });
  if (hasTauriIpc) void api.recordConversionTrigger("director_sfx", sfxId).catch(() => undefined);
}

function quickFlame(): void {
  void pluginContext.flameBurst({
    preset: "purple",
    intensity: 1.75,
    sharpness: 0.9,
    durationMs: 6000,
  });
  if (hasTauriIpc) void api.recordConversionTrigger("flame_burst", "导播紫焰觉醒").catch(() => undefined);
}

function quickZoom(): void {
  void pluginContext.cameraFx("zoom_punch", { strength: 1.15, durationMs: 1200 });
  if (hasTauriIpc) void api.recordConversionTrigger("camera_fx", "导播推脸特写").catch(() => undefined);
}

async function activatePersona(presetId: string): Promise<void> {
  if (!hasTauriIpc) return;
  try {
    await api.activatePersonaModifier(presetId, 120);
    await api.recordConversionTrigger("persona", presetId);
    personaState.value = await api.listPersonaModifiers();
  } catch (err) {
    ElMessage.error(`人格切换失败：${String(err)}`);
  }
}

async function clearPersonas(): Promise<void> {
  if (!hasTauriIpc) return;
  await api.clearPersonaModifiers();
  personaState.value = await api.listPersonaModifiers();
}

async function launchGame(kind: MiniGameKind): Promise<void> {
  if (!hasTauriIpc) return;
  minigameState.value = await api.startMinigame(kind, 90);
  await api.recordConversionTrigger("minigame", kind);
  if (minigameState.value.prompt) {
    void pushSubtitle(minigameState.value.prompt, "ai");
  }
}

async function revealHint(): Promise<void> {
  if (!hasTauriIpc) return;
  minigameState.value = await api.nextMinigameHint();
  if (minigameState.value.hint) {
    void pushSubtitle(`提示：${minigameState.value.hint}`, "ai");
  }
}

async function stopGame(): Promise<void> {
  if (!hasTauriIpc) return;
  minigameState.value = await api.stopMinigame();
}

function quickPoll(): void {
  pollBattleManager.startPoll("下一支舞跳什么？", ["极乐净土", "科目三", "爱你"], 45);
  if (hasTauriIpc) void api.recordConversionTrigger("poll", "弹幕投票").catch(() => undefined);
}

function quickBattle(): void {
  pollBattleManager.startBattle("天使 vs 恶魔", "天使阵营", "恶魔阵营", 45);
  if (hasTauriIpc) void api.recordConversionTrigger("battle", "阵营拔河").catch(() => undefined);
}

async function saveSafety(): Promise<void> {
  if (!hasTauriIpc) return;
  const words = customWordInput.value
    .split(/[,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  safetyConfig.value.customBlockedWords = words;
  await api.saveSafetyConfig(safetyConfig.value);
  ElMessage.success("安全护栏设置已保存");
}

async function refreshAnalyticsOnly(): Promise<void> {
  if (!hasTauriIpc) return;
  analytics.value = await api.getAnalyticsSummary();
}

async function clearAnalyticsData(): Promise<void> {
  if (!hasTauriIpc) return;
  await api.clearAnalytics();
  analytics.value = await api.getAnalyticsSummary();
}

const activePersonaLabel = computed(() =>
  personaState.value.active.map((m) => m.label).join(" + "),
);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

function onGlobalKeyDown(event: KeyboardEvent): void {
  if (isEditableTarget(event.target)) return;
  if (event.key === hotkeys.value.ptt && !event.repeat) {
    event.preventDefault();
    onPttDown();
  } else if (event.key === hotkeys.value.panic && !event.repeat) {
    triggerPanicStop();
  } else if (event.key === hotkeys.value.flame && !event.repeat) {
    quickFlame();
  } else if (event.key === hotkeys.value.zoom && !event.repeat) {
    quickZoom();
  }
}

function onGlobalKeyUp(event: KeyboardEvent): void {
  if (event.key === hotkeys.value.ptt && pttActive.value) {
    event.preventDefault();
    onPttUp();
  }
}

let pollTimer = 0;

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeyDown);
  window.addEventListener("keyup", onGlobalKeyUp);
  void refreshDirectorData();
  pollTimer = window.setInterval(() => {
    if (expanded.value && hasTauriIpc) {
      void refreshDirectorData();
    }
  }, 4000);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeyDown);
  window.removeEventListener("keyup", onGlobalKeyUp);
  window.clearInterval(pollTimer);
  ptt.dispose();
});
</script>

<template>
  <div class="director-dock" :class="{ open: expanded }">
    <div class="director-bar">
      <div class="dir-global-pill" :class="{ paused: !props.globalEnabled }">
        <UiIcon name="power" :size="13" class="dir-global-ico" />
        <span class="dir-global-label">全局托管</span>
        <el-switch
          :model-value="props.globalEnabled"
          :loading="props.savingGlobal"
          size="small"
          @update:model-value="emitToParent('update:globalEnabled', Boolean($event))"
        />
        <span class="dir-global-state">{{ props.globalEnabled ? "运行中" : "已暂停" }}</span>
      </div>

      <button
        type="button"
        class="dir-ptt-btn"
        :class="{ active: pttActive, handback: pttHandback }"
        @pointerdown.prevent="onPttDown"
        @pointerup="onPttUp"
        @pointerleave="pttActive && onPttUp()"
        @pointercancel="pttActive && onPttUp()"
      >
        <UiIcon :name="pttHandback ? 'clock' : 'mic'" :size="13" />
        {{
          pttActive
            ? `接管中 (${Math.round(micLevel * 100)}%)`
            : pttHandback
              ? "1.5s 交还 AI…"
              : `按住开麦 [${hotkeys.ptt}]`
        }}
      </button>

      <button type="button" class="dir-panic-btn" @click="triggerPanicStop">
        <UiIcon name="stop-circle" :size="13" />
        紧急静音 [{{ hotkeys.panic }}]
      </button>

      <div class="dir-quick-group">
        <button type="button" class="action-chip" @click="quickSfx('bonk')">
          <UiIcon name="hammer" :size="13" class="chip-ico violet" />
          Bonk
        </button>
        <button type="button" class="action-chip" @click="quickSfx('cheer')">
          <UiIcon name="party" :size="13" class="chip-ico pink" />
          欢呼
        </button>
        <button type="button" class="action-chip" @click="quickFlame">
          <UiIcon name="flame" :size="13" class="chip-ico orange" />
          紫焰 [{{ hotkeys.flame }}]
        </button>
        <button type="button" class="action-chip" @click="quickZoom">
          <UiIcon name="camera" :size="13" class="chip-ico sky" />
          推脸 [{{ hotkeys.zoom }}]
        </button>
      </div>

      <span v-if="activePersonaLabel" class="dir-badge">
        <UiIcon name="masks" :size="12" />
        {{ activePersonaLabel }}
      </span>

      <button type="button" class="dir-toggle-btn" @click="expanded = !expanded">
        <UiIcon name="sliders" :size="13" />
        <span>{{ expanded ? "收起导播面板" : "导播面板" }}</span>
        <UiIcon :name="expanded ? 'chevron-down' : 'chevron-up'" :size="13" />
      </button>
    </div>

    <div v-if="expanded" class="director-drawer">
      <div class="dir-tabs">
        <button type="button" :class="{ active: activePanel === 'deck' }" @click="activePanel = 'deck'">
          <UiIcon name="sparkles" :size="13" />
          整活 &amp; 人格 Buff
        </button>
        <button type="button" :class="{ active: activePanel === 'game' }" @click="activePanel = 'game'">
          <UiIcon name="gamepad" :size="13" />
          AI 小游戏 &amp; 投票
        </button>
        <button type="button" :class="{ active: activePanel === 'safety' }" @click="activePanel = 'safety'">
          <UiIcon name="shield" :size="13" />
          多语种安全护栏
        </button>
        <button
          type="button"
          :class="{ active: activePanel === 'analytics' }"
          @click="activePanel = 'analytics'; refreshAnalyticsOnly()"
        >
          <UiIcon name="chart" :size="13" />
          60s 转化复盘
        </button>
      </div>

      <div v-if="activePanel === 'deck'" class="dir-pane">
        <div class="dir-row">
          <span class="dir-label">限时 AI 人格 (120s)：</span>
          <el-button
            v-for="preset in personaState.presets"
            :key="preset.id"
            size="small"
            plain
            @click="activatePersona(preset.id)"
          >
            {{ preset.label }}
          </el-button>
          <el-button v-if="personaState.active.length" size="small" type="danger" text @click="clearPersonas">
            清除 Buff
          </el-button>
        </div>
        <div class="dir-row">
          <span class="dir-label">快捷投票拔河：</span>
          <el-button size="small" plain @click="quickPoll">发起弹幕投票</el-button>
          <el-button size="small" plain @click="quickBattle">发起阵营拔河</el-button>
          <el-button size="small" plain @click="quickSfx('vine_boom')">
            <UiIcon name="bolt" :size="12" style="margin-right: 4px" />
            Vine Boom
          </el-button>
          <el-button size="small" plain @click="quickSfx('anime_wow')">
            <UiIcon name="sparkles" :size="12" style="margin-right: 4px" />
            Anime Wow
          </el-button>
        </div>
      </div>

      <div v-else-if="activePanel === 'game'" class="dir-pane">
        <div class="dir-row">
          <el-button size="small" type="primary" plain @click="launchGame('emoji_guess')">
            <UiIcon name="sparkles" :size="12" style="margin-right: 4px" />
            Emoji 猜梗
          </el-button>
          <el-button size="small" type="primary" plain @click="launchGame('trivia')">
            <UiIcon name="brain" :size="12" style="margin-right: 4px" />
            冷知识快答
          </el-button>
          <el-button size="small" type="primary" plain @click="launchGame('twenty_questions')">
            <UiIcon name="help" :size="12" style="margin-right: 4px" />
            20问 / 海龟汤
          </el-button>
          <el-button
            v-if="minigameState.status === 'running'"
            size="small"
            plain
            @click="revealHint"
          >
            <UiIcon name="bulb" :size="12" style="margin-right: 4px" />
            提示
          </el-button>
          <el-button
            v-if="minigameState.status === 'running'"
            size="small"
            type="danger"
            text
            @click="stopGame"
          >结束本局</el-button>
        </div>
        <div v-if="minigameState.status !== 'idle'" class="dir-game-card">
          <strong>[{{ minigameState.status }}] {{ minigameState.prompt }}</strong>
          <span v-if="minigameState.hint">提示：{{ minigameState.hint }}</span>
          <span v-if="minigameState.winnerNickname" class="dir-win">
            <UiIcon name="trophy" :size="12" />
            获胜观众：{{ minigameState.winnerNickname }}
          </span>
          <span v-if="minigameState.revealedAnswer">谜底：{{ minigameState.revealedAnswer }}</span>
        </div>
      </div>

      <div v-else-if="activePanel === 'safety'" class="dir-pane">
        <div class="dir-row">
          <label class="dir-switch">总开关 <el-switch v-model="safetyConfig.enabled" size="small" /></label>
          <label class="dir-switch">违禁谐音拦截 <el-switch v-model="safetyConfig.blockSlurs" size="small" /></label>
          <label class="dir-switch">新客昵称脱敏 <el-switch v-model="safetyConfig.sanitizeNicknames" size="small" /></label>
        </div>
        <div class="dir-row">
          <el-input
            v-model="customWordInput"
            size="small"
            placeholder="自定义屏蔽词（逗号分隔）"
            style="max-width: 340px"
          />
          <el-button size="small" type="primary" plain @click="saveSafety">保存护栏配置</el-button>
        </div>
      </div>

      <div v-else class="dir-pane">
        <div class="dir-row" style="justify-content: space-between">
          <span>
            累计归因触发：<strong>{{ analytics.totalTriggers }}</strong> 次 · 归因钻石：<strong>{{
              analytics.totalAttributedDiamonds
            }}</strong>
          </span>
          <div style="display: flex; gap: 6px">
            <el-button size="small" plain @click="refreshAnalyticsOnly">刷新</el-button>
            <el-button size="small" text type="danger" @click="clearAnalyticsData">清空</el-button>
          </div>
        </div>
        <div v-if="analytics.topActions.length" class="dir-analytics-grid">
          <div v-for="stat in analytics.topActions" :key="`${stat.actionKind}-${stat.actionLabel}`" class="dir-stat">
            <strong>{{ stat.actionLabel }}</strong>
            <span class="dir-stat-metrics">
              触发 {{ stat.triggerCount }} 次 ·
              <UiIcon name="diamond" :size="11" /> {{ stat.diamondsDelta }} ·
              <UiIcon name="thumbs-up" :size="11" /> {{ stat.likesDelta }} ·
              <UiIcon name="message" :size="11" /> {{ stat.chatsDelta }}
            </span>
          </div>
        </div>
        <div v-else class="dir-empty">暂无 60 秒窗口归因记录，触发特效或投喂后将自动统计。</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.director-dock {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 35;
  display: flex;
  flex-direction: column-reverse;
  border-top: 1px solid #e8ebf2;
  background: rgba(255, 255, 255, 0.96);
  color: #34405b;
  box-shadow: 0 -3px 16px rgba(45, 55, 85, 0.05);
  backdrop-filter: blur(16px);
  font-size: 12px;
}

.director-dock.open {
  box-shadow: 0 -10px 32px rgba(45, 55, 85, 0.11);
}

.director-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-height: var(--director-dock-height, 48px);
  padding: 8px 20px;
  gap: 8px;
}

.dir-global-pill {
  display: inline-flex;
  align-items: center;
  height: 30px;
  gap: 7px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid #dfe4f2;
  background: #f7f8fc;
  color: #35415d;
  padding-right: 10px;
}

.dir-global-pill.paused {
  border-color: #f3d5a5;
  background: #fff9ef;
}

.dir-global-ico {
  color: #5b6ee8;
}

.dir-global-pill.paused .dir-global-ico {
  color: #d9822b;
}

.dir-global-label {
  font-weight: 600;
  font-size: 12px;
}

.dir-global-state {
  font-size: 11px;
  color: #6b7690;
}

.dir-ptt-btn {
  display: inline-flex;
  align-items: center;
  height: 30px;
  gap: 6px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid #cbd5fb;
  background: #eef1ff;
  color: #4356c4;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 150ms ease;
}

.dir-ptt-btn:hover {
  border-color: #9fb0f5;
  background: #e4e9ff;
  box-shadow: 0 2px 8px rgba(91, 110, 232, 0.16);
}

.dir-ptt-btn.active {
  background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%);
  border-color: #ef4444;
  color: #ffffff;
  box-shadow: 0 3px 12px rgba(239, 68, 68, 0.3);
}

.dir-ptt-btn.handback {
  background: #fff4e5;
  border-color: #f3c584;
  color: #b4690e;
}

.chip-ico.violet {
  color: #7c5ce6;
}
.chip-ico.pink {
  color: #e6649c;
}
.chip-ico.orange {
  color: #e8893a;
}
.chip-ico.sky {
  color: #3898e6;
}

.dir-panic-btn {
  display: inline-flex;
  align-items: center;
  height: 30px;
  gap: 5px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid #f4c6c6;
  background: #fff5f5;
  color: #c84b4b;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 150ms ease;
}

.dir-panic-btn:hover {
  background: #ffe8e8;
  border-color: #eb9d9d;
  color: #b53636;
}

.dir-quick-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-left: 10px;
  border-left: 1px solid #e8ebf2;
}

.dir-quick-group .action-chip {
  display: inline-flex;
  align-items: center;
  height: 30px;
  gap: 4px;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 500;
}

.dir-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid #dfd3fb;
  background: #f0eafe;
  color: #6e52b8;
  font-size: 11px;
  font-weight: 550;
}

.dir-win {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: #4a5fc4;
  font-weight: 600;
}

.dir-stat-metrics {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.dir-toggle-btn {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  height: 30px;
  gap: 5px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid #dfe4f0;
  background: #f7f8fc;
  color: #52607b;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition: all 150ms ease;
}

.dir-toggle-btn:hover {
  border-color: #cbd3ef;
  background: #f0f3fd;
  color: #4a5fc4;
}

.director-dock.open .dir-toggle-btn {
  border-color: #cbd5fb;
  background: #eef1ff;
  color: #4a5fc4;
}

.director-drawer {
  padding: 12px 20px 10px;
  border-bottom: 1px solid #edf0f5;
  background: #fafbfe;
  max-height: 46vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dir-tabs {
  display: inline-flex;
  align-self: flex-start;
  gap: 4px;
  padding: 3px;
  border: 1px solid #e8ecf5;
  border-radius: 10px;
  background: #eef1f8;
}

.dir-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 14px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #7e899f;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 150ms ease;
}

.dir-tabs button:hover {
  color: #5367a8;
}

.dir-tabs button.active {
  background: #ffffff;
  color: #4a5fc4;
  font-weight: 600;
  box-shadow: 0 2px 8px rgba(80, 100, 190, 0.14);
}

.dir-pane {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dir-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dir-label {
  color: #6e7890;
  font-weight: 550;
}

.dir-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #45507a;
}

.dir-game-card,
.dir-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid #e7eaf2;
  background: #ffffff;
  color: #34405b;
  box-shadow: 0 1px 3px rgba(38, 47, 80, 0.03);
}

.dir-analytics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 6px;
}

.dir-stat span {
  color: #7e899f;
  font-size: 11px;
}

.dir-empty {
  color: #8790a5;
  font-size: 12px;
}
</style>
