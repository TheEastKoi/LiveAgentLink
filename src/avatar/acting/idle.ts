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
    if (!this.inBlink && nowMs - this.nextBlinkMs > 60_000) {
      // 真实运行时 performance.now() 可能已远大于 0，首次采样重排避免首帧立即眨眼
      this.scheduleNext(nowMs, seed);
      return 0;
    }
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

/** 扫视-注视视线状态机：短促跳眼扫视（~65ms）+ 长停留注视（1.5~3.8s） */
export class SaccadeGazeState {
  private prevX = 0;
  private prevY = -0.05;
  private targetX = 0;
  private targetY = -0.05;
  private saccadeStartMs = -1000;
  private saccadeDurationMs = 65;
  private nextSaccadeMs = 0;
  private step = 0;

  sample(nowMs: number, seed: number): { gazeX: number; gazeY: number } {
    if (this.nextSaccadeMs === 0 || nowMs - this.nextSaccadeMs > 60_000) {
      this.nextSaccadeMs = nowMs + 1200;
    }
    if (nowMs >= this.nextSaccadeMs) {
      const current = this.currentPosition(nowMs);
      this.prevX = current.gazeX;
      this.prevY = current.gazeY;
      this.saccadeStartMs = nowMs;
      this.step += 1;
      const r1 = (Math.sin(this.step * 17.31 + seed * 9.7) + 1) * 0.5;
      const r2 = (Math.sin(this.step * 31.17 + seed * 5.3) + 1) * 0.5;
      const r3 = (Math.sin(this.step * 43.91 + seed * 13.1) + 1) * 0.5;
      // 偶尔短暂游离扫视，多数时候落在前方轻偏移（观众注视区）
      const wide = r3 > 0.72;
      this.targetX = wide ? (r1 - 0.5) * 0.68 : (r1 - 0.5) * 0.24;
      this.targetY = wide ? (r2 - 0.5) * 0.34 - 0.02 : (r2 - 0.5) * 0.14 - 0.04;
      this.saccadeDurationMs = 55 + r1 * 25;
      const holdMs = 1500 + r3 * 2300;
      this.nextSaccadeMs = nowMs + holdMs;
    }
    return this.currentPosition(nowMs);
  }

  private currentPosition(nowMs: number): { gazeX: number; gazeY: number } {
    const rawT = Math.min(1, Math.max(0, (nowMs - this.saccadeStartMs) / this.saccadeDurationMs));
    // cubic-out：扫视迅速到位，停留几乎静止（极微弱生理震颤）
    const eased = 1 - Math.pow(1 - rawT, 3);
    const microX = Math.sin(nowMs * 0.0021) * 0.012;
    const microY = Math.cos(nowMs * 0.0017) * 0.008;
    return {
      gazeX: this.prevX + (this.targetX - this.prevX) * eased + microX,
      gazeY: this.prevY + (this.targetY - this.prevY) * eased + microY,
    };
  }

  reset(): void {
    this.prevX = 0;
    this.prevY = -0.05;
    this.targetX = 0;
    this.targetY = -0.05;
    this.nextSaccadeMs = 0;
    this.step = 0;
  }
}

/** 待机生命感层：眨眼、扫视、呼吸、头部微漂移（含眼动先行头随动） */
export class IdleLayer {
  private seed: number;
  private blink: BlinkState;
  private gaze = new SaccadeGazeState();

  constructor(seed = 0) {
    this.seed = seed;
    this.blink = new BlinkState(seed);
  }

  sample(
    nowMs: number,
    channels: { blink: boolean; gaze: boolean; breath: boolean; head: boolean; body?: boolean },
  ): ChannelValues {
    const values: ChannelValues = {};
    const t = nowMs / 1000;

    if (channels.breath) {
      values.breath = noise1d(t * 0.4, this.seed) * 0.5 + 0.5;
    }

    if (channels.blink) {
      const blinkVal = this.blink.update(nowMs, this.seed, true);
      values.eyeOpenL = blinkVal;
      values.eyeOpenR = blinkVal;
    }

    let gazeForHeadX = 0;
    let gazeForHeadY = 0;
    if (channels.gaze) {
      // 扫视-注视模型：眼球快速跳变并停留注视，头部滞后微随动
      const { gazeX, gazeY } = this.gaze.sample(nowMs, this.seed);
      values.gazeX = gazeX;
      values.gazeY = gazeY;
      // 取稍早时刻的扫视点模拟眼动先行（~160ms）
      const lagged = this.gaze.sample(Math.max(0, nowMs - 160), this.seed);
      gazeForHeadX = lagged.gazeX;
      gazeForHeadY = lagged.gazeY;
    }

    if (channels.head) {
      values.headYaw = noise1d(t * 0.12, this.seed + 4) * 0.15 + gazeForHeadX * 0.22;
      values.headPitch = noise1d(t * 0.09, this.seed + 5) * 0.1 + gazeForHeadY * 0.18;
      values.headRoll = noise1d(t * 0.07, this.seed + 6) * 0.08;
    }

    const bodyEnabled = channels.body ?? channels.head;
    if (bodyEnabled) {
      values.bodyYaw = noise1d(t * 0.06, this.seed + 7) * 0.1 + gazeForHeadX * 0.08;
      values.bodyRoll = noise1d(t * 0.05, this.seed + 8) * 0.08;
    }

    return values;
  }

  reset(): void {
    this.blink = new BlinkState(this.seed);
    this.gaze.reset();
  }
}
