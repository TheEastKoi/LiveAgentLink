import { api } from "./api";

/** 语音队列条目：统一回复队列按 taskId 回执，绝不静默丢弃 */
export interface SpeechItem {
  taskId: string;
  text: string;
  /** 陪伴风格独立音色覆盖；空则跟随全局设置 */
  voice?: string;
}

export interface MouthFrame {
  open: number;
  /** -1=圆唇(o/u) ~ +1=展唇(i/e) */
  form: number;
  energy: number;
}

interface SpeechCallbacks {
  /** 某一条开始播音（音频已就绪，即将开播） */
  onItemStart?: (taskId: string, text: string) => void;
  /** 某一条播音结束（ok=true 播完；false 合成失败/被停止/被丢弃） */
  onItemEnd?: (taskId: string, ok: boolean, error?: string) => void;
  /** 队列整体进入空闲（每轮 drain 结束只调一次） */
  onIdle?: () => void;
  /**
   * 实时口型能量（0~1）与多频段元音嘴型（form -1~1），播放期间以 ~30Hz 节流回调。
   * 来自 Web Audio 时域 RMS 与频谱元音比值，与出声严格同源。
   */
  onMouth?: (value: number, frame?: MouthFrame) => void;
  /** 音频解码完成，通知本次语音实际时长（毫秒），用于 AI 节拍映射 */
  onItemDuration?: (taskId: string, durationMs: number) => void;
  /** 播放进度 0~1，低频回调（约 100ms 一次），用于触发语义 beats */
  onItemProgress?: (taskId: string, progress: number) => void;
}

/** 从 AnalyserNode 抽出开口幅度（RMS）与元音嘴型（低频 / 中高频能量比） */
function analyzeAudioMouth(
  analyser: AnalyserNode,
  wave: Float32Array<ArrayBuffer>,
  bins: Uint8Array<ArrayBuffer>,
  sampleRate: number,
  prevForm: number,
): MouthFrame {
  analyser.getFloatTimeDomainData(wave);
  let sum = 0;
  for (let i = 0; i < wave.length; i += 1) sum += wave[i] * wave[i];
  const rms = Math.sqrt(sum / wave.length);
  const open = Math.min(1, Math.max(0, (rms - 0.015) * 5));
  if (open < 0.03) {
    return { open: 0, form: prevForm * 0.8, energy: rms };
  }
  analyser.getByteFrequencyData(bins);
  const binHz = sampleRate / analyser.fftSize;
  const lowStart = Math.max(1, Math.floor(220 / binHz));
  const lowEnd = Math.min(bins.length - 1, Math.ceil(850 / binHz));
  const highStart = Math.max(lowEnd + 1, Math.floor(1100 / binHz));
  const highEnd = Math.min(bins.length - 1, Math.ceil(3000 / binHz));
  let low = 0;
  for (let i = lowStart; i <= lowEnd; i += 1) low += bins[i];
  low /= Math.max(1, lowEnd - lowStart + 1);
  let high = 0;
  for (let i = highStart; i <= highEnd; i += 1) high += bins[i];
  high /= Math.max(1, highEnd - highStart + 1);
  // 中高频明显占优 → 展唇(i/e)；低频能量集中 → 圆唇(o/u)
  const ratio = (high - low * 0.68) / Math.max(24, high + low);
  const rawForm = Math.max(-1, Math.min(1, ratio * 2.1));
  const form = prevForm * 0.55 + rawForm * 0.45;
  return { open, form, energy: rms };
}

/** 两个播报队列（弹幕 + 助手回复）共用一路输出，单例避免多 AudioContext 抢设备 */
let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (!sharedAudioCtx) sharedAudioCtx = new AudioContext();
  return sharedAudioCtx;
}

export interface PcmStreamTriggerInput {
  chunkCount: number;
  bufferedDurationSec: number;
  decodeElapsedSec: number;
  decodeAudioSec: number;
}

/**
 * 判断 PCM 流是否已具备平滑边收边播条件（剥离首包 prefill 等待时间，只看真实解码速率）。
 */
export function shouldStartPcmStream(input: PcmStreamTriggerInput): boolean {
  if (input.chunkCount < 3 || input.bufferedDurationSec < 0.45) return false;
  if (input.decodeAudioSec <= 0) return false;
  const decodeRtf = input.decodeElapsedSec / input.decodeAudioSec;
  return decodeRtf < 0.96;
}

interface BufferedPcmChunk {
  samples: Float32Array;
  durationSec: number;
  playbackRate: number;
}

class PcmStreamPlayback {
  private readonly ctx = getAudioContext();
  private readonly analyser: AnalyserNode;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly wave = new Float32Array(new ArrayBuffer(512 * 4));
  private readonly bins = new Uint8Array(new ArrayBuffer(256));
  private readonly donePromise: Promise<void>;
  private readonly bufferedChunks: BufferedPcmChunk[] = [];
  private firstChunkAtMs: number | null = null;
  private firstChunkDurationSec = 0;
  private bufferedDurationSec = 0;
  private bufferedPlaybackRate = 1;
  private resolveDone: () => void = () => {};
  private nextStart = 0;
  private startAnchor = 0;
  private received = false;
  private streamingStarted = false;
  private finished = false;
  private disposed = false;
  private raf: number | undefined;
  private watchdog: number | undefined;
  private failure: Error | null = null;
  private prevForm = 0;
  private lastMouthEmitAt = 0;
  private lastProgress = -1;
  private estimatedDurationSec: number;

