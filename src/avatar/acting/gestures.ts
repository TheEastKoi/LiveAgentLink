import type { ActingChannel, ChannelValues, GestureIntent, ActingBeat } from "./types";

/** 一个一次性动作的当前输出 */
interface GestureState {
  startMs: number;
  durationMs: number;
  channelValues: ChannelValues;
  /** 是否已经过了峰值，正在回中立 */
  released: boolean;
}

/** 简单脉冲：0 → 1 → 0，带一点缓出 */
function pulse(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 0;
  // 上升快，下降慢
  if (t < 0.35) {
    const x = t / 0.35;
    return x * x * (3 - 2 * x);
  }
  const x = (1 - t) / 0.65;
  return x * x * (3 - 2 * x);
}

/** 阻尼回弹：1 → 0，带一次轻微过冲 */
function damped(t: number): number {
  if (t <= 0) return 1;
  if (t >= 1) return 0;
  const decay = Math.exp(-5 * t);
  const wobble = Math.cos(12 * t) * 0.12 * decay;
  return Math.max(0, decay + wobble);
}

function createGesture(
  intent: GestureIntent,
  strength: number,
  startMs: number,
  durationMs: number,
): GestureState {
  const s = strength;
  const values: ChannelValues = {};
  switch (intent) {
    case "nod":
      values.headPitch = -0.45 * s;
      break;
    case "shake":
      values.headYaw = 0.55 * s;
      break;
    case "tiltLeft":
      values.headRoll = -0.4 * s;
      break;
    case "tiltRight":
      values.headRoll = 0.4 * s;
      break;
    case "lowerHead":
      values.headPitch = 0.35 * s;
      values.gazeY = -0.15 * s;
      break;
    case "lookThinking":
      values.gazeX = -0.35 * s;
      values.gazeY = 0.15 * s;
      values.headYaw = -0.2 * s;
      values.browY_L = 0.1 * s;
      values.browY_R = 0.1 * s;
      break;
    case "none":
    default:
      break;
  }
  return { startMs, durationMs, channelValues: values, released: false };
}

function createBeat(
  beat: ActingBeat,
  startMs: number,
  durationMs: number,
): GestureState {
  const s = beat.strength;
  const values: ChannelValues = {};
  switch (beat.action) {
    case "nod":
      values.headPitch = -0.4 * s;
      break;
    case "glanceLeft":
      values.gazeX = -0.65 * s;
      values.headYaw = -0.2 * s;
      break;
    case "glanceRight":
      values.gazeX = 0.65 * s;
      values.headYaw = 0.2 * s;
      break;
    case "blink":
      values.eyeOpenL = -0.8 * s;
      values.eyeOpenR = -0.8 * s;
      break;
    case "emphasize":
      values.browY_L = 0.2 * s;
      values.browY_R = 0.2 * s;
      values.eyeOpenL = 0.1 * s;
      values.eyeOpenR = 0.1 * s;
      values.headPitch = -0.1 * s;
      break;
    default:
      break;
  }
  return { startMs, durationMs, channelValues: values, released: false };
}

/** 管理一次性语义动作与节拍 */
export class GestureLayer {
  private active: GestureState[] = [];
  private currentPlanId: string | null = null;

  /** 触发一个语义动作 */
  trigger(intent: GestureIntent, strength: number, nowMs: number): void {
    if (intent === "none" || strength <= 0) return;
    this.active.push(createGesture(intent, strength, nowMs, 900));
  }

  /** 新的表演计划到达时，清空旧的一次性动作 */
  startPlan(taskId: string, nowMs: number): void {
    if (this.currentPlanId === taskId) return;
    this.currentPlanId = taskId;
    this.active = [];
  }

  /** 根据语音进度触发节拍 */
  syncBeats(
    beats: ActingBeat[],
    speechProgress: number,
    nowMs: number,
    firedAt: Set<number>,
  ): void {
    for (const beat of beats) {
      if (firedAt.has(beat.at)) continue;
      if (speechProgress >= beat.at) {
        firedAt.add(beat.at);
        this.active.push(createBeat(beat, nowMs, 500));
      }
    }
  }

  /** 计算当前一次性动作的通道输出 */
  sample(nowMs: number): ChannelValues {
    const out: ChannelValues = {};
    this.active = this.active.filter((g) => nowMs - g.startMs < g.durationMs + 50);
    for (const g of this.active) {
      const t = Math.min(1, Math.max(0, (nowMs - g.startMs) / g.durationMs));
      const factor = g.released ? damped(t) : pulse(t);
      for (const [channel, value] of Object.entries(g.channelValues)) {
        const ch = channel as ActingChannel;
        out[ch] = (out[ch] ?? 0) + (value ?? 0) * factor;
      }
    }
    return out;
  }

  reset(): void {
    this.active = [];
    this.currentPlanId = null;
  }
}
