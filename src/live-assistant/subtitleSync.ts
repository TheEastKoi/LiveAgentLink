export type SubtitleTag = "ai" | "tts";

export interface SubtitleSyncPayload {
  taskId: string;
  text: string;
  tag: SubtitleTag;
  translation?: string;
  waitForTts?: boolean;
}

interface PendingEntry {
  text: string;
  tag: SubtitleTag;
  translation?: string;
  timer: ReturnType<typeof setTimeout> | null;
}

const MAX_RECENT_STARTED = 32;

/**
 * 语音-字幕同步协调器：
 * 当某条回复同时启用了 TTS 与字幕（`waitForTts === true`）时，先暂存字幕正文，
 * 等 SpeechQueue 在真正开播出声瞬间触发 `onSpeechStart(taskId)` 再推上屏幕；
 * 若 TTS 先于事件起播、合成失败或超时兜底，自动放行不丢字。
 */
export class PendingSubtitleSync {
  private readonly pending = new Map<string, PendingEntry>();
  private readonly startedTaskIds = new Set<string>();

  constructor(
    private readonly emitSubtitle: (text: string, tag: SubtitleTag, translation?: string) => void,
    private readonly fallbackTimeoutMs = 15_000,
  ) {}

  onSubtitle(payload: SubtitleSyncPayload): void {
    const { taskId, text, tag, translation, waitForTts } = payload;
    if (!waitForTts || this.startedTaskIds.has(taskId)) {
      this.emitSubtitle(text, tag, translation);
      return;
    }

    const existing = this.pending.get(taskId);
    if (existing?.timer) clearTimeout(existing.timer);

    const timer =
      this.fallbackTimeoutMs > 0
        ? setTimeout(() => {
            const held = this.pending.get(taskId);
            if (!held) return;
            this.pending.delete(taskId);
            this.emitSubtitle(held.text, held.tag, held.translation);
          }, this.fallbackTimeoutMs)
        : null;

    this.pending.set(taskId, { text, tag, translation, timer });
  }

  onSpeechStart(taskId: string): void {
    this.startedTaskIds.add(taskId);
    if (this.startedTaskIds.size > MAX_RECENT_STARTED) {
      const oldest = this.startedTaskIds.values().next().value;
      if (oldest !== undefined) this.startedTaskIds.delete(oldest);
    }
    const held = this.pending.get(taskId);
    if (!held) return;
    if (held.timer) clearTimeout(held.timer);
    this.pending.delete(taskId);
    this.emitSubtitle(held.text, held.tag, held.translation);
  }

  onSpeechEnd(taskId: string, ok: boolean): void {
    const held = this.pending.get(taskId);
    if (!held) return;
    if (held.timer) clearTimeout(held.timer);
    this.pending.delete(taskId);
    if (!ok) {
      this.emitSubtitle(held.text, held.tag, held.translation);
    }
  }

  clearAll(): void {
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this.pending.clear();
  }
}
