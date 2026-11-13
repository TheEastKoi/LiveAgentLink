import { api } from "./api";

interface SpeechCallbacks {
  onStart: (text: string) => void;
  onIdle: () => void;
  onError: (message: string) => void;
  /**
   * 实时口型能量（0~1），播放期间每帧回调。
   * 来自 Web Audio 时域 RMS，与出声严格同源——杜绝「嘴先动/声先停」的假口型不同步。
   */
  onMouth?: (value: number) => void;
}

/** 两个播报队列（弹幕 + 助手回复）共用一路输出，单例避免多 AudioContext 抢设备 */
let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (!sharedAudioCtx) sharedAudioCtx = new AudioContext();
  return sharedAudioCtx;
}

export class SpeechQueue {
  private queue: string[] = [];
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
    this.draining = false;
    const waiters = this.resumeWaiters.splice(0);
    waiters.forEach((resolve) => resolve());
    this.callbacks.onMouth?.(0);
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
        await this.play(result.audioBase64);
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
    // 合成服务偶发返回空音频：直接报错让上层重试，否则播放永久挂起 → 口型停在「播报中」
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

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(ctx.destination);

    const wave = new Float32Array(analyser.fftSize);
    let pumping = true;
    let raf = 0;
    const pump = (): void => {
      if (!pumping) return;
      raf = window.requestAnimationFrame(pump);
      analyser.getFloatTimeDomainData(wave);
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