  constructor(
    private onMouth?: (value: number, frame?: MouthFrame) => void,
    private onProgress?: (progress: number) => void,
    private onPlaybackBegin?: (durationMs: number) => void,
    estimatedDurationMs = 2400,
  ) {
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.connect(this.ctx.destination);
    this.estimatedDurationSec = Math.max(0.8, estimatedDurationMs / 1000);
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
      const rate = Math.max(0.25, playbackRate || 1);
      const chunkSec = samples.length / 24_000 / rate;
      this.received = true;
      this.bufferedPlaybackRate = rate;

      if (!this.streamingStarted) {
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (this.firstChunkAtMs === null) {
          this.firstChunkAtMs = now;
          this.firstChunkDurationSec = chunkSec;
        }
        this.bufferedChunks.push({ samples, durationSec: chunkSec, playbackRate: rate });
        this.bufferedDurationSec += chunkSec;
        const decodeElapsedSec = Math.max(0.01, (now - this.firstChunkAtMs) / 1000);
        const decodeAudioSec = Math.max(0, this.bufferedDurationSec - this.firstChunkDurationSec);
        // 只按首包之后的真实解码速率评估 RTF（忽略 prefill 耗时）：
        // 解码快于实时（RTF < 0.96）且已有 >=0.45s（>=3 块）缓冲即刻边收边播；
        // 若确实慢于实时才缓存在 finish() 整句拼接播完。
        if (
          shouldStartPcmStream({
            chunkCount: this.bufferedChunks.length,
            bufferedDurationSec: this.bufferedDurationSec,
            decodeElapsedSec,
            decodeAudioSec,
          })
        ) {
          this.flushBufferedAsStream();
        }
        return;
      }

      this.scheduleSamples(samples, rate, 0.05);
    } catch (error) {
      this.failure = error instanceof Error ? error : new Error(String(error));
      this.dispose();
    }
  }

  private scheduleSamples(samples: Float32Array, playbackRate: number, initialLeadSec: number): void {
    if (this.disposed || samples.length === 0) return;
    const buffer = this.ctx.createBuffer(1, samples.length, 24_000);
    const channelCopy = new Float32Array(samples.length);
    channelCopy.set(samples);
    buffer.copyToChannel(channelCopy, 0);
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
    const startAt =
      this.nextStart > 0
        ? Math.max(this.nextStart, this.ctx.currentTime + 0.04)
        : this.ctx.currentTime + initialLeadSec;
    if (this.startAnchor === 0) {
      this.startAnchor = startAt;
    }
    source.start(startAt);
    this.nextStart = startAt + buffer.duration / playbackRate;
    this.estimatedDurationSec = Math.max(
      this.estimatedDurationSec,
      this.nextStart - this.startAnchor,
    );
    this.startMouthPump();
  }

  private flushBufferedAsStream(): void {
    if (this.streamingStarted || this.bufferedChunks.length === 0) return;
    this.streamingStarted = true;
    const queued = this.bufferedChunks.splice(0);
    for (let i = 0; i < queued.length; i += 1) {
      const c = queued[i];
      this.scheduleSamples(c.samples, c.playbackRate, i === 0 ? 0.1 : 0.05);
    }
    this.onPlaybackBegin?.(Math.max(this.estimatedDurationSec * 1000, this.bufferedDurationSec * 1000));
  }

  private flushBufferedAsSingleBuffer(): void {
    if (this.streamingStarted || this.bufferedChunks.length === 0) return;
    this.streamingStarted = true;
    const queued = this.bufferedChunks.splice(0);
    let totalLen = 0;
    for (const c of queued) totalLen += c.samples.length;
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of queued) {
      merged.set(c.samples, offset);
      offset += c.samples.length;
    }
    const rate = queued[0]?.playbackRate ?? this.bufferedPlaybackRate;
    const exactDurationMs = (merged.length / 24_000 / rate) * 1000;
    this.estimatedDurationSec = Math.max(0.2, exactDurationMs / 1000);
    this.scheduleSamples(merged, rate, 0.05);
    this.onPlaybackBegin?.(exactDurationMs);
  }

  async finish(): Promise<void> {
    this.finished = true;
    if (!this.streamingStarted && this.bufferedChunks.length > 0) {
      this.flushBufferedAsSingleBuffer();
    }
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
      const elapsed = Math.max(0, this.ctx.currentTime - this.startAnchor);
      const progress = Math.min(
        1,
        Math.max(0, this.estimatedDurationSec > 0 ? elapsed / this.estimatedDurationSec : 0),
      );
      if (Math.abs(progress - this.lastProgress) >= 0.05 || progress === 1) {
        this.lastProgress = progress;
        this.onProgress?.(progress);
      }
      const now = performance.now();
      if (now - this.lastMouthEmitAt < 32) return;
      this.lastMouthEmitAt = now;
      const frame = analyzeAudioMouth(
        this.analyser,
        this.wave,
        this.bins,
        this.ctx.sampleRate || 48000,
        this.prevForm,
      );
      this.prevForm = frame.form;
      this.onMouth?.(frame.open, frame);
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
    this.onMouth?.(0, { open: 0, form: 0, energy: 0 });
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
      const taskId = item.taskId;
      this.current = item;
      try {
        // 本地 Breeze 具备自适应抗抖动缓冲：RTF 快于实时则流式开播，慢于实时则整句拼好无缝开播；
        // onItemStart 只在真正开播出声时触发，保证皮套口型与声音严格同步。
        const estimatedMs = Math.max(1200, item.text.length * 220);
        let streamStarted = false;
        const stream = new PcmStreamPlayback(
          this.callbacks.onMouth,
          (progress) => this.callbacks.onItemProgress?.(taskId, progress),
          (durationMs) => {
            if (!streamStarted && !this.stopped && generation === this.generation) {
              streamStarted = true;
              this.callbacks.onItemStart?.(taskId, item.text);
              this.callbacks.onItemDuration?.(taskId, durationMs);
            }
          },
          estimatedMs,
        );
        this.cancelPlayback = () => stream.cancel();
        try {
          await stream.ready();
          const result = await api.speakTextStream(item.text, item.voice, (chunk) => {
            if (this.stopped || generation !== this.generation) return;
            stream.push(chunk.audioBase64, chunk.playbackRate);
          });
          if (this.stopped || generation !== this.generation) break;
          if (result === null) {
            if (!stream.hasAudio) {
              throw new Error("合成音频为空");
            }
            await stream.finish();
          } else {
            stream.cancel();
            this.callbacks.onItemStart?.(taskId, item.text);
            await this.play(taskId, result.audioBase64, result.playbackRate, generation);
          }
          if (this.stopped || generation !== this.generation) break;
          this.callbacks.onItemEnd?.(taskId, true);
        } finally {
          stream.cancel();
          this.cancelPlayback = null;
        }
      } catch (error) {
        if (!this.stopped && generation === this.generation) {
          const message = error instanceof Error ? error.message : String(error);
          this.callbacks.onItemEnd?.(taskId, false, message);
        }
      } finally {
        if (generation === this.generation) {
          this.current = null;
        }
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
  private async play(
    taskId: string,
    audioBase64: string,
    playbackRate: number,
    generation: number,
  ): Promise<void> {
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
    if (this.stopped || generation !== this.generation) return;
    // decodeAudioData 会 detach 传入的 buffer，必须传副本
    const audioBuffer = await ctx.decodeAudioData(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    if (this.stopped || generation !== this.generation) return;

    const rate = Math.max(0.25, playbackRate || 1);
    const durationSec = audioBuffer.duration / rate;
    const durationMs = durationSec * 1000;
    this.callbacks.onItemDuration?.(taskId, durationMs);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.playbackRate.value = rate;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(ctx.destination);

    const wave = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    const bins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    let pumping = true;
    let raf = 0;
    let lastProgress = -1;
    let lastMouthEmitAt = 0;
    let prevForm = 0;
    const startTime = ctx.currentTime;
    const pump = (): void => {
      if (!pumping) return;
      raf = window.requestAnimationFrame(pump);
      const elapsed = ctx.currentTime - startTime;
      const progress = Math.min(1, Math.max(0, durationSec > 0 ? elapsed / durationSec : 1));
      if (Math.abs(progress - lastProgress) >= 0.05 || progress === 1) {
        lastProgress = progress;
        this.callbacks.onItemProgress?.(taskId, progress);
      }
      const now = performance.now();
      if (now - lastMouthEmitAt < 32) return;
      lastMouthEmitAt = now;
      const frame = analyzeAudioMouth(
        analyser,
        wave,
        bins,
        ctx.sampleRate || 48000,
        prevForm,
      );
      prevForm = frame.form;
      this.callbacks.onMouth?.(frame.open, frame);
    };
    pump();

    // 看门狗：正常情况下 onended 会先到；个别环境播放完却丢事件，
    // 按音频时长兜底放行，避免队列卡死、皮套嘴一直动
    let watchdog = window.setTimeout(() => resolveOnce(), durationMs + 8_000);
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
        if (this.stopped || generation !== this.generation) {
          resolveOnce();
          return;
        }
        source.onended = () => resolveOnce();
        source.start();
      });
    } finally {
      pumping = false;
      window.cancelAnimationFrame(raf);
      window.clearTimeout(watchdog);
      this.cancelPlayback = null;
      this.callbacks.onMouth?.(0, { open: 0, form: 0, energy: 0 });
      try {
        analyser.disconnect();
        source.disconnect();
      } catch {
        // 已断开的节点再次 disconnect 会抛错，忽略
      }
    }
  }
}
