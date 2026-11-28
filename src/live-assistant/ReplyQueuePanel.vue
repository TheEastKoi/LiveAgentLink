<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { api } from "../api";
import { getModelCatalog } from "../avatar/link";
import type {
  OutputPolicy,
  QueueTask,
  ReplyQueueSnapshot,
  TaskPriority,
  TaskSource,
  TaskStatus,
} from "./types";
import { fmtClock } from "./utils";

const snapshot = ref<ReplyQueueSnapshot | null>(null);
const loading = ref(false);
/** 简易日志抽屉 */
const logDrawer = ref(false);
let unlistenChanged: UnlistenFn | undefined;
/** 变更事件节流：洪泛时合并刷新，不每个事件都拉快照 */
let refreshTimer = 0;

async function refresh(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  try {
    snapshot.value = await api.getReplyQueueSnapshot();
  } catch {
    // 快照拉取失败不阻塞界面，等待下次变更事件
  } finally {
    loading.value = false;
  }
}

function scheduleRefresh(): void {
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => void refresh(), 150);
}

let unmounted = false;

onMounted(async () => {
  await refresh();
  if (unmounted) return;
  const unlisten = await listen("reply-queue-changed", () => scheduleRefresh());
  if (unmounted) {
    unlisten();
    return;
  }
  unlistenChanged = unlisten;
});

onBeforeUnmount(() => {
  unmounted = true;
  window.clearTimeout(refreshTimer);
  unlistenChanged?.();
});

// ── 主播互动表单 ──────────────────────────────────────────────────────
const hostText = ref("");
const hostInsertMode = ref<"next">("next");
const hostPublic = ref(false);
const hostSubtitle = ref(true);
const hostTts = ref(true);
const hostAvatar = ref(true);
const hostPerformance = ref<"none" | "manual" | "ai_match">("none");
const hostManualExpression = ref("");
const hostManualMotion = ref("");
const catalog = ref<{ motions: string[]; expressions: string[] }>({ motions: [], expressions: [] });
const hostBusy = ref(false);

function refreshCatalog(): void {
  catalog.value = getModelCatalog();
}

async function submitHostMessage(): Promise<void> {
  const text = hostText.value.trim();
  if (!text) {
    ElMessage.warning("请输入发言内容");
    return;
  }
  if (text.length > 500) {
    ElMessage.warning("发言内容不能超过 500 字");
    return;
  }
  hostBusy.value = true;
  try {
    refreshCatalog();
    const outputPolicy: OutputPolicy = {
      publicScreen: hostPublic.value,
      subtitle: hostSubtitle.value,
      tts: hostTts.value,
      avatar: hostAvatar.value,
    };
    const performance =
      hostPerformance.value === "manual"
        ? {
            emotion: "",
            expression: hostManualExpression.value || null,
            motion: hostManualMotion.value || null,
            intensity: 0.6,
          }
        : undefined;
    const result = await api.enqueueHostMessage({
      text,
      insertMode: hostInsertMode.value,
      outputPolicy,
      performanceChoice: hostPerformance.value,
      performance,
    });
    ElMessage.success(`已入队：${result.taskId.slice(0, 8)}，插入位置 #${result.position + 1}（当前播放不打断）`);
    hostText.value = "";
    await refresh();
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    hostBusy.value = false;
  }
}

async function stopCurrent(): Promise<void> {
  try {
    const taskId = await api.stopCurrentReplyOutput();
    if (taskId) ElMessage.success(`已停止当前输出：${taskId.slice(0, 8)}`);
    else ElMessage.info("当前没有正在输出的任务");
    await refresh();
  } catch (error) {
    ElMessage.error(String(error));
  }
}

async function cancelTask(task: QueueTask): Promise<void> {
  try {
    await api.cancelReplyTask(task.taskId);
    ElMessage.success("已取消等待任务");
    await refresh();
  } catch (error) {
    ElMessage.error(String(error));
  }
}

