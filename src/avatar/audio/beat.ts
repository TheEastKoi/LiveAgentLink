/**
 * 音频节拍律动引擎（Audio-Reactive Beat Engine）：
 * - 对当前播放的歌曲、本地循环 BGM 提取低频段（40Hz ~ 180Hz）瞬时能量与滑动包络；
 * - 输出归一化 beatLevel (0..1) 与瞬态鼓点脉冲 beatPulse (0..1)；
 * - 驱动人物火焰随鼓点呼吸跳动、粒子动效微脉动、以及 Live2D/Live3D 待机踩点点头。
 */

export interface BeatFrame {
  beatLevel: number;
  beatPulse: number;
  isBeat: boolean;
}

export class BeatDetector {
  private avgEnergy = 0.08;
  private pulse = 0;
  private lastBeatAt = 0;
  private lastSampleAt = 0;

  sampleSpectrum(
    bins: Uint8Array,
    sampleRate = 48_000,
    fftSize = 512,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): BeatFrame {
    if (!bins.length) return this.sampleEnergy(0, now);
    const binHz = sampleRate / Math.max(64, fftSize);
    const startIdx = Math.max(1, Math.floor(40 / binHz));
    const endIdx = Math.min(bins.length - 1, Math.max(startIdx, Math.ceil(180 / binHz)));
    let sum = 0;
    let peak = 0;
    for (let i = startIdx; i <= endIdx; i += 1) {
      const val = bins[i] / 255;
      sum += val;
      if (val > peak) peak = val;
    }
    const mean = sum / Math.max(1, endIdx - startIdx + 1);
    const lowEnergy = Math.min(1, mean * 0.65 + peak * 0.35);
    return this.sampleEnergy(lowEnergy, now);
  }

  sampleEnergy(
    rawEnergy: number,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): BeatFrame {
    const energy = Math.min(1, Math.max(0, Number.isFinite(rawEnergy) ? rawEnergy : 0));
    const dtMs = this.lastSampleAt > 0 ? Math.max(1, now - this.lastSampleAt) : 16;
    this.lastSampleAt = now;

    // 衰减脉冲包络（约 240ms 回落）
    this.pulse *= Math.exp(-dtMs / 180);
    if (this.pulse < 0.01) this.pulse = 0;

    // 更新低频背景滑动均值
    const alpha = Math.min(0.2, dtMs / 450);
    this.avgEnergy = this.avgEnergy * (1 - alpha) + energy * alpha;

    const threshold = Math.max(0.22, this.avgEnergy * 1.28);
    let isBeat = false;
    if (energy > threshold && now - this.lastBeatAt >= 220) {
      isBeat = true;
      this.lastBeatAt = now;
      this.pulse = Math.min(1, Math.max(this.pulse, 0.6 + energy * 0.4));
    }

    const beatLevel = Math.round(Math.min(1, Math.max(energy * 0.9, this.pulse * 0.75)) * 1000) / 1000;
    const beatPulse = Math.round(this.pulse * 1000) / 1000;
    return { beatLevel, beatPulse, isBeat };
  }

  reset(): void {
    this.avgEnergy = 0.08;
    this.pulse = 0;
    this.lastBeatAt = 0;
    this.lastSampleAt = 0;
  }
}

export interface BgmPlayerState {
  loaded: boolean;
  fileName: string;
  playing: boolean;
  volume: number;
  inAppSongActive: boolean;
  inAppSongTitle: string;
}

export interface AudioBeatHostHooks {
  emitBeat: (frame: BeatFrame) => void;
}

class AudioBeatManager {
  private readonly detector = new BeatDetector();
  private enabled = true;
  private hooks: AudioBeatHostHooks | null = null;
  private binsBuffer: Uint8Array<ArrayBuffer> | null = null;
  private lastEmitAt = 0;
  private activeEmitting = false;

  // 本地循环 BGM 播放管线
  private audioCtx: AudioContext | null = null;
  private bgmAudio: HTMLAudioElement | null = null;
  private bgmSource: MediaElementAudioSourceNode | null = null;
  private bgmAnalyser: AnalyserNode | null = null;
  private bgmGain: GainNode | null = null;
  private bgmObjectUrl = "";
  private bgmFileName = "";
  private bgmPlaying = false;
  private bgmVolume = 0.45;
  private inAppSongActive = false;
  private inAppSongTitle = "";
  private bgmRaf = 0;
  private stateListeners = new Set<(state: BgmPlayerState) => void>();

