/**
 * 低延迟 Web Audio 瞬时音效引擎（< 20ms 触发，零外部音频资源依赖）：
 * - 基于 AudioContext + 预合成 AudioBuffer 缓存池，规避 HTML5 <audio> 首帧解码延迟；
 * - 内置 8 种常见直播整活短音效，并支持用户上传本地 .mp3/.wav dataURL；
 * - 支持连击升调（Combo Pitch Escalation）：4 秒内同 key 连击逐步提高播放倍速，封顶 1.65x。
 */

export type SfxPresetId =
  | "bonk"
  | "vine_boom"
  | "anime_wow"
  | "coin_combo"
  | "cheer"
  | "alert_siren"
  | "chew"
  | "whoosh";

export interface SfxPresetDef {
  id: SfxPresetId;
  label: string;
}

export const BUILTIN_SFX_LIST: SfxPresetDef[] = [
  { id: "coin_combo", label: "金币连击" },
  { id: "bonk", label: "敲头 Bonk" },
  { id: "vine_boom", label: "震撼低音" },
  { id: "anime_wow", label: "惊喜 Wow" },
  { id: "cheer", label: "欢呼喝彩" },
  { id: "alert_siren", label: "警报铃" },
  { id: "chew", label: "咀嚼投喂" },
  { id: "whoosh", label: "飞入呼啸" },
];

export const SFX_PRESET_IDS: ReadonlySet<string> = new Set(BUILTIN_SFX_LIST.map((item) => item.id));

export const COMBO_PITCH_WINDOW_MS = 4000;
export const MAX_COMBO_PITCH = 1.65;

interface ComboEntry {
  count: number;
  lastAt: number;
}

/** 纯逻辑连击升调跟踪器：4 秒窗口内持续累加连击并线性抬升播放倍速。 */
export class ComboPitchTracker {
  private readonly entries = new Map<string, ComboEntry>();
  private readonly windowMs: number;
  private readonly maxPitch: number;

  constructor(windowMs = COMBO_PITCH_WINDOW_MS, maxPitch = MAX_COMBO_PITCH) {
    this.windowMs = windowMs;
    this.maxPitch = maxPitch;
  }

  next(comboKey: string, pitchStep = 0.06, now = Date.now()): { count: number; playbackRate: number } {
    const key = comboKey.trim() || "default";
    const safeStep = Number.isFinite(pitchStep) ? Math.max(0, Math.min(0.3, pitchStep)) : 0.06;
    const prev = this.entries.get(key);
    const count = prev && now - prev.lastAt <= this.windowMs ? prev.count + 1 : 1;
    this.entries.set(key, { count, lastAt: now });
    if (this.entries.size > 200) {
      for (const [entryKey, entry] of this.entries) {
        if (now - entry.lastAt > this.windowMs * 2) {
          this.entries.delete(entryKey);
        }
      }
      if (this.entries.size > 200) {
        const oldest = this.entries.keys().next().value;
        if (oldest) this.entries.delete(oldest);
      }
    }
    const playbackRate =
      safeStep > 0
        ? Math.round(Math.min(this.maxPitch, 1.0 + (count - 1) * safeStep) * 1000) / 1000
        : 1.0;
    return { count, playbackRate };
  }

  reset(comboKey?: string): void {
    if (comboKey) {
      this.entries.delete(comboKey.trim() || "default");
      return;
    }
    this.entries.clear();
  }
}

export const comboPitchTracker = new ComboPitchTracker();

export interface PlaySfxOptions {
  volume?: number;
  comboKey?: string;
  comboPitchStep?: number;
  customDataUrl?: string;
}

let sfxCtx: AudioContext | null = null;
const presetBuffers = new Map<string, AudioBuffer>();
const customBuffers = new Map<string, Promise<AudioBuffer | null>>();

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sfxCtx) {
    sfxCtx = new Ctor();
  }
  return sfxCtx;
}

function deterministicNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

function renderBuffer(ctx: AudioContext, durationSec: number, sampleFn: (t: number, i: number, sr: number) => number): AudioBuffer {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.round(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const sample = sampleFn(t, i, sampleRate);
    channel[i] = Math.max(-0.98, Math.min(0.98, sample));
  }
  return buffer;
}

