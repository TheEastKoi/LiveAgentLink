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

class PcmStreamPlayback {
  private readonly ctx = getAudioContext();
  private readonly analyser: AnalyserNode;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly wave = new Float32Array(512);
  private readonly donePromise: Promise<void>;
  private resolveDone: () => void = () => {};
  private nextStart = 0;
  private received = false;
  private finished = false;
  private disposed = false;
  private raf: number | undefined;
  private watchdog: number | undefined;
  private failure: Error | null = null;

  constructor(private onMouth?: (value: number) => void) {
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.connect(this.ctx.destination);
    this.donePromise = new Promise((resolve) => { this.resolveDone = resolve; });
  }

  get hasAudio(): boolean {
    return this.received;
  }

  async ready(): Promise<void> {
    if (this.ctx.state === "suspended") {
      await this.ctx.resume().catch(() => {
        throw new Error("音频输出被系统阻止（AudioContext 未唤醒）");
      });
    }
  }

  push(audioBase64: string, playbackRate: number): void {
    if (this.disposed) return;
    try {
      const binary = atob(audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      if (bytes.length === 0 || bytes.length % 2 !== 0) {
        throw new Error("收到不完整的 PCM 音频块");
      }
      const view = new DataView(bytes.buffer);
      const samples = new Float32Array(bytes.length / 2);
      for (let index = 0; index < samples.length; index += 1) {
        samples[index] = view.getInt16(index * 2, true) / 32768;
      }
      const buffer = this.ctx.createBuffer(1, samples.length, 24_000);
      buffer.copyToChannel(samples, 0);
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = playbackRate;
      source.connect(this.analyser);
      this.sources.add(source);
      source.onended = () => {
        this.sources.delete(source);
        source.disconnect();
        if (this.finished && this.sources.size === 0) this.dispose();
      };
      const startAt = this.received
        ? Math.max(this.nextStart, this.ctx.currentTime + 0.2)
        : this.ctx.currentTime + 0.8;
      source.start(startAt);
      this.nextStart = startAt + buffer.duration / playbackRate;
      this.received = true;
      this.startMouthPump();
    } catch (error) {
      this.failure = error instanceof Error ? error : new Error(String(error));
      this.dispose();
    }
  }

  async finish(): Promise<void> {
    this.finished = true;
    if (this.sources.size === 0) {
      this.dispose();
    } else {
      const remainingMs = Math.max(0, (this.nextStart - this.ctx.currentTime) * 1000);
      this.watchdog = window.setTimeout(() => this.dispose(), remainingMs + 8_000);
    }
    await this.donePromise;
    if (this.failure) throw this.failure;
  }

  cancel(): void {
    this.dispose();
  }

  private startMouthPump(): void {
    if (this.raf !== undefined) return;
    const pump = (): void => {
      if (this.disposed) return;
      this.raf = window.requestAnimationFrame(pump);
      this.analyser.getFloatTimeDomainData(this.wave);
      let sum = 0;
      for (let index = 0; index < this.wave.length; index += 1) sum += this.wave[index] * this.wave[index];
      const rms = Math.sqrt(sum / this.wave.length);
      this.onMouth?.(Math.min(1, Math.max(0, (rms - 0.015) * 5)));
    };
    pump();
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const source of this.sources) {
      source.onended = null;
      try { source.stop(); } catch { /* 已结束的节点无需重复停止 */ }
      source.disconnect();
    }
    this.sources.clear();
    if (this.raf !== undefined) window.cancelAnimationFrame(this.raf);
    if (this.watchdog !== undefined) window.clearTimeout(this.watchdog);
    this.analyser.disconnect();
    this.onMouth?.(0);
    this.resolveDone();
  }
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
        // 本地 Breeze 收到首个音频块即开播；其他供应商仍在完整音频就绪后开播。
        // onItemStart 只由真实音频触发，避免网络等待期间皮套空动。
        const stream = new PcmStreamPlayback(this.callbacks.onMouth);
        let streamStarted = false;
        this.cancelPlayback = () => stream.cancel();
        try {
          await stream.ready();
          const result = await api.speakTextStream(item.text, item.voice, (chunk) => {
            if (this.stopped || generation !== this.generation) return;
            stream.push(chunk.audioBase64, chunk.playbackRate);
            if (stream.hasAudio && !streamStarted) {
              streamStarted = true;
              this.callbacks.onItemStart?.(item.taskId, item.text);
            }
          });
          if (this.stopped || generation !== this.generation) break;
          if (result === null) {
            await stream.finish();
          } else {
            stream.cancel();
            this.callbacks.onItemStart?.(item.taskId, item.text);
            await this.play(result.audioBase64, result.playbackRate);
          }
          if (this.stopped || generation !== this.generation) break;
          this.callbacks.onItemEnd?.(item.taskId, true);
        } finally {
          stream.cancel();
          this.cancelPlayback = null;
        }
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
  private async play(audioBase64: string, playbackRate: number): Promise<void> {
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
    source.playbackRate.value = playbackRate;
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
    let watchdog = window.setTimeout(
      () => resolveOnce(),
      (audioBuffer.duration * 1000) / playbackRate + 8_000,
    );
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
