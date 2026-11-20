import { api } from "./api";

/** 语音队列条目：统一回复队列按 taskId 回执，绝不静默丢弃 */
export interface SpeechItem {
  taskId: string;
  text: string;
  /** 陪伴风格独立音色覆盖；空则跟随全局设置 */
  voice?: string;
}

interface SpeechCallbacks {
  /** 某一条开始播音（音频已就绪，即将开播） */
  onItemStart?: (taskId: string, text: string) => void;
  /** 某一条播音结束（ok=true 播完；false 合成失败/被停止/被丢弃） */
  onItemEnd?: (taskId: string, ok: boolean, error?: string) => void;
  /** 队列整体进入空闲（每轮 drain 结束只调一次） */
  onIdle?: () => void;
  /**
   * 实时口型能量（0~1），播放期间每帧回调。
   * 来自 Web Audio 时域 RMS，与出声严格同源——杜绝「嘴先动/声先停」的假口型不同步。
   */
  onMouth?: (value: number) => void;
  /** 音频解码完成，通知本次语音实际时长（毫秒），用于 AI 节拍映射 */
  onItemDuration?: (taskId: string, durationMs: number) => void;
  /** 播放进度 0~1，低频回调（约 100ms 一次），用于触发语义 beats */
  onItemProgress?: (taskId: string, progress: number) => void;
}

/** 两个播报队列（弹幕 + 助手回复）共用一路输出，单例避免多 AudioContext 抢设备 */
let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (!sharedAudioCtx) sharedAudioCtx = new AudioContext();
  return sharedAudioCtx;
}

/** 队列容量：与统一回复队列的 TTS 回执超时配合；满员时新条目失败回执而不是被悄悄挤掉 */
const SPEECH_QUEUE_CAP = 10;

export class SpeechQueue {
  private queue: SpeechItem[] = [];
  private current: SpeechItem | null = null;
  private cancelPlayback: (() => void) | null = null;
  private draining = false;
  private stopped = false;
  private generation = 0;
  private paused = false;
  private resumeWaiters: (() => void)[] = [];

  constructor(private callbacks: SpeechCallbacks) {}

  get pendingCount(): number {
    return this.queue.length + (this.current ? 1 : 0);
  }