async function clearPending(): Promise<void> {
  await ElMessageBox.confirm("确定清空全部等待中的任务吗？正在播放的内容不受影响。", "清空等待队列", {
    type: "warning",
    confirmButtonText: "清空",
  });
  try {
    const count = await api.clearPendingReplyTasks();
    ElMessage.success(`已清空 ${count} 条等待任务`);
    await refresh();
  } catch (error) {
    ElMessage.error(String(error));
  }
}

async function togglePaused(): Promise<void> {
  try {
    const paused = !(snapshot.value?.paused ?? false);
    await api.setReplyQueuePaused(paused);
    if (snapshot.value) {
      snapshot.value = { ...snapshot.value, paused };
    }
    scheduleRefresh();
  } catch (error) {
    ElMessage.error(String(error));
  }
}

// ── 展示辅助 ──────────────────────────────────────────────────────────
const SOURCE_LABELS: Record<TaskSource, string> = {
  host: "主播",
  chat: "弹幕",
  gift: "礼物",
  member: "进场",
  follow: "关注",
  like: "点赞",
  level_up: "升级",
  warmup: "暖场",
  song: "点歌",
  game: "游戏",
  system: "系统",
  chat_readback: "朗读",
};

const STATUS_LABELS: Record<TaskStatus, string> = {
  queued: "等待生成",
  generating: "生成中",
  ready: "已就绪",
  dispatching: "分发中",
  speaking: "播报中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  dropped: "已丢弃",
};

function waitMs(task: QueueTask): number {
  return Math.max(0, Date.now() - task.createdAt);
}

function fmtDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function targetLabel(task: QueueTask): string {
  if (!task.targets.length) return "直播间";
  if (task.targets.length === 1) return task.targets[0].nicknameSnapshot || task.targets[0].userId;
  return `${task.targets[0].nicknameSnapshot} 等 ${task.targets.length} 人`;
}

function textStateLabel(task: QueueTask): string {
  if (task.text) return task.text;
  if (task.status === "generating") return "生成中…";
  if (task.status === "queued") return "等待生成";
  return "—";
}

const current = computed(() => snapshot.value?.current ?? null);
const waiting = computed(() => snapshot.value?.waiting ?? []);
const logEntries = computed(() => snapshot.value?.log ?? []);
const paused = computed(() => snapshot.value?.paused ?? false);
const capacity = computed(() => snapshot.value?.capacity ?? 0);
const todayCompleted = computed(() => snapshot.value?.todayCompleted ?? 0);
const todayDropped = computed(() => snapshot.value?.todayDropped ?? 0);

// el-table 作用域插槽行数据是 any：用助手函数收口索引，避免隐式 any 索引
function srcLabel(task: QueueTask): string {
  return SOURCE_LABELS[task.source] ?? task.source;
}
function statusLabel(task: QueueTask): string {
  return STATUS_LABELS[task.status] ?? task.status;
}
function logKindLabel(kind: string): string {
  return (
    { completed: "完成", failed: "失败", cancelled: "取消", dropped: "丢弃", note: "记录" }[kind] ??
    kind
  );
}
</script>

