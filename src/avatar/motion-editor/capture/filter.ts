/**
 * 动捕滤波：One Euro 去抖 + 弹簧-阻尼惯性追随。
 * 纯逻辑、不依赖 MediaPipe，可独立单测。
 *
 * 采样约定：动捕按固定帧率逐帧取样（见 face.ts 的 CAPTURE_FPS），
 * 两个滤波器都按固定 dt 设计；特征原始量见 capture/mapping.ts。
 */
import type { CaptureSample } from "./face";

export interface OneEuroOptions {
  /** 截止频率下限（Hz），越大越跟手、越小越稳。 */
  minCutoff: number;
  /** 速度增益：运动越快允许越高截止频率，平衡滞后与抖动。 */
  beta: number;
  /** 速度本身的低通截止频率，一般保持 1Hz。 */
  dcutoff?: number;
}

/** One Euro 滤波器（Casiez  et al., CHI 2012），对低速信号强平滑、高速信号低滞后。 */
export class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;

  constructor(
    private readonly minCutoff: number,
    private readonly beta: number,
    private readonly dt: number,
    private readonly dcutoff = 1,
  ) {}

  private alpha(cutoff: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / this.dt);
  }

  next(x: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      return x;
    }
    const dx = (x - this.xPrev) / this.dt;
    const dxHat = this.dxPrev + this.alpha(this.dcutoff) * (dx - this.dxPrev);
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const xHat = this.xPrev + this.alpha(Math.max(cutoff, 1e-6)) * (x - this.xPrev);
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

/** 对整条曲线做 One Euro 平滑，保持样本时间不变。 */
export function smoothSamples(samples: CaptureSample[], dt: number, options: OneEuroOptions): CaptureSample[] {
  const filter = new OneEuroFilter(options.minCutoff, options.beta, dt, options.dcutoff ?? 1);
  return samples.map((sample) => ({ t: sample.t, value: filter.next(sample.value) }));
}

/**
 * 半隐式欧拉积分的弹簧-阻尼追随器。
 * 输出追随输入但带质量感：起步滞后、到位轻过冲后回落。
 */
export class SpringFollow {
  private x = 0;
  private v = 0;
  private started = false;

  constructor(
    private readonly stiffness: number,
    private readonly damping: number,
    private readonly dt: number,
  ) {}

  next(target: number): number {
    if (!this.started) {
      this.x = target;
      this.started = true;
      return target;
    }
    this.v += (this.stiffness * (target - this.x) - this.damping * this.v) * this.dt;
    this.x += this.v * this.dt;
    return this.x;
  }
}

/** 惯性强度 0~1 → 弹簧参数。强度 0 时退化为直通（调用方应直接跳过）。 */
export function inertiaParams(strength: number): { stiffness: number; damping: number } {
  const k = 180 * strength;
  // 离散仿真调参：k=180、c=12 时阶跃过冲约 12%、13 帧（15fps）内收敛。
  const c = 12 * strength;
  return { stiffness: k, damping: c };
}

/** 对整条曲线施加惯性追随。strength 为 0 时原样返回。 */
export function inertiaSamples(samples: CaptureSample[], dt: number, strength: number): CaptureSample[] {
  if (strength <= 0 || samples.length < 2) return samples;
  const { stiffness, damping } = inertiaParams(strength);
  const spring = new SpringFollow(stiffness, damping, dt);
  return samples.map((sample) => ({ t: sample.t, value: spring.next(sample.value) }));
}