  /** 唱歌期间挂起 TTS：当前句播完后不再取下一条，解除暂停后从队列继续 */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) {
      const waiters = this.resumeWaiters.splice(0);
      waiters.forEach((resolve) => resolve());
    }
  }

  enqueue(item: SpeechItem): void {
    this.stopped = false;
    if (this.queue.length >= SPEECH_QUEUE_CAP) {
      // 队列满：本条失败回执，不允许静默挤掉其他任务
      this.callbacks.onItemEnd?.(item.taskId, false, "语音播报队列已满，本条已丢弃");
      return;
    }
    this.queue.push(item);
    if (!this.draining) {
      const generation = ++this.generation;
      void this.drain(generation);
    }
  }

  stop(): void {
    this.generation += 1;
    this.stopped = true;
    // 未播条目全部按失败回执，统一队列据此收尾任务
    const pending = this.queue.splice(0);
    for (const item of pending) {
      this.callbacks.onItemEnd?.(item.taskId, false, "语音队列已停止");
    }
    if (this.current) {
      this.callbacks.onItemEnd?.(this.current.taskId, false, "播放被停止");
      this.current = null;
    }
    this.cancelPlayback?.();
    this.cancelPlayback = null;
    this.draining = false;
    const waiters = this.resumeWaiters.splice(0);
    waiters.forEach((resolve) => resolve());
    this.callbacks.onMouth?.(0);
    this.callbacks.onIdle?.();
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
      const item = this.queue.shift();
      if (!item) continue;
      this.current = item;
      try {
        // 先合成、后开播：onItemStart 会驱动皮套口型，必须在音频就绪后触发，
        // 否则 Edge-TTS 网络合成的几秒里嘴巴空动，音画不同步
        const result = await api.speakText(item.text, item.voice);
        if (this.stopped || generation !== this.generation) break;
        this.callbacks.onItemStart?.(item.taskId, item.text);
        await this.play(result.audioBase64);
        if (this.stopped || generation !== this.generation) break;
        this.callbacks.onItemEnd?.(item.taskId, true);
      } catch (error) {
        if (!this.stopped && generation === this.generation) {
          const message = error instanceof Error ? error.message : String(error);
          this.callbacks.onItemEnd?.(item.taskId, false, message);
        }
      } finally {
        this.current = null;
      }
    }

    if (generation === this.generation) {
      this.draining = false;
      this.callbacks.onIdle?.();
    }
  }

  /**
   * Web Audio 播放：BufferSource → AnalyserNode → 输出。
   * 口型能量直接取自播放链路里的真实波形（RMS），与听到的声音同源同帧，
   * 比 HTMLAudioElement 的 ended 事件驱动精确，也不受元素缓冲影响。
   */
  private async play(audioBase64: string): Promise<void> {
    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    // 合成服务偶发返回空音频：直接报错让上层回执失败，否则播放永久挂起 → 口型停在「播报中」
    if (bytes.length === 0) {
      throw new Error("合成音频为空");
    }
    const ctx = getAudioContext();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {
        throw new Error("音频输出被系统阻止（AudioContext 未唤醒）");
      });
    }
    // decodeAudioData 会 detach 传入的 buffer，必须传副本
    const audioBuffer = await ctx.decodeAudioData(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );

    const durationMs = audioBuffer.duration * 1000;
    this.callbacks.onItemDuration?.(this.current!.taskId, durationMs);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(ctx.destination);

    const wave = new Float32Array(analyser.fftSize);
    let pumping = true;
    let raf = 0;
    let lastProgress = -1;
    const startTime = ctx.currentTime;
    const pump = (): void => {
      if (!pumping) return;
      raf = window.requestAnimationFrame(pump);
      analyser.getFloatTimeDomainData(wave);
      const elapsed = ctx.currentTime - startTime;
      const progress = Math.min(1, Math.max(0, elapsed / audioBuffer.duration));
      if (Math.abs(progress - lastProgress) >= 0.05 || progress === 1) {
        lastProgress = progress;
        this.callbacks.onItemProgress?.(this.current!.taskId, progress);
      }
      let sum = 0;
      for (let i = 0; i < wave.length; i += 1) sum += wave[i] * wave[i];
      const rms = Math.sqrt(sum / wave.length);
      // 语音 RMS 典型 0.05~0.3：去底噪后放大到 0~1
      const value = Math.min(1, Math.max(0, (rms - 0.015) * 5));
      this.callbacks.onMouth?.(value);
    };
    pump();

    // 看门狗：正常情况下 onended 会先到；个别环境播放完却丢事件，
    // 按音频时长兜底放行，避免队列卡死、皮套嘴一直动
    let watchdog = window.setTimeout(() => resolveOnce(), audioBuffer.duration * 1000 + 8_000);
    let settled = false;
    let resolveOnce: () => void = () => {};
    try {
      await new Promise<void>((resolve) => {
        resolveOnce = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        this.cancelPlayback = () => {
          try {
            source.stop();
          } catch {
            // 未 start 或已停止时 stop() 会抛错，忽略
          }
          resolveOnce();
        };
        source.onended = () => resolveOnce();
        source.start();
      });
    } finally {
      pumping = false;
      window.cancelAnimationFrame(raf);
      window.clearTimeout(watchdog);
      this.cancelPlayback = null;
      this.callbacks.onMouth?.(0);
      try {
        analyser.disconnect();
        source.disconnect();
      } catch {
        // 已断开的节点再次 disconnect 会抛错，忽略
      }
    }
  }
}
