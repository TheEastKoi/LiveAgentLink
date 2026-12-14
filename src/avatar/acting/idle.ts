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

/** 扫视-注视视线状态机：以直视前方直播镜头为主，偶尔短暂向左右轻瞥后迅速回看镜头 */
export class SaccadeGazeState {
  private prevX = 0;
  private prevY = 0;
  private targetX = 0;
  private targetY = 0;
  private lookingCenter = true;
  private centerStreak = 1;
  private saccadeStartMs = -1000;
  private saccadeDurationMs = 65;
  private nextSaccadeMs = 0;
  private step = 0;

  sample(nowMs: number, seed: number): { gazeX: number; gazeY: number } {
    if (this.nextSaccadeMs === 0 || nowMs - this.nextSaccadeMs > 60_000) {
      this.nextSaccadeMs = nowMs + 2600;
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

      let holdMs: number;
      if (!this.lookingCenter) {
        // 瞥眼结束后稳定回到前方镜头中心
        this.lookingCenter = true;
        this.centerStreak = 1;
        this.targetX = (r1 - 0.5) * 0.04;
        this.targetY = (r2 - 0.5) * 0.04;
        this.saccadeDurationMs = 60 + r1 * 20;
        holdMs = 3200 + r3 * 2800;
      } else {
        const shouldGlance = r3 > 0.48 || this.centerStreak >= 2;
        if (shouldGlance) {
          this.lookingCenter = false;
          this.centerStreak = 0;
          const sign = (this.step + (r3 > 0.72 ? 1 : 0)) % 2 === 0 ? 1 : -1;
          const magX = 0.16 + r1 * 0.16;
          this.targetX = sign * magX;
          this.targetY = (r2 - 0.5) * 0.14;
          this.saccadeDurationMs = 60 + r1 * 25;
          holdMs = 800 + r2 * 600;
        } else {
          this.centerStreak += 1;
          this.targetX = (r1 - 0.5) * 0.06;
          this.targetY = (r2 - 0.5) * 0.05;
          this.saccadeDurationMs = 55 + r1 * 20;
          holdMs = 2400 + r3 * 2000;
        }
      }
      this.nextSaccadeMs = nowMs + holdMs;
    }
    return this.currentPosition(nowMs);
  }

  peek(nowMs: number): { gazeX: number; gazeY: number } {
    return this.currentPosition(nowMs);
  }

  isLookingCenter(): boolean {
    return this.lookingCenter;
  }

  private currentPosition(nowMs: number): { gazeX: number; gazeY: number } {
    const rawT = Math.min(1, Math.max(0, (nowMs - this.saccadeStartMs) / this.saccadeDurationMs));
    // cubic-out：扫视迅速到位，停留几乎静止（极微弱生理震颤）
    const eased = 1 - Math.pow(1 - rawT, 3);
    const microX = Math.sin(nowMs * 0.0021) * 0.008;
    const microY = Math.cos(nowMs * 0.0017) * 0.006;
    return {
      gazeX: this.prevX + (this.targetX - this.prevX) * eased + microX,
      gazeY: this.prevY + (this.targetY - this.prevY) * eased + microY,
    };
  }

  reset(): void {
    this.prevX = 0;
    this.prevY = 0;
    this.targetX = 0;
    this.targetY = 0;
    this.lookingCenter = true;
    this.centerStreak = 1;
    this.saccadeStartMs = -1000;
    this.saccadeDurationMs = 65;
    this.nextSaccadeMs = 0;
    this.step = 0;
  }
}

type IdleMicroAct =
  | "curiousTilt"
  | "lookAround"
  | "earTwitch"
  | "cozySway"
  | "gentleNod"
  | "softSigh";

const IDLE_MICRO_ACTS: readonly IdleMicroAct[] = [
  "curiousTilt",
  "lookAround",
  "earTwitch",
  "cozySway",
  "gentleNod",
  "softSigh",
];

/** 待机自发微动作调度：每隔几秒自然做出歪头、轻晃、抖耳、环顾等灵动小动作 */
class IdleBehaviorState {
  private activeAct: IdleMicroAct | null = null;
  private startMs = 0;
  private durationMs = 2200;
  private nextAtMs = 1800;
  private step = 0;
  private dir = 1;

