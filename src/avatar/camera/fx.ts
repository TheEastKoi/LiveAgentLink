/**
 * 动态镜头与画面滤镜弹簧控制器（Layer 2 CameraRig）：
 * - 作用于角色舞台外层容器的瞬时位移/缩放/旋转/CSS滤镜；
 * - 完全不修改、不污染用户持久化的 modelView 参数；
 * - 无活跃特效时 active = false，渲染层零空转消耗。
 */

export type CameraFxAction = "shake" | "zoom_punch" | "flash" | "disco" | "glitch" | "bw_slow";

export interface CameraFxDef {
  id: CameraFxAction;
  label: string;
  defaultDurationMs: number;
}

export const CAMERA_FX_ACTIONS: CameraFxDef[] = [
  { id: "zoom_punch", label: "推脸特写", defaultDurationMs: 3200 },
  { id: "shake", label: "震屏冲击", defaultDurationMs: 650 },
  { id: "flash", label: "闪白高光", defaultDurationMs: 420 },
  { id: "disco", label: "迪斯科变色", defaultDurationMs: 2600 },
  { id: "glitch", label: "故障撕裂", defaultDurationMs: 750 },
  { id: "bw_slow", label: "黑白聚焦", defaultDurationMs: 1800 },
];

export const CAMERA_FX_IDS: ReadonlySet<string> = new Set(CAMERA_FX_ACTIONS.map((item) => item.id));

export interface CameraFxPayload {
  action: CameraFxAction;
  strength?: number;
  durationMs?: number;
}

export interface CameraFxFrame {
  active: boolean;
  transform: string;
  transformOrigin: string;
  filter: string;
  flashOpacity: number;
  vignetteOpacity: number;
  zoomOffset: number;
  shakeX: number;
  shakeY: number;
  rollDeg: number;
}

interface ActiveCameraFx {
  action: CameraFxAction;
  strength: number;
  startedAt: number;
  durationMs: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function defaultDurationOf(action: CameraFxAction): number {
  return CAMERA_FX_ACTIONS.find((item) => item.id === action)?.defaultDurationMs ?? 900;
}

export function normalizeCameraAction(raw: unknown): CameraFxAction {
  return typeof raw === "string" && CAMERA_FX_IDS.has(raw) ? (raw as CameraFxAction) : "zoom_punch";
}

export class CameraFxController {
  private readonly effects: ActiveCameraFx[] = [];

  trigger(payload: CameraFxPayload, now = typeof performance !== "undefined" ? performance.now() : Date.now()): void {
    const action = normalizeCameraAction(payload.action);
    const strength = clamp(Number(payload.strength ?? 1) || 1, 0.1, 1.5);
    const durationMs = clamp(
      Number(payload.durationMs ?? defaultDurationOf(action)) || defaultDurationOf(action),
      200,
      8000,
    );
    // 同类镜头冲击刷新计时，避免叠出过大幅度
    const existingIndex = this.effects.findIndex((item) => item.action === action);
    const next: ActiveCameraFx = { action, strength, startedAt: now, durationMs };
    if (existingIndex >= 0) {
      this.effects[existingIndex] = next;
    } else {
      this.effects.push(next);
    }
  }