function synthesizePresetBuffer(ctx: AudioContext, id: SfxPresetId): AudioBuffer {
  const cached = presetBuffers.get(id);
  if (cached) return cached;

  let buffer: AudioBuffer;
  switch (id) {
    case "bonk": {
      let phase = 0;
      buffer = renderBuffer(ctx, 0.2, (t, _i, sr) => {
        const freq = 140 + 340 * Math.exp(-t * 28);
        phase += (2 * Math.PI * freq) / sr;
        const tri = (2 / Math.PI) * Math.asin(Math.sin(phase));
        const body = Math.sin(phase) * 0.6 + tri * 0.4;
        const click = t < 0.015 ? deterministicNoise(t * 1000) * (1 - t / 0.015) * 0.35 : 0;
        const env = Math.exp(-t * 18);
        return (body * env + click) * 0.85;
      });
      break;
    }
    case "vine_boom": {
      let phase = 0;
      buffer = renderBuffer(ctx, 0.78, (t, _i, sr) => {
        const freq = 42 + 58 * Math.exp(-t * 9);
        phase += (2 * Math.PI * freq) / sr;
        const raw = Math.sin(phase) * 1.6;
        const sat = Math.tanh(raw);
        const click = t < 0.02 ? Math.sin(t * 1800) * (1 - t / 0.02) * 0.4 : 0;
        const env = Math.min(1, t / 0.008) * Math.exp(-t * 4.2);
        return (sat * env + click) * 0.9;
      });
      break;
    }
    case "anime_wow": {
      buffer = renderBuffer(ctx, 0.54, (t) => {
        const glide = 1 + 0.14 * Math.min(1, t / 0.18);
        const f1 = 523.25 * glide;
        const f2 = 659.25 * glide;
        const f3 = 783.99 * glide;
        const f4 = 1046.5 * glide;
        const chord =
          Math.sin(2 * Math.PI * f1 * t) * 0.32 +
          Math.sin(2 * Math.PI * f2 * t) * 0.28 +
          Math.sin(2 * Math.PI * f3 * t) * 0.24 +
          Math.sin(2 * Math.PI * f4 * t) * 0.22;
        const shimmer = 0.82 + 0.18 * Math.sin(2 * Math.PI * 11 * t);
        const env = Math.min(1, t / 0.025) * Math.exp(-Math.max(0, t - 0.08) * 6.2);
        return chord * shimmer * env * 0.82;
      });
      break;
    }
    case "coin_combo": {
      buffer = renderBuffer(ctx, 0.25, (t) => {
        const split = 0.068;
        const freq = t < split ? 987.77 : 1318.51;
        const localT = t < split ? t : t - split;
        const tone =
          Math.sin(2 * Math.PI * freq * t) * 0.72 +
          Math.sin(2 * Math.PI * freq * 2 * t) * 0.18;
        const env =
          t < split
            ? Math.min(1, localT / 0.004) * Math.exp(-localT * 12)
            : Math.min(1, localT / 0.004) * Math.exp(-localT * 14);
        return tone * env * 0.78;
      });
      break;
    }
    case "cheer": {
      let lp = 0;
      let prevNoise = 0;
      buffer = renderBuffer(ctx, 0.8, (t) => {
        const n = deterministicNoise(t * 24000);
        const hp = n - prevNoise * 0.75;
        prevNoise = n;
        lp = lp * 0.78 + hp * 0.22;
        const clapRate = 0.55 + 0.45 * Math.sin(2 * Math.PI * 14 * t);
        const crowd = lp * clapRate * Math.min(1, t / 0.08) * Math.exp(-Math.max(0, t - 0.25) * 3.2);
        const triad =
          (Math.sin(2 * Math.PI * 523.25 * t) +
            Math.sin(2 * Math.PI * 659.25 * t) * 0.8 +
            Math.sin(2 * Math.PI * 783.99 * t) * 0.7) *
          0.16 *
          Math.min(1, t / 0.04) *
          Math.exp(-t * 4.5);
        return crowd * 1.4 + triad;
      });
      break;
    }
    case "alert_siren": {
      let phase = 0;
      buffer = renderBuffer(ctx, 0.68, (t, _i, sr) => {
        const lfo = 0.5 - 0.5 * Math.cos(2 * Math.PI * 3.2 * t);
        const freq = 660 + 280 * lfo;
        phase += (2 * Math.PI * freq) / sr;
        const sq = Math.sin(phase) * 0.75 + Math.sin(phase * 3) * 0.18;
        const env = Math.min(1, t / 0.02) * Math.min(1, (0.68 - t) / 0.08);
        return sq * env * 0.55;
      });
      break;
    }
    case "chew": {
      let lp = 0;
      buffer = renderBuffer(ctx, 0.4, (t) => {
        const cycle = (t * 7.5) % 1;
        const burstEnv = Math.exp(-cycle * 11) * Math.min(1, cycle / 0.08);
        const n = deterministicNoise(t * 16000);
        lp = lp * 0.65 + n * 0.35;
        const pop = Math.sin(2 * Math.PI * (240 + 180 * (1 - cycle)) * t) * 0.35;
        const master = Math.min(1, (0.4 - t) / 0.04);
        return (lp * 0.9 + pop) * burstEnv * master * 0.85;
      });
      break;
    }
    case "whoosh":
    default: {
      let lp = 0;
      let prev = 0;
      buffer = renderBuffer(ctx, 0.34, (t) => {
        const u = t / 0.34;
        const bell = Math.sin(Math.PI * u);
        const n = deterministicNoise(t * 22000);
        const cutoff = 0.08 + 0.35 * bell;
        lp = lp + cutoff * (n - lp);
        const bp = lp - prev * 0.6;
        prev = lp;
        return bp * bell * 1.5;
      });
      break;
    }
  }
  presetBuffers.set(id, buffer);
  return buffer;
}