  sample(nowMs: number, seed: number): ChannelValues {
    if (nowMs - this.nextAtMs > 60_000) {
      this.activeAct = null;
      this.nextAtMs = nowMs + 1400;
    }
    if (!this.activeAct && nowMs >= this.nextAtMs) {
      this.step += 1;
      const r1 = (Math.sin(this.step * 23.17 + seed * 7.3) + 1) * 0.5;
      const r2 = (Math.sin(this.step * 41.83 + seed * 11.9) + 1) * 0.5;
      const idx = (this.step + Math.floor(r1 * IDLE_MICRO_ACTS.length)) % IDLE_MICRO_ACTS.length;
      this.activeAct = IDLE_MICRO_ACTS[idx];
      this.startMs = nowMs;
      this.durationMs = 1800 + r2 * 1400;
      this.dir = r1 > 0.5 ? 1 : -1;
    }
    if (!this.activeAct) return {};
    const t = (nowMs - this.startMs) / this.durationMs;
    if (t >= 1) {
      const rGap = (Math.sin((this.step + 1) * 31.41 + seed * 5.7) + 1) * 0.5;
      this.activeAct = null;
      this.nextAtMs = nowMs + 4500 + rGap * 4500;
      return {};
    }
    const env = Math.pow(Math.sin(Math.PI * t), 1.25);
    const d = this.dir;
    switch (this.activeAct) {
      case "curiousTilt":
        return {
          headRoll: 0.34 * d * env,
          headYaw: 0.16 * d * env,
          bodyRoll: 0.16 * d * env,
          browY_L: 0.24 * env,
          browY_R: 0.08 * env,
          mouthForm: 0.18 * env,
          earL: 0.45 * d * env,
          earR: -0.25 * d * env,
        };
      case "lookAround":
        return {
          headYaw: 0.2 * d * env,
          headPitch: 0.1 * env,
          bodyYaw: 0.1 * d * env,
          earL: -0.28 * d * env,
          earR: 0.36 * d * env,
        };
      case "earTwitch": {
        const twitch = Math.sin(Math.PI * t) * Math.sin(3 * Math.PI * t);
        return {
          earL: 0.58 * twitch,
          earR: 0.46 * twitch * d,
          headRoll: 0.12 * d * env,
          mouthForm: 0.14 * env,
        };
      }
      case "cozySway": {
        const sway = Math.sin(2 * Math.PI * t) * Math.sin(Math.PI * t);
        return {
          headRoll: 0.28 * d * sway,
          bodyRoll: 0.24 * d * sway,
          headYaw: 0.14 * d * sway,
          earL: 0.36 * sway,
          earR: -0.36 * sway,
          mouthForm: 0.15 * env,
        };
      }
      case "gentleNod": {
        const nod = Math.sin(Math.PI * t) * Math.abs(Math.sin(2 * Math.PI * t));
        return {
          headPitch: -0.28 * nod,
          browY_L: 0.18 * env,
          browY_R: 0.18 * env,
          earL: 0.34 * nod,
          earR: 0.34 * nod,
          mouthForm: 0.12 * env,
        };
      }
      case "softSigh":
        return {
          breath: 0.35 * env,
          headPitch: (t < 0.45 ? 0.16 : -0.18) * env,
          bodyRoll: 0.1 * d * env,
          earL: (t < 0.45 ? 0.25 : -0.32) * env,
          earR: (t < 0.45 ? 0.25 : -0.32) * env,
        };
    }
  }

  reset(): void {
    this.activeAct = null;
    this.nextAtMs = 1800;
    this.step = 0;
  }
}

/** 待机生命感层：眨眼、扫视、呼吸、头部/身体微漂移、自发微动作与耳朵灵动浮动 */
export class IdleLayer {
  private seed: number;
  private blink: BlinkState;
  private gaze = new SaccadeGazeState();
  private behavior = new IdleBehaviorState();

  constructor(seed = 0) {
    this.seed = seed;
    this.blink = new BlinkState(seed);
  }

