/**
 * Push-to-Talk（真人按住开麦接管）与导播热键纯逻辑：
 * - 计算麦克风时域采样 RMS 并映射为归一化口型开合度（0..1）；
 * - 按住说话立即打断当前 AI 语音与队列阻塞，实时推流口型；
 * - 松开后保留 1.5 秒平滑交还缓冲，再恢复 AI 场控播报。
 */

export interface DirectorHotkeys {
  ptt: string;
  panic: string;
  flame: string;
  zoom: string;
}

export const DEFAULT_DIRECTOR_HOTKEYS: DirectorHotkeys = {
  ptt: "F8",
  panic: "Escape",
  flame: "F9",
  zoom: "F10",
};

export function normalizeDirectorHotkeys(raw: unknown): DirectorHotkeys {
  const cfg = (raw && typeof raw === "object" ? raw : {}) as Partial<DirectorHotkeys>;
  const key = (v: unknown, fallback: string) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, 24) : fallback;
  return {
    ptt: key(cfg.ptt, DEFAULT_DIRECTOR_HOTKEYS.ptt),
    panic: key(cfg.panic, DEFAULT_DIRECTOR_HOTKEYS.panic),
    flame: key(cfg.flame, DEFAULT_DIRECTOR_HOTKEYS.flame),
    zoom: key(cfg.zoom, DEFAULT_DIRECTOR_HOTKEYS.zoom),
  };
}

export function computeMicMouthLevel(
  samples: ArrayLike<number>,
  noiseFloor = 0.018,
  gain = 4.5,
): number {
  const len = samples.length;
  if (!len) return 0;
  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const s = Number(samples[i]) || 0;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / len);
  if (rms <= noiseFloor) return 0;
  const normalized = (rms - noiseFloor) * gain;
  return Math.round(Math.min(1, Math.max(0, normalized)) * 1000) / 1000;
}

export interface PushToTalkHooks {
  onStart?: () => void | Promise<void>;
  onHandback?: () => void | Promise<void>;
  onLevel?: (level: number, active: boolean) => void;
  onError?: (message: string) => void;
  handbackDelayMs?: number;
}

export class PushToTalkController {
  private readonly hooks: PushToTalkHooks;
  private active = false;
  private handbackPending = false;
  private handbackTimer: ReturnType<typeof setTimeout> | null = null;
  private rafId = 0;
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;

  constructor(hooks: PushToTalkHooks = {}) {
    this.hooks = hooks;
  }

  isActive(): boolean {
    return this.active;
  }

  isHandingBack(): boolean {
    return this.handbackPending;
  }

  async press(): Promise<boolean> {
    if (this.active) return true;
    if (this.handbackTimer) {
      clearTimeout(this.handbackTimer);
      this.handbackTimer = null;
      this.handbackPending = false;
    }
    this.active = true;
    await this.hooks.onStart?.();

    if (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (!this.active) {
          this.teardownAudio();
          return false;
        }
        const Ctor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctor) {
          this.audioCtx = new Ctor();
          if (this.audioCtx.state === "suspended") {
            await this.audioCtx.resume().catch(() => undefined);
          }
          this.sourceNode = this.audioCtx.createMediaStreamSource(this.stream);
          this.analyser = this.audioCtx.createAnalyser();
          this.analyser.fftSize = 512;
          this.sourceNode.connect(this.analyser);
          this.buffer = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
          this.startPump();
        }
      } catch (error) {
        this.hooks.onError?.(`麦克风启动失败：${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      this.hooks.onLevel?.(0, true);
    }
    return true;
  }

  release(): void {
    if (!this.active) return;
    this.active = false;
    this.teardownAudio();
    this.hooks.onLevel?.(0, false);
    const delay = Math.max(0, this.hooks.handbackDelayMs ?? 1500);
    this.handbackPending = delay > 0;
    if (this.handbackTimer) clearTimeout(this.handbackTimer);
    if (delay === 0) {
      this.handbackPending = false;
      void this.hooks.onHandback?.();
    } else {
      this.handbackTimer = setTimeout(() => {
        this.handbackTimer = null;
        this.handbackPending = false;
        void this.hooks.onHandback?.();
      }, delay);
    }
  }

  dispose(): void {
    this.active = false;
    this.handbackPending = false;
    if (this.handbackTimer) {
      clearTimeout(this.handbackTimer);
      this.handbackTimer = null;
    }
    this.teardownAudio();
  }

  private startPump(): void {
    if (typeof window === "undefined") return;
    const tick = () => {
      this.rafId = 0;
      if (!this.active || !this.analyser || !this.buffer) return;
      this.analyser.getFloatTimeDomainData(this.buffer);
      const level = computeMicMouthLevel(this.buffer);
      this.hooks.onLevel?.(level, true);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private teardownAudio(): void {
    if (this.rafId && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    try {
      this.sourceNode?.disconnect();
      this.analyser?.disconnect();
    } catch {
      // 忽略断开错误
    }
    this.sourceNode = null;
    this.analyser = null;
    this.buffer = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }
}