function decodeCustomBuffer(ctx: AudioContext, dataUrl: string): Promise<AudioBuffer | null> {
  const cached = customBuffers.get(dataUrl);
  if (cached) return cached;
  const pending = (async () => {
    try {
      const response = await fetch(dataUrl);
      const arr = await response.arrayBuffer();
      return await ctx.decodeAudioData(arr);
    } catch {
      return null;
    }
  })();
  customBuffers.set(dataUrl, pending);
  if (customBuffers.size > 30) {
    const oldest = customBuffers.keys().next().value;
    if (oldest) customBuffers.delete(oldest);
  }
  return pending;
}

/** 预热内置音效缓冲，确保首播零冷启动延迟。 */
export function warmupSfxCache(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  for (const item of BUILTIN_SFX_LIST) {
    synthesizePresetBuffer(ctx, item.id);
  }
}

/**
 * 播放瞬时音效；返回本次连击数与实际播放倍速。
 * Node 测试环境或无 AudioContext 时只计算连击升调，不抛错。
 */
export async function playSfx(
  sfxId: string,
  options: PlaySfxOptions = {},
): Promise<{ count: number; playbackRate: number }> {
  const normalizedId: SfxPresetId = SFX_PRESET_IDS.has(sfxId) ? (sfxId as SfxPresetId) : "coin_combo";
  const comboKey = options.comboKey || normalizedId;
  const step = options.comboPitchStep ?? 0;
  const combo =
    step > 0 ? comboPitchTracker.next(comboKey, step) : { count: 1, playbackRate: 1.0 };

  const ctx = getAudioContext();
  if (!ctx) return combo;

  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    let buffer: AudioBuffer | null = null;
    if (options.customDataUrl && options.customDataUrl.startsWith("data:audio/")) {
      buffer = await decodeCustomBuffer(ctx, options.customDataUrl);
    }
    if (!buffer) {
      buffer = synthesizePresetBuffer(ctx, normalizedId);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = combo.playbackRate;
    const gain = ctx.createGain();
    const vol = Number.isFinite(options.volume)
      ? Math.min(1.5, Math.max(0, Number(options.volume)))
      : 0.85;
    gain.gain.value = vol;
    source.connect(gain);
    gain.connect(ctx.destination);
    source.start();
  } catch {
    // WebView 音频上下文受限或解码异常时静默兜底，不阻塞表演队列
  }
  return combo;
}