  sample(
    nowMs: number,
    channels: {
      blink: boolean;
      gaze: boolean;
      breath: boolean;
      head: boolean;
      body?: boolean;
      brows?: boolean;
      mouthForm?: boolean;
      ears?: boolean;
      activityScale?: number;
    },
  ): ChannelValues {
    const values: ChannelValues = {};
    const t = nowMs / 1000;
    const actScale = channels.activityScale ?? 1;
    const micro = this.behavior.sample(nowMs, this.seed);

    if (channels.breath) {
      const baseBreath = noise1d(t * 0.42, this.seed) * 0.45 + 0.5;
      values.breath = Math.max(0, Math.min(1, baseBreath + (micro.breath ?? 0) * actScale));
    }

    if (channels.blink) {
      const blinkVal = this.blink.update(nowMs, this.seed, true);
      values.eyeOpenL = blinkVal;
      values.eyeOpenR = blinkVal;
    }

    let gazeForHeadX = 0;
    let gazeForHeadY = 0;
    const headSwayYaw = noise1d(t * 0.18, this.seed + 4) * 0.18 + (micro.headYaw ?? 0) * actScale;
    if (channels.gaze) {
      // 扫视-注视模型：眼球快速跳变并停留注视，头部滞后微随动；注视镜头时做前庭-眼动代偿保持看向前方
      const { gazeX, gazeY } = this.gaze.sample(nowMs, this.seed);
      values.gazeX =
        channels.head && this.gaze.isLookingCenter()
          ? Math.max(-1, Math.min(1, gazeX - headSwayYaw * 0.25))
          : gazeX;
      values.gazeY = gazeY;
      // 取稍早时刻的扫视点模拟眼动先行（~160ms）
      const lagged = this.gaze.peek(Math.max(0, nowMs - 160));
      gazeForHeadX = lagged.gazeX;
      gazeForHeadY = lagged.gazeY;
    }

    if (channels.head) {
      values.headYaw = headSwayYaw + gazeForHeadX * 0.26;
      values.headPitch =
        noise1d(t * 0.14, this.seed + 5) * 0.16 +
        gazeForHeadY * 0.26 +
        (micro.headPitch ?? 0) * actScale;
      values.headRoll =
        noise1d(t * 0.11, this.seed + 6) * 0.18 + (micro.headRoll ?? 0) * actScale;
    }

    const bodyEnabled = channels.body ?? channels.head;
    if (bodyEnabled) {
      values.bodyYaw =
        noise1d(t * 0.09, this.seed + 7) * 0.2 +
        gazeForHeadX * 0.16 +
        (micro.bodyYaw ?? 0) * actScale;
      values.bodyRoll =
        noise1d(t * 0.08, this.seed + 8) * 0.2 + (micro.bodyRoll ?? 0) * actScale;
    }

    if (channels.brows) {
      const gazeLift = gazeForHeadY * 0.18;
      values.browY_L =
        noise1d(t * 0.22, this.seed + 11) * 0.12 + gazeLift + (micro.browY_L ?? 0) * actScale;
      values.browY_R =
        noise1d(t * 0.21, this.seed + 12) * 0.12 + gazeLift + (micro.browY_R ?? 0) * actScale;
    }

    if (channels.mouthForm) {
      values.mouthForm =
        0.12 +
        noise1d(t * 0.1, this.seed + 14) * 0.08 +
        (micro.mouthForm ?? 0) * actScale;
    }

    if (channels.ears) {
      const floatL = noise1d(t * 0.55, this.seed + 19) * 0.22 + Math.sin(t * 0.9) * 0.08;
      const floatR = noise1d(t * 0.52, this.seed + 23) * 0.22 + Math.sin(t * 0.9 + 0.5) * 0.08;
      values.earL = floatL + gazeForHeadY * 0.16 + (micro.earL ?? 0) * actScale;
      values.earR = floatR + gazeForHeadY * 0.16 + (micro.earR ?? 0) * actScale;
    }

    return values;
  }

  reset(): void {
    this.blink = new BlinkState(this.seed);
    this.gaze.reset();
    this.behavior.reset();
  }
}