  sample(now = typeof performance !== "undefined" ? performance.now() : Date.now()): CameraFxFrame {
    for (let i = this.effects.length - 1; i >= 0; i -= 1) {
      if (now - this.effects[i].startedAt >= this.effects[i].durationMs) {
        this.effects.splice(i, 1);
      }
    }
    if (this.effects.length === 0) {
      return {
        active: false,
        transform: "none",
        transformOrigin: "50% 19%",
        filter: "none",
        flashOpacity: 0,
        vignetteOpacity: 0,
        zoomOffset: 0,
        shakeX: 0,
        shakeY: 0,
        rollDeg: 0,
      };
    }

    let tx = 0;
    let ty = 0;
    let roll = 0;
    let scale = 1;
    let flashOpacity = 0;
    let vignetteOpacity = 0;
    const filters: string[] = [];

    for (const fx of this.effects) {
      const elapsed = Math.max(0, now - fx.startedAt);
      const t = clamp(elapsed / fx.durationMs, 0, 1);
      const s = fx.strength;

      switch (fx.action) {
        case "shake": {
          const decay = Math.exp(-4.5 * t);
          const phase = elapsed * 0.085;
          tx += Math.sin(phase) * 16 * s * decay;
          ty += Math.cos(phase * 1.37) * 11 * s * decay;
          roll += Math.sin(phase * 0.72) * 2.1 * s * decay;
          break;
        }
        case "zoom_punch": {
          // 三段电影级推脸特写：干脆推近 -> 充足停留欣赏 -> 平稳缓慢收回
          const attackEnd = Math.min(0.14, 240 / fx.durationMs);
          const holdEnd = 0.72;
          const peak = 0.36 * s;
          let zoom = 0;
          if (t < attackEnd) {
            const u = t / Math.max(0.01, attackEnd);
            zoom = (1 - Math.pow(1 - u, 3)) * peak;
          } else if (t < holdEnd) {
            const holdU = (t - attackEnd) / Math.max(0.01, holdEnd - attackEnd);
            zoom = peak + Math.sin(holdU * Math.PI) * 0.025 * s;
          } else {
            const u = (t - holdEnd) / Math.max(0.01, 1 - holdEnd);
            const easeOut = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
            zoom = peak * (1 - easeOut);
          }
          scale += zoom;
          break;
        }
        case "flash": {
          const peak = Math.min(0.85, 0.62 * s);
          const curve = t < 0.14 ? t / 0.14 : Math.exp(-6.5 * ((t - 0.14) / 0.86));
          flashOpacity = Math.max(flashOpacity, peak * curve);
          filters.push(`brightness(${(1 + 0.55 * s * curve).toFixed(2)})`);
          break;
        }
        case "disco": {
          const fade = t > 0.8 ? (1 - t) / 0.2 : 1;
          const hue = (elapsed * 0.36) % 360;
          const sat = 1 + 0.45 * s * fade;
          const bright = 1 + 0.1 * Math.sin(elapsed * 0.025) * s * fade;
          filters.push(`hue-rotate(${hue.toFixed(0)}deg) saturate(${sat.toFixed(2)}) brightness(${bright.toFixed(2)})`);
          break;
        }
        case "glitch": {
          const decay = Math.exp(-2.6 * t);
          const step = Math.floor(elapsed / 48);
          const jitter = Math.sin(step * 17.3) > 0.25 ? Math.sin(step * 43.1) : 0;
          const dx = jitter * 12 * s * decay;
          tx += dx * 0.6;
          const split = Math.max(2, Math.abs(jitter) * 6 * s * decay);
          filters.push(
            `drop-shadow(${split.toFixed(1)}px 0 0 rgba(255,40,95,0.65)) drop-shadow(${(-split).toFixed(1)}px 0 0 rgba(0,225,255,0.65)) contrast(${(1 + 0.22 * decay).toFixed(2)})`,
          );
          break;
        }
        case "bw_slow": {
          const env = t < 0.12 ? t / 0.12 : t > 0.78 ? (1 - t) / 0.22 : 1;
          const gray = clamp(0.95 * Math.min(1.1, s) * env, 0, 1);
          filters.push(`grayscale(${gray.toFixed(2)}) contrast(${(1 + 0.16 * env).toFixed(2)})`);
          vignetteOpacity = Math.max(vignetteOpacity, clamp(0.55 * env, 0, 0.7));
          scale += 0.08 * Math.min(1.2, s) * env;
          break;
        }
      }
    }

    const transformParts: string[] = [];
    if (Math.abs(tx) > 0.05 || Math.abs(ty) > 0.05) {
      transformParts.push(`translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`);
    }
    if (Math.abs(scale - 1) > 0.001) {
      transformParts.push(`scale(${clamp(scale, 0.75, 1.65).toFixed(4)})`);
    }
    if (Math.abs(roll) > 0.02) {
      transformParts.push(`rotate(${roll.toFixed(2)}deg)`);
    }

    return {
      active: true,
      transform: transformParts.length ? transformParts.join(" ") : "none",
      transformOrigin: "50% 19%",
      filter: filters.length ? filters.join(" ") : "none",
      flashOpacity,
      vignetteOpacity,
      zoomOffset: clamp(scale - 1, -0.25, 0.65),
      shakeX: tx,
      shakeY: ty,
      rollDeg: roll,
    };
  }

  hasActive(): boolean {
    return this.effects.length > 0;
  }

  reset(): void {
    this.effects.length = 0;
  }
}