<template>
  <div class="queue-panel">
    <div class="queue-main">
      <section class="panel host-panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">主播互动</h2>
          </div>
          <div class="panel-heading-actions">
            <el-button @click="stopCurrent">停止当前播放</el-button>
            <el-button type="primary" :loading="hostBusy" @click="submitHostMessage">插入发言</el-button>
          </div>
        </div>
        <div class="panel-body">
          <el-input
            v-model="hostText"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-word-limit
            placeholder="输入要插入的发言内容，例如：感谢大家的陪伴，马上开始抽奖～"
            @keydown.ctrl.enter="submitHostMessage"
          />
          <div class="host-options">
            <label class="form-label">插入位置</label>
            <el-radio-group v-model="hostInsertMode" size="small"><el-radio-button value="next">下一条</el-radio-button></el-radio-group>
            <label class="form-label">输出</label>
            <el-checkbox v-model="hostSubtitle">字幕</el-checkbox>
            <el-checkbox v-model="hostTts">TTS / 口型</el-checkbox>
            <el-checkbox v-model="hostAvatar">Live2D 表演</el-checkbox>
            <el-checkbox v-model="hostPublic">公屏发送（默认关闭）</el-checkbox>
            <label class="form-label">表演</label>
            <el-select v-model="hostPerformance" size="small" style="width: 150px" @focus="refreshCatalog">
              <el-option value="none" label="不表演" />
              <el-option value="manual" label="手动选择表情/动作" />
              <el-option value="ai_match" label="AI 仅匹配表演（正文不变）" />
            </el-select>
            <template v-if="hostPerformance === 'manual'">
              <el-select v-model="hostManualExpression" size="small" style="width: 130px" clearable placeholder="表情（可选）" @focus="refreshCatalog">
                <el-option v-for="name in catalog.expressions" :key="name" :label="name" :value="name" />
              </el-select>
              <el-select v-model="hostManualMotion" size="small" style="width: 130px" clearable placeholder="动作（可选）" @focus="refreshCatalog">
                <el-option v-for="name in catalog.motions" :key="name" :label="name" :value="name" />
              </el-select>
            </template>
          </div>
        </div>
      </section>

      <section class="panel queue-list-panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">统一回复队列</h2>
            <p class="panel-subtitle">
              等待 {{ snapshot?.totalCount ?? 0 }} / 容量 {{ capacity }} · 今日完成 {{ todayCompleted }} · 今日丢弃 {{ todayDropped }}
            </p>
          </div>
          <div class="panel-heading-actions">
            <el-button size="small" plain @click="logDrawer = true">日志{{ logEntries.length ? `（${logEntries.length}）` : "" }}</el-button>
            <el-button size="small" :type="paused ? 'success' : 'warning'" plain @click="togglePaused">{{ paused ? "恢复队列" : "暂停队列" }}</el-button>
            <el-button size="small" plain :disabled="!waiting.length" @click="clearPending">清空等待</el-button>
          </div>
        </div>
        <div v-if="current" class="queue-current" :class="`status-${current.status}`">
          <span class="queue-current-badge">正在输出</span>
          <span class="priority-chip">{{ current.priority.toUpperCase() }}</span>
          <span class="source-chip">{{ srcLabel(current) }}</span>
          <span class="queue-target">{{ targetLabel(current) }}</span>
          <span class="queue-text">{{ current.text || "（无正文）" }}</span>
          <span class="queue-status">{{ statusLabel(current) }}</span>
        </div>
        <div v-else class="queue-current empty"><span class="queue-current-badge idle">空闲</span><span class="queue-text muted">没有正在输出的任务</span></div>
        <div class="queue-table-wrap">
          <el-table :data="waiting" size="small" class="queue-table" empty-text="等待队列为空">
            <el-table-column label="#" width="46" type="index" />
            <el-table-column label="优先级" width="72"><template #default="{ row }"><span class="priority-chip">{{ row.priority.toUpperCase() }}</span></template></el-table-column>
            <el-table-column label="来源" width="72"><template #default="{ row }"><span class="source-chip">{{ srcLabel(row) }}</span></template></el-table-column>
            <el-table-column label="回复对象" min-width="100"><template #default="{ row }">{{ targetLabel(row) }}</template></el-table-column>
            <el-table-column label="触发内容" min-width="130" show-overflow-tooltip><template #default="{ row }">{{ row.triggerText || "—" }}</template></el-table-column>
            <el-table-column label="回复内容" min-width="170" show-overflow-tooltip><template #default="{ row }"><span :class="{ muted: !row.text }">{{ textStateLabel(row) }}</span></template></el-table-column>
            <el-table-column label="状态" width="96"><template #default="{ row }"><span class="status-chip" :class="`status-${row.status}`">{{ statusLabel(row) }}</span></template></el-table-column>
            <el-table-column label="已等待" width="86"><template #default="{ row }">{{ fmtDuration(waitMs(row)) }}</template></el-table-column>
            <el-table-column label="Token" width="70"><template #default="{ row }">{{ row.tokens || "—" }}</template></el-table-column>
            <el-table-column width="66" align="center"><template #default="{ row }"><el-button text type="danger" size="small" @click="cancelTask(row)">取消</el-button></template></el-table-column>
          </el-table>
        </div>
      </section>
    </div>

    <el-drawer v-model="logDrawer" title="简易日志" direction="rtl" size="420px" class="queue-log-drawer">
      <div class="queue-log">
        <div v-for="(entry, index) in logEntries" :key="`${entry.at}-${index}`" class="queue-log-row" :class="`log-${entry.kind}`">
          <span class="queue-time">{{ fmtClock(entry.at) }}</span>
          <span class="log-kind">{{ logKindLabel(entry.kind) }}</span>
          <span class="queue-log-line">{{ entry.line }}</span>
        </div>
        <div v-if="!logEntries.length" class="assistant-empty compact">暂无日志</div>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.queue-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.queue-main {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.host-options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin-top: 12px;
}
.host-options .form-label {
  margin: 0;
}
.queue-current {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  margin-bottom: 10px;
  border-radius: 8px;
  background: rgba(64, 158, 255, 0.08);
  border: 1px solid rgba(64, 158, 255, 0.35);
}
.queue-current.empty {
  background: rgba(128, 128, 128, 0.06);
  border-color: rgba(128, 128, 128, 0.2);
}
.queue-current-badge {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #409eff;
  color: #fff;
  flex-shrink: 0;
}
.queue-current-badge.idle {
  background: #909399;
}
.priority-chip {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(103, 194, 58, 0.15);
  color: #67c23a;
  flex-shrink: 0;
}
.source-chip {
  font-size: 12px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(144, 147, 153, 0.15);
  color: #606266;
  flex-shrink: 0;
}
.queue-target {
  font-weight: 600;
  white-space: nowrap;
}
.queue-text {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.queue-status {
  font-size: 12px;
  color: #409eff;
  flex-shrink: 0;
}
.status-chip {
  font-size: 12px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(64, 158, 255, 0.12);
  color: #409eff;
}
.status-chip.status-failed,
.status-chip.status-dropped {
  background: rgba(245, 108, 108, 0.12);
  color: #f56c6c;
}
.status-chip.status-cancelled {
  background: rgba(230, 162, 60, 0.14);
  color: #e6a23c;
}
.status-chip.status-completed {
  background: rgba(103, 194, 58, 0.15);
  color: #67c23a;
}
/* 固定高度区域：内部滚动，页面不无限延伸 */
.queue-table-wrap {
  max-height: 380px;
  overflow-y: auto;
}
.queue-log {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.queue-log-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  background: rgba(128, 128, 128, 0.05);
  font-size: 12px;
  line-height: 1.5;
}
.queue-time {
  color: #909399;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.log-kind {
  flex-shrink: 0;
  font-size: 11px;
  padding: 0 6px;
  border-radius: 4px;
  background: rgba(64, 158, 255, 0.12);
  color: #409eff;
}
.log-completed .log-kind {
  background: rgba(103, 194, 58, 0.15);
  color: #67c23a;
}
.log-failed .log-kind,
.log-dropped .log-kind {
  background: rgba(245, 108, 108, 0.12);
  color: #f56c6c;
}
.log-cancelled .log-kind {
  background: rgba(230, 162, 60, 0.14);
  color: #e6a23c;
}
.queue-log-line {
  flex: 1;
  min-width: 0;
}
.muted {
  color: #a0a4ab;
}
</style>
