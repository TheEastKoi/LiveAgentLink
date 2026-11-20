import type { ActingChannel, ChannelValues } from "./types";

/** 可复现种子的 1D 噪声：简单 sin 叠加 */
function noise1d(x: number, seed: number): number {
  const a = Math.sin(x * 1.3 + seed * 12.34);
  const b = Math.sin(x * 3.7 + seed * 45.67) * 0.5;
  const c = Math.sin(x * 9.1 + seed * 78.9) * 0.25;
  return (a + b + c) / 1.75;
}

/** 眨眼状态机 */
class BlinkState {
  lastBlinkMs = 0;
  nextBlinkMs = 0;
  durationMs = 120;
  inBlink = false;

  constructor(seed: number) {
    this.scheduleNext(0, seed);
  }

  private scheduleNext(nowMs: number, seed: number): void {
    // 随机间隔 2~6 秒
    const interval = 2000 + ((Math.sin(seed * 111.1) + 1) * 0.5 + Math.random()) * 4000;
    this.nextBlinkMs = nowMs + interval;
  }

  update(nowMs: number, seed: number, eyeChannelOpen: boolean): number {
    if (!eyeChannelOpen) return 0;
    if (!this.inBlink && nowMs >= this.nextBlinkMs) {
      this.inBlink = true;
      this.lastBlinkMs = nowMs;
      this.durationMs = 100 + ((Math.sin(seed * 222.2) + 1) * 0.5) * 80;
    }
    if (this.inBlink) {
      const t = (nowMs - this.lastBlinkMs) / this.durationMs;
      if (t >= 1) {
        this.inBlink = false;
        this.scheduleNext(nowMs, seed);
        return 0;
      }
      // 快速闭合再打开
      const phase = t < 0.35 ? t / 0.35 : (1 - t) / 0.65;
      return -Math.max(0, Math.min(1, phase));
    }
    return 0;
  }
}

/** 待机生命感层：眨眼、扫视、呼吸、头部微漂移 */
export class IdleLayer {
  private seed: number;
  private blinkL: BlinkState;
  private blinkR: BlinkState;

  constructor(seed = 0) {
    this.seed = seed;
    this.blinkL = new BlinkState(seed);
    this.blinkR = new BlinkState(seed + 1);
  }

  sample(
    nowMs: number,
    channels: { blink: boolean; gaze: boolean; breath: boolean; head: boolean },
  ): ChannelValues {
    const values: ChannelValues = {};
    const t = nowMs / 1000;

    if (channels.breath) {
      values.breath = noise1d(t * 0.4, this.seed) * 0.5 + 0.5;
    }

    if (channels.blink) {
      values.eyeOpenL = this.blinkL.update(nowMs, this.seed, true);
      values.eyeOpenR = this.blinkR.update(nowMs, this.seed + 1, true);
    }

    if (channels.gaze) {
      // 慢速扫视，停留后回归
      values.gazeX = noise1d(t * 0.25, this.seed + 2) * 0.35;
      values.gazeY = noise1d(t * 0.18, this.seed + 3) * 0.2 - 0.05;
    }

    if (channels.head) {
      values.headYaw = noise1d(t * 0.12, this.seed + 4) * 0.15;
      values.headPitch = noise1d(t * 0.09, this.seed + 5) * 0.1;
      values.headRoll = noise1d(t * 0.07, this.seed + 6) * 0.08;
      values.bodyYaw = noise1d(t * 0.06, this.seed + 7) * 0.1;
      values.bodyRoll = noise1d(t * 0.05, this.seed + 8) * 0.08;
    }

    return values;
  }

  reset(): void {
    this.blinkL = new BlinkState(this.seed);
    this.blinkR = new BlinkState(this.seed + 1);
  }
}
