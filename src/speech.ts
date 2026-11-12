import { api } from "./api";

interface SpeechCallbacks {
  onStart: (text: string) => void;
  onIdle: () => void;
  onError: (message: string) => void;
}

export class SpeechQueue {
  private queue: string[] = [];
  private audio: HTMLAudioElement | null = null;
  private objectUrl: string | null = null;
  private cancelPlayback: (() => void) | null = null;
  private draining = false;
  private stopped = false;
  private generation = 0;
  private paused = false;
  private resumeWaiters: (() => void)[] = [];

  constructor(private callbacks: SpeechCallbacks) {}

  get pendingCount(): number {
    return this.queue.length + (this.draining ? 1 : 0);
  }

  /** 唱歌期间挂起 TTS：当前句播完后不再取下一条，解除暂停后从队列继续 */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) {
      const waiters = this.resumeWaiters.splice(0);
      waiters.forEach((resolve) => resolve());
    }
  }

  enqueue(text: string): void {
    this.stopped = false;
    if (this.queue.length >= 10) this.queue.shift();
    this.queue.push(text);
    if (!this.draining) {
      const generation = ++this.generation;
      void this.drain(generation);
    }
  }

  stop(): void {
    this.generation += 1;
    this.stopped = true;
    this.queue = [];
    this.cancelPlayback?.();
    this.cancelPlayback = null;
    this.audio?.pause();
    this.audio = null;
    this.revokeObjectUrl();
    this.draining = false;
    const waiters = this.resumeWaiters.splice(0);
    waiters.forEach((resolve) => resolve());
    this.callbacks.onIdle();
  }

  private async drain(generation: number): Promise<void> {
    this.draining = true;

    while (
      this.queue.length > 0 &&
      !this.stopped &&
      generation === this.generation
    ) {
      if (this.paused) {
        await new Promise<void>((resolve) => this.resumeWaiters.push(resolve));
        continue;
      }
      const text = this.queue.shift();
      if (!text) continue;
      try {
        // 先合成、后开播：onStart 会驱动皮套口型，必须在音频就绪后触发，
        // 否则 Edge-TTS 网络合成的几秒里嘴巴空动，音画不同步
        const result = await api.speakText(text);
        if (this.stopped || generation !== this.generation) break;
        this.callbacks.onStart(text);
        await this.play(result.audioBase64, result.mimeType);
      } catch (error) {
        if (!this.stopped && generation === this.generation) {
          this.callbacks.onError(error instanceof Error ? error.message : String(error));
        }
      }
    }

    if (generation === this.generation) {
      this.draining = false;
      this.callbacks.onIdle();
    }
  }

  private async play(audioBase64: string, mimeType: string): Promise<void> {
    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    // 合成服务偶发返回空音频：直接报错让上层重试，否则 Audio 不触发 ended/error，
    // play() 永久挂起 → 口型停在「播报中」一直动
    if (bytes.length === 0) {
      throw new Error("合成音频为空");
    }
    this.objectUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    const audio = new Audio(this.objectUrl);
    this.audio = audio;

    // 看门狗：正常情况下 ended/error 会先到；个别环境音频放完却丢事件，
    // 按音频时长兜底放行，避免队列卡死、皮套嘴一直动
    let watchdog = window.setTimeout(() => resolveOnce(), 120_000);
    let settled = false;
    let resolveOnce: () => void = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        resolveOnce = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const settleReject = (error: Error) => {
          if (settled) return;
          settled = true;
          reject(error);
        };
        this.cancelPlayback = resolveOnce;
        audio.onloadedmetadata = () => {
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            window.clearTimeout(watchdog);
            watchdog = window.setTimeout(() => resolveOnce(), audio.duration * 1000 + 8_000);
          }
        };
        audio.onended = () => resolveOnce();
        audio.onerror = () => settleReject(new Error("浏览器无法播放合成音频"));
        void audio.play().catch(() => settleReject(new Error("音频播放被系统阻止")));
      });
    } finally {
      window.clearTimeout(watchdog);
      this.cancelPlayback = null;
      this.audio = null;
      this.revokeObjectUrl();
    }
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }
}