  configureHost(hooks: AudioBeatHostHooks): void {
    this.hooks = hooks;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.clearBeat();
    }
  }

  /** 清空节拍能量并同步发一帧归零信号给渲染端 */
  clearBeat(): void {
    this.detector.reset();
    if (this.activeEmitting) {
      this.activeEmitting = false;
      this.hooks?.emitBeat({ beatLevel: 0, beatPulse: 0, isBeat: false });
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  onBgmState(listener: (state: BgmPlayerState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getBgmState());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private notifyBgmState(): void {
    const snap = this.getBgmState();
    for (const cb of this.stateListeners) cb(snap);
  }

  getBgmState(): BgmPlayerState {
    return {
      loaded: Boolean(this.bgmAudio && this.bgmFileName),
      fileName: this.bgmFileName,
      playing: this.bgmPlaying,
      volume: this.bgmVolume,
      inAppSongActive: this.inAppSongActive,
      inAppSongTitle: this.inAppSongTitle,
    };
  }

  /** 标记点歌台应用内音乐（听原唱 / AI 演唱）活跃状态；开启时自动暂停本地上传 BGM 防混音重叠 */
  setInAppSongActive(active: boolean, title = ""): void {
    const cleanTitle = active ? title.trim() : "";
    if (this.inAppSongActive === active && this.inAppSongTitle === cleanTitle) return;
    this.inAppSongActive = active;
    this.inAppSongTitle = cleanTitle;
    if (active && this.bgmPlaying) {
      this.pauseBgm();
    }
    if (!active && !this.bgmPlaying) {
      this.clearBeat();
    }
    this.notifyBgmState();
  }

  /** 接收系统音频环回（外部 QQ 音乐等点歌台播放器）的低频能量；若本地 BGM 或应用内歌曲已在采集则忽略防叠加 */
  sampleExternalEnergy(
    rawEnergy: number,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): BeatFrame {
    if (!this.enabled || this.bgmPlaying || this.inAppSongActive) {
      return { beatLevel: 0, beatPulse: 0, isBeat: false };
    }
    const frame = this.detector.sampleEnergy(rawEnergy, now);
    this.emitThrottled(frame, now);
    return frame;
  }

  sampleAnalyser(
    analyser: AnalyserNode,
    sampleRate = 48_000,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): BeatFrame {
    if (!this.enabled) return { beatLevel: 0, beatPulse: 0, isBeat: false };
    if (!this.binsBuffer || this.binsBuffer.length !== analyser.frequencyBinCount) {
      this.binsBuffer = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    }
    analyser.getByteFrequencyData(this.binsBuffer);
    const frame = this.detector.sampleSpectrum(this.binsBuffer, sampleRate, analyser.fftSize, now);
    this.emitThrottled(frame, now);
    return frame;
  }

  private emitThrottled(frame: BeatFrame, now: number): void {
    if (frame.beatLevel <= 0.015 && frame.beatPulse <= 0.015) {
      if (this.activeEmitting) {
        this.activeEmitting = false;
        this.hooks?.emitBeat({ beatLevel: 0, beatPulse: 0, isBeat: false });
      }
      return;
    }
    this.activeEmitting = true;
    if (now - this.lastEmitAt < 38) return;
    this.lastEmitAt = now;
    this.hooks?.emitBeat(frame);
  }

  async loadBgmFile(file: File): Promise<void> {
    if (typeof window === "undefined") return;
    this.stopBgm();
    if (this.bgmObjectUrl) {
      URL.revokeObjectURL(this.bgmObjectUrl);
      this.bgmObjectUrl = "";
    }
    const url = URL.createObjectURL(file);
    this.bgmObjectUrl = url;
    this.bgmFileName = file.name;

    const audio = new Audio(url);
    audio.loop = true;
    audio.crossOrigin = "anonymous";
    this.bgmAudio = audio;

    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctor) {
      this.audioCtx ??= new Ctor();
      if (this.audioCtx.state === "suspended") {
        await this.audioCtx.resume().catch(() => undefined);
      }
      this.bgmSource = this.audioCtx.createMediaElementSource(audio);
      this.bgmAnalyser = this.audioCtx.createAnalyser();
      this.bgmAnalyser.fftSize = 512;
      this.bgmAnalyser.smoothingTimeConstant = 0.65;
      this.bgmGain = this.audioCtx.createGain();
      this.bgmGain.gain.value = this.bgmVolume;
      this.bgmSource.connect(this.bgmAnalyser);
      this.bgmAnalyser.connect(this.bgmGain);
      this.bgmGain.connect(this.audioCtx.destination);
    }

    await this.playBgm();
  }

  async playBgm(): Promise<void> {
    if (!this.bgmAudio) return;
    if (this.audioCtx?.state === "suspended") {
      await this.audioCtx.resume().catch(() => undefined);
    }
    await this.bgmAudio.play();
    this.bgmPlaying = true;
    this.notifyBgmState();
    this.startBgmPump();
  }

  pauseBgm(): void {
    if (this.bgmAudio) {
      this.bgmAudio.pause();
    }
    this.bgmPlaying = false;
    if (this.bgmRaf) {
      window.cancelAnimationFrame(this.bgmRaf);
      this.bgmRaf = 0;
    }
    if (this.activeEmitting) {
      this.activeEmitting = false;
      this.hooks?.emitBeat({ beatLevel: 0, beatPulse: 0, isBeat: false });
    }
    this.notifyBgmState();
  }

  async toggleBgm(): Promise<void> {
    if (this.bgmPlaying) this.pauseBgm();
    else await this.playBgm();
  }

  setBgmVolume(volume: number): void {
    this.bgmVolume = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 0.45));
    if (this.bgmGain) {
      this.bgmGain.gain.value = this.bgmVolume;
    }
    this.notifyBgmState();
  }

  stopBgm(): void {
    this.pauseBgm();
    if (this.bgmAudio) {
      this.bgmAudio.src = "";
      this.bgmAudio = null;
    }
    try {
      this.bgmSource?.disconnect();
      this.bgmAnalyser?.disconnect();
      this.bgmGain?.disconnect();
    } catch {
      // 忽略已断开节点
    }
    this.bgmSource = null;
    this.bgmAnalyser = null;
    this.bgmGain = null;
    if (this.bgmObjectUrl) {
      URL.revokeObjectURL(this.bgmObjectUrl);
      this.bgmObjectUrl = "";
    }
    this.bgmFileName = "";
    this.notifyBgmState();
  }

  private startBgmPump(): void {
    if (this.bgmRaf || typeof window === "undefined") return;
    const step = () => {
      this.bgmRaf = 0;
      if (!this.bgmPlaying) return;
      if (this.bgmAnalyser && this.audioCtx) {
        this.sampleAnalyser(this.bgmAnalyser, this.audioCtx.sampleRate, performance.now());
      }
      this.bgmRaf = window.requestAnimationFrame(step);
    };
    this.bgmRaf = window.requestAnimationFrame(step);
  }
}

export const audioBeatEngine = new AudioBeatManager();
