/**
 * 直播间装扮的内置粒子动效：零素材、纯 canvas 绘制，随皮套窗口实时渲染。
 * startAvatarEffect 返回停止函数，图层移除/停用/窗口卸载时必须调用。
 */

export interface AvatarEffectPreset {
  id: string;
  label: string;
  /** 主题色：选中芯片的高亮配色、列表图标的描边色 */
  color: string;
  /** 列表缩略图用的镂空 SVG（inner markup，stroke/fill 用 currentColor） */
  icon: string;
}

export const AVATAR_EFFECTS: AvatarEffectPreset[] = [
  {
    id: "snow",
    label: "飘雪",
    color: "#7fa8e8",
    icon: '<path d="M12 3.5v17M5 7l14 10M19 7L5 17M12 3.5 10 5.6M12 3.5l2 2.1M12 20.5l-2-2.1M12 20.5l2-2.1" />',
  },
  {
    id: "sakura",
    label: "樱花",
    color: "#e88aa8",
    icon: '<circle cx="12" cy="7" r="3" /><circle cx="16.8" cy="10.6" r="3" /><circle cx="14.9" cy="16.4" r="3" /><circle cx="9.1" cy="16.4" r="3" /><circle cx="7.2" cy="10.6" r="3" /><circle cx="12" cy="12.4" r="1.2" />',
  },
  {
    id: "star",
    label: "星光闪烁",
    color: "#e8b23a",
    icon: '<path d="M12 3.5c.7 4.6 2.4 6.3 7 7-4.6.7-6.3 2.4-7 7-.7-4.6-2.4-6.3-7-7 4.6-.7 6.3-2.4 7-7z" /><path d="M18.5 15.5v4M16.5 17.5h4" />',
  },
  {
    id: "bubble",
    label: "上升气泡",
    color: "#4ab8dc",
    icon: '<circle cx="9" cy="14.5" r="3.4" /><circle cx="15" cy="9" r="2.3" /><circle cx="17.6" cy="16.6" r="1.3" /><path d="M7.6 13a2.6 2.6 0 0 1 1.8-2.2" />',
  },
  {
    id: "maple",
    label: "枫叶飘落",
    color: "#d97838",
    icon: '<path d="M12 3.5c4.5 5 6 9.5 0 17-6-7.5-4.5-12 0-17z" /><path d="M12 8v8.5M12 11l-2.5-1.8M12 13.5l2.5-1.8" />',
  },
  {
    id: "firefly",
    label: "萤火虫",
    color: "#9cc43c",
    icon: '<circle cx="12" cy="12" r="3" /><path d="M12 4.5v2M12 17.5v2M4.5 12h2M17.5 12h2M6.7 6.7l1.4 1.4M15.9 15.9l1.4 1.4M17.3 6.7l-1.4 1.4M8.1 15.9l-1.4 1.4" />',
  },
  {
    id: "rain",
    label: "细雨",
    color: "#6a8ac8",
    icon: '<path d="M8 4 5.6 9M13 4l-2.4 5M18 4l-2.4 5M10.5 13l-2.4 5M15.5 13l-2.4 5" />',
  },
  {
    id: "heart",
    label: "爱心漂浮",
    color: "#e86a9c",
    icon: '<path d="M12 20s-6.8-4.2-6.8-8.8A3.8 3.8 0 0 1 12 8.7a3.8 3.8 0 0 1 6.8 2.5C18.8 15.8 12 20 12 20z" />',
  },
  {
    id: "confetti",
    label: "彩带飘落",
    color: "#a86ad8",
    icon: '<path d="M7 4l1.8 2.8M14.5 3l-.8 3M19.5 6.5 17 8.5" /><rect x="7.8" y="11.5" width="3" height="3" rx=".5" transform="rotate(22 9.3 13)" /><circle cx="15.8" cy="13.8" r="1.4" /><path d="m10.8 19 2.8 1M17 17.5l1.6 2.4" />',
  },
  {
    id: "fireworks",
    label: "放烟花",
    color: "#ff7a45",
    icon: '<circle cx="12" cy="12" r="2" /><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" />',
  },
  {
    id: "flame",
    label: "人物火焰",
    color: "#a855f7",
    icon: '<path d="M12 2.8c.4 3.1-1.9 4.7-1.9 7.2 0 1.4 1 2.4 2.2 2.4 1.6 0 2.6-1.5 2.3-3.5 2.5 1.8 3.9 4.5 3.4 7.3-.6 3.1-3.1 5-6 5s-5.7-2-6-5.2c-.3-3.2 1.8-6.4 6-13.2z" />',
  },
];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vr: number;
  phase: number;
  alpha: number;
  /** 部分动效按粒子取色（枫叶/爱心/彩带） */
  color?: string;
}

interface EffectDef {
  count: (w: number, h: number) => number;
  init: (w: number, h: number) => Particle;
  step: (p: Particle, w: number, h: number, dt: number) => void;
  draw: (ctx: CanvasRenderingContext2D, p: Particle) => void;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/** 粒子数量按图层面积换算，封顶避免小窗口过密、大窗口掉帧 */
function densityCount(w: number, h: number, per: number, cap: number): number {
  return Math.max(24, Math.min(cap, Math.round((w * h) / per)));
}

function respawnTop(p: Particle, w: number): void {
  p.y = -6;
  p.x = rand(0, w);
  p.phase = rand(0, Math.PI * 2);
}

const EFFECT_DEFS: Record<string, EffectDef> = {
  snow: {
    count: (w, h) => densityCount(w, h, 14000, 220),
    init: (w, h) => ({
      x: rand(0, w),
      y: rand(-h, 0),
      vx: rand(-8, 8),
      vy: rand(18, 55),
      size: rand(1.2, 3.4),
      rot: 0,
      vr: 0,
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.5, 1),
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 1.2;
      p.x += (p.vx + Math.sin(p.phase) * 12) * dt;
      p.y += p.vy * dt;
      if (p.y > h + 6) respawnTop(p, w);
      if (p.x < -6) p.x = w + 6;
      else if (p.x > w + 6) p.x = -6;
    },
    draw: (ctx, p) => {
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    },
  },
  sakura: {
    count: (w, h) => densityCount(w, h, 26000, 130),
    init: (w, h) => ({
      x: rand(0, w),
      y: rand(-h, 0),
      vx: rand(-14, 14),
      vy: rand(22, 48),
      size: rand(3, 6.5),
      rot: rand(0, Math.PI * 2),
      vr: rand(-2.4, 2.4),
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.65, 1),
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 1.6;
      p.rot += p.vr * dt;
      p.x += (p.vx + Math.sin(p.phase) * 18) * dt;
      p.y += p.vy * dt;
      if (p.y > h + 8) respawnTop(p, w);
      if (p.x < -8) p.x = w + 8;
      else if (p.x > w + 8) p.x = -8;
    },
    draw: (ctx, p) => {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot + Math.sin(p.phase) * 0.4);
      ctx.globalAlpha = p.alpha;
      // 缺口朝下的扇形花瓣
      ctx.fillStyle = "#f6b8c8";
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, p.size, Math.PI * 0.15, Math.PI * 0.85);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.beginPath();
      ctx.arc(-p.size * 0.25, -p.size * 0.15, p.size * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },
  },
  star: {
    count: (w, h) => densityCount(w, h, 9000, 160),
    init: (w, h) => ({
      x: rand(0, w),
      y: rand(0, h),
      vx: 0,
      vy: 0,
      size: rand(0.8, 2.4),
      rot: 0,
      vr: 0,
      phase: rand(0, Math.PI * 2),
      alpha: 1,
    }),
    step: (p, _w, _h, dt) => {
      // 用 size 派生每颗星固定的闪烁频率，避免每帧随机导致频率抖动
      p.phase += dt * (1.4 + p.size);
    },
    draw: (ctx, p) => {
      const twinkle = 0.25 + 0.75 * Math.abs(Math.sin(p.phase));
      ctx.globalAlpha = twinkle;
      ctx.fillStyle = "#ffe9a8";
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      // 十字星芒
      ctx.globalAlpha = twinkle * 0.5;
      ctx.strokeStyle = "#fff6d8";
      ctx.lineWidth = 0.6;
      const r = p.size * 3;
      ctx.beginPath();
      ctx.moveTo(p.x - r, p.y);
      ctx.lineTo(p.x + r, p.y);
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x, p.y + r);
      ctx.stroke();
    },
  },
  bubble: {
    count: (w, h) => densityCount(w, h, 32000, 90),
    init: (w, h) => ({
      x: rand(0, w),
      y: rand(h * 0.4, h + 20),
      vx: rand(-6, 6),
      vy: rand(24, 60),
      size: rand(2, 7),
      rot: 0,
      vr: 0,
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.35, 0.8),
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 2;
      p.x += (p.vx + Math.sin(p.phase) * 10) * dt;
      p.y -= p.vy * dt;
      if (p.y < -10) {
        p.y = h + 10;
        p.x = rand(0, w);
      }
      if (p.x < -10) p.x = w + 10;
      else if (p.x > w + 10) p.x = -10;
    },
    draw: (ctx, p) => {
      ctx.globalAlpha = p.alpha;
      ctx.strokeStyle = "rgba(190,225,255,0.9)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = p.alpha * 0.7;
      ctx.fillStyle = "rgba(255,255,255,0.8)";
      ctx.beginPath();
      ctx.arc(p.x - p.size * 0.35, p.y - p.size * 0.35, p.size * 0.22, 0, Math.PI * 2);
      ctx.fill();
    },
  },
  maple: {
    count: (w, h) => densityCount(w, h, 30000, 120),
    init: (w, h) => ({
      x: rand(0, w),
      y: rand(-h, 0),
      vx: rand(-14, 14),
      vy: rand(26, 58),
      size: rand(3.5, 7),
      rot: rand(0, Math.PI * 2),
      vr: rand(-2.6, 2.6),
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.7, 1),
      color: ["#e0763a", "#d94f30", "#e8a13c"][Math.floor(rand(0, 3))],
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 1.5;
      p.rot += p.vr * dt;
      p.x += (p.vx + Math.sin(p.phase) * 16) * dt;
      p.y += p.vy * dt;
      if (p.y > h + 8) respawnTop(p, w);
      if (p.x < -8) p.x = w + 8;
      else if (p.x > w + 8) p.x = -8;
    },
    draw: (ctx, p) => {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot + Math.sin(p.phase) * 0.35);
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color ?? "#e0763a";
      // 枫叶轮廓：五裂瓣用压扁的椭圆近似，叶柄一笔
      ctx.beginPath();
      ctx.ellipse(0, 0, p.size, p.size * 0.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, p.size * 0.5);
      ctx.lineTo(0, p.size * 1.3);
      ctx.strokeStyle = p.color ?? "#e0763a";
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();
    },
  },
  firefly: {
    count: (w, h) => densityCount(w, h, 45000, 70),
    init: (w, h) => ({
      x: rand(0, w),
      y: rand(0, h),
      vx: rand(-12, 12),
      vy: rand(-10, 10),
      size: rand(1, 2.2),
      rot: 0,
      vr: 0,
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.55, 1),
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 2;
      p.x += (p.vx + Math.sin(p.phase * 0.7) * 14) * dt;
      p.y += (p.vy + Math.cos(p.phase * 0.9) * 10) * dt;
      if (p.x < 0) p.vx = Math.abs(p.vx);
      else if (p.x > w) p.vx = -Math.abs(p.vx);
      if (p.y < 0) p.vy = Math.abs(p.vy);
      else if (p.y > h) p.vy = -Math.abs(p.vy);
    },
    draw: (ctx, p) => {
      // 三层同心圆模拟辉光，避免渐变开销
      const glow = 0.35 + 0.65 * Math.sin(p.phase) ** 2;
      const r = p.size;
      ctx.globalAlpha = p.alpha * glow * 0.12;
      ctx.fillStyle = "#d8f878";
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = p.alpha * glow * 0.3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = p.alpha * glow;
      ctx.fillStyle = "#f4ffd8";
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    },
  },
  rain: {
    count: (w, h) => densityCount(w, h, 9000, 180),
    init: (w, h) => ({
      x: rand(0, w * 1.1),
      y: rand(-h, 0),
      vx: rand(-60, -25),
      vy: rand(520, 820),
      size: rand(0.6, 1.3),
      rot: 0,
      vr: 0,
      phase: 0,
      alpha: rand(0.25, 0.55),
    }),
    step: (p, w, h, dt) => {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.y > h + 14) {
        p.y = rand(-40, -10);
        p.x = rand(0, w * 1.1);
      }
    },
    draw: (ctx, p) => {
      const len = 12 + p.size * 8;
      ctx.globalAlpha = p.alpha;
      ctx.strokeStyle = "#a8bede";
      ctx.lineWidth = p.size;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.02, p.y - len);
      ctx.stroke();
    },
  },
  heart: {
    count: (w, h) => densityCount(w, h, 60000, 55),
    init: (w, h) => ({
      x: rand(0, w),
      y: rand(h * 0.3, h + 15),
      vx: rand(-6, 6),
      vy: rand(16, 36),
      size: rand(4.5, 10),
      rot: 0,
      vr: 0,
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.5, 0.95),
      color: ["#ff7eb6", "#ff9ec4", "#f65d96"][Math.floor(rand(0, 3))],
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 1.6;
      p.rot = Math.sin(p.phase) * 0.22;
      p.x += (p.vx + Math.sin(p.phase) * 10) * dt;
      p.y -= p.vy * dt;
      if (p.y < -15) {
        p.y = h + 12;
        p.x = rand(0, w);
      }
    },
    draw: (ctx, p) => {
      const s = p.size / 5;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.scale(s, s);
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color ?? "#ff7eb6";
      ctx.beginPath();
      ctx.moveTo(0, 2.6);
      ctx.bezierCurveTo(-5.2, -1.6, -2.6, -5.6, 0, -2.4);
      ctx.bezierCurveTo(2.6, -5.6, 5.2, -1.6, 0, 2.6);
      ctx.fill();
      ctx.restore();
    },
  },
  confetti: {
    count: (w, h) => densityCount(w, h, 20000, 140),
    init: (w, h) => ({
      x: rand(0, w),
      y: rand(-h, 0),
      vx: rand(-24, 24),
      vy: rand(48, 125),
      size: rand(5, 10),
      rot: rand(0, Math.PI * 2),
      vr: rand(-5, 5),
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.8, 1),
      color: ["#ff6b6b", "#ffd93d", "#6bcb77", "#4d96ff", "#c780fa", "#ff9f45"][
        Math.floor(rand(0, 6))
      ],
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 2;
      p.rot += p.vr * dt;
      p.x += (p.vx + Math.sin(p.phase) * 18) * dt;
      p.y += p.vy * dt;
      if (p.y > h + 8) respawnTop(p, w);
      if (p.x < -8) p.x = w + 8;
      else if (p.x > w + 8) p.x = -8;
    },
    draw: (ctx, p) => {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color ?? "#ffd93d";
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      ctx.restore();
    },
  },
  fireworks: {
    count: (w, h) => densityCount(w, h, 24000, 90),
    init: (w, h) => ({
      x: rand(w * 0.08, w * 0.92),
      y: rand(0, h * 0.78),
      vx: rand(-26, 26),
      vy: rand(-18, 28),
      size: rand(2.2, 4.6),
      rot: 0,
      vr: rand(-3, 3),
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.65, 1),
      color: ["#ffd93d", "#ff6b9d", "#5ce1e6", "#c084fc", "#ff9f43"][Math.floor(rand(0, 5))],
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 6;
      p.x += p.vx * dt;
      p.y += p.vy * dt + 14 * dt;
      if (p.phase > Math.PI * 4 || p.y > h + 8) {
        p.x = rand(w * 0.08, w * 0.92);
        p.y = rand(h * 0.08, h * 0.7);
        p.phase = 0;
      }
    },
    draw: (ctx, p) => {
      const twinkle = 0.4 + 0.6 * Math.abs(Math.sin(p.phase));
      ctx.save();
      ctx.globalAlpha = p.alpha * twinkle;
      ctx.fillStyle = p.color ?? "#ffd93d";
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },
  },
  flame: {
    count: (w, h) => densityCount(w, h, 14000, 140),
    init: (w, h) => ({
      x: rand(w * 0.15, w * 0.85),
      y: rand(h * 0.2, h + 12),
      vx: rand(-14, 14),
      vy: rand(45, 110),
      size: rand(1.8, 4.4),
      rot: 0,
      vr: 0,
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.55, 1),
      color: ["#c084fc", "#a855f7", "#f472b6", "#fde047"][Math.floor(rand(0, 4))],
    }),
    step: (p, w, h, dt) => {
      p.phase += dt * 4.5;
      p.x += (p.vx + Math.sin(p.phase) * 26) * dt;
      p.y -= p.vy * dt;
      if (p.y < -12) {
        p.y = h + 10;
        p.x = rand(w * 0.15, w * 0.85);
      }
      if (p.x < -12) p.x = w + 12;
      else if (p.x > w + 12) p.x = -12;
    },
    draw: (ctx, p) => {
      const flicker = 0.55 + 0.45 * Math.sin(p.phase);
      ctx.globalAlpha = p.alpha * flicker;
      ctx.fillStyle = p.color ?? "#c084fc";
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    },
  },
};

export interface StartAvatarEffectOptions {
  /** 一次性爆发时把初始粒子直接铺满当前画布可见区，避免从上方幕外缓慢落入 */
  spawnInView?: boolean;
}

/** 在画布上启动动效循环；返回停止函数（cancel 动画帧）。
 * `getScale` 可选：粒子大小倍率（0.4-2.5，1=原始），每次绘制时读取，改动即时生效。 */
export function startAvatarEffect(
  canvas: HTMLCanvasElement,
  effectId: string,
  getScale?: () => number,
  options?: StartAvatarEffectOptions,
): () => void {
  const def = EFFECT_DEFS[effectId] ?? EFFECT_DEFS.snow;
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => undefined;
  let particles: Particle[] = [];
  let raf = 0;
  let last = performance.now();
  // 粒子只是氛围效果：240Hz 屏上按 240fps 重绘纯属浪费，限到 30fps
  const frameInterval = 1000 / 30;
  let lastDraw = 0;
  const tick = (now: number) => {
    if (now - lastDraw < frameInterval) {
      raf = requestAnimationFrame(tick);
      return;
    }
    lastDraw = now;
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w > 0 && h > 0) {
      // 尺寸变化（窗口缩放/DPR 变化）时重建缓冲并重铺粒子
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        particles = [];
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (particles.length === 0) {
        const total = def.count(w, h);
        for (let i = 0; i < total; i += 1) {
          const p = def.init(w, h);
          if (options?.spawnInView) {
            p.y = rand(0, h);
          }
          particles.push(p);
        }
      }
      for (const p of particles) {
        def.step(p, w, h, dt);
        // 粒子大小倍率：绘制时套用，配置变化无需重建循环即生效
        const scale = getScale ? Math.max(0.2, getScale()) : 1;
        def.draw(ctx, scale === 1 ? p : { ...p, size: p.size * scale });
      }
      ctx.globalAlpha = 1;
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rot: number;
  vr: number;
  flip: number;
  vflip: number;
  color: string;
  shape: "ribbon" | "diamond" | "star";
  alpha: number;
}

const CONFETTI_PALETTE = [
  "#ff5c8a",
  "#ffd93d",
  "#5ce1e6",
  "#70e075",
  "#c084fc",
  "#ff9f43",
  "#ffffff",
];

function createConfettiBurstPieces(w: number, h: number): ConfettiPiece[] {
  const pieces: ConfettiPiece[] = [];
  const total = 110;
  for (let i = 0; i < total; i += 1) {
    const lane = i % 3;
    let x = w * 0.5;
    let y = h * 0.04;
    let speed = rand(h * 0.75, h * 1.45);
    let angle = Math.PI * 0.5;
    if (lane === 0) {
      // 左下礼花炮斜向上喷射
      x = w * rand(0.04, 0.14);
      y = h * rand(0.84, 0.94);
      angle = -rand(0.55, 1.18);
      speed = rand(Math.max(w, h) * 0.85, Math.max(w, h) * 1.55);
    } else if (lane === 1) {
      // 右下礼花炮斜向上喷射
      x = w * rand(0.86, 0.96);
      y = h * rand(0.84, 0.94);
      angle = -Math.PI + rand(0.55, 1.18);
      speed = rand(Math.max(w, h) * 0.85, Math.max(w, h) * 1.55);
    } else {
      // 顶部中央伞状散开
      x = w * rand(0.32, 0.68);
      y = h * rand(0.02, 0.1);
      angle = rand(0.28 * Math.PI, 0.72 * Math.PI);
      speed = rand(h * 0.25, h * 0.65);
    }
    const shapeRoll = i % 7;
    const shape: ConfettiPiece["shape"] =
      shapeRoll === 0 ? "star" : shapeRoll === 1 || shapeRoll === 2 ? "diamond" : "ribbon";
    pieces.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      w: rand(7, 14),
      h: rand(4, 8),
      rot: rand(0, Math.PI * 2),
      vr: rand(-8, 8),
      flip: rand(0, Math.PI * 2),
      vflip: rand(6, 14),
      color: CONFETTI_PALETTE[i % CONFETTI_PALETTE.length],
      shape,
      alpha: rand(0.88, 1),
    });
  }
  return pieces;
}

function startConfettiBurst(
  canvas: HTMLCanvasElement,
  getScale?: () => number,
): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => undefined;
  let pieces: ConfettiPiece[] = [];
  let raf = 0;
  let last = performance.now();
  const tick = (now: number) => {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w > 0 && h > 0) {
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      if (pieces.length === 0) {
        pieces = createConfettiBurstPieces(w, h);
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const scale = getScale ? Math.max(0.4, getScale()) : 1;
      const gravity = Math.max(260, h * 0.72);
      const drag = Math.exp(-1.55 * dt);
      for (const p of pieces) {
        p.vx *= drag;
        p.vy = p.vy * drag + gravity * dt;
        p.x += p.vx * dt + Math.sin(p.flip * 0.6) * 28 * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        p.flip += p.vflip * dt;
        if (p.y > h + 24) continue;
        const flipScale = 0.25 + 0.75 * Math.abs(Math.cos(p.flip));
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.scale(scale, scale * flipScale);
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;
        if (p.shape === "star") {
          const r = p.w * 0.58;
          ctx.beginPath();
          ctx.moveTo(0, -r);
          ctx.lineTo(r * 0.3, -r * 0.3);
          ctx.lineTo(r, 0);
          ctx.lineTo(r * 0.3, r * 0.3);
          ctx.lineTo(0, r);
          ctx.lineTo(-r * 0.3, r * 0.3);
          ctx.lineTo(-r, 0);
          ctx.lineTo(-r * 0.3, -r * 0.3);
          ctx.closePath();
          ctx.fill();
        } else if (p.shape === "diamond") {
          ctx.beginPath();
          ctx.moveTo(0, -p.w * 0.5);
          ctx.lineTo(p.w * 0.45, 0);
          ctx.lineTo(0, p.w * 0.5);
          ctx.lineTo(-p.w * 0.45, 0);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

interface FireworkRocket {
  x: number;
  y: number;
  targetY: number;
  vx: number;
  vy: number;
  color: string;
  secondaryColor: string;
  trail: Array<{ x: number; y: number }>;
}

interface FireworkSpark {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  age: number;
  ttl: number;
  twinklePhase: number;
}

const FIREWORK_PALETTES: Array<[string, string]> = [
  ["#ffe066", "#ff922b"],
  ["#ff6b9d", "#ffd6e8"],
  ["#38bdf8", "#a5f3fc"],
  ["#c084fc", "#fef08a"],
  ["#4ade80", "#fde047"],
];

function startFireworksBurst(
  canvas: HTMLCanvasElement,
  durationMs: number,
  getScale?: () => number,
): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => undefined;

  const rockets: FireworkRocket[] = [];
  const sparks: FireworkSpark[] = [];
  let raf = 0;
  const startedAt = performance.now();
  let last = startedAt;
  let launchedSalvos = 0;

  const spawnRocket = (w: number, h: number, laneIdx: number) => {
    const [primary, secondary] = FIREWORK_PALETTES[(launchedSalvos + laneIdx) % FIREWORK_PALETTES.length];
    const xBase = laneIdx === 0 ? rand(0.18, 0.34) : laneIdx === 1 ? rand(0.42, 0.58) : rand(0.66, 0.84);
    const startX = w * xBase;
    const startY = h * rand(0.82, 0.94);
    const targetY = h * rand(0.16, 0.44);
    const vy = -(startY - targetY) / rand(0.22, 0.3);
    rockets.push({
      x: startX,
      y: startY,
      targetY,
      vx: rand(-35, 35),
      vy,
      color: primary,
      secondaryColor: secondary,
      trail: [],
    });
  };

  const explodeRocket = (r: FireworkRocket, w: number, h: number) => {
    const radiusScale = Math.max(0.75, Math.min(1.6, Math.min(w, h) / 420));
    const count = 42;
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + rand(-0.08, 0.08);
      const isInner = i % 3 === 0;
      const speed = (isInner ? rand(70, 145) : rand(155, 290)) * radiusScale;
      sparks.push({
        x: r.x,
        y: r.y,
        prevX: r.x,
        prevY: r.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: isInner ? rand(2.2, 3.6) : rand(2.6, 4.4),
        color: isInner ? r.secondaryColor : r.color,
        age: 0,
        ttl: rand(0.95, 1.45),
        twinklePhase: rand(0, Math.PI * 2),
      });
    }
  };

  const tick = (now: number) => {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w > 0 && h > 0) {
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const elapsedMs = now - startedAt;
      const remainingMs = durationMs - elapsedMs;
      const targetSalvos = 1 + Math.floor(elapsedMs / 520);
      if (launchedSalvos === 0) {
        spawnRocket(w, h, 0);
        spawnRocket(w, h, 1);
        spawnRocket(w, h, 2);
        launchedSalvos = 1;
      } else if (launchedSalvos < targetSalvos && remainingMs > 650) {
        spawnRocket(w, h, launchedSalvos % 3);
        if (launchedSalvos % 2 === 1) {
          spawnRocket(w, h, (launchedSalvos + 1) % 3);
        }
        launchedSalvos += 1;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const scale = getScale ? Math.max(0.5, getScale()) : 1;

      for (let i = rockets.length - 1; i >= 0; i -= 1) {
        const r = rockets[i];
        r.trail.push({ x: r.x, y: r.y });
        if (r.trail.length > 6) r.trail.shift();
        r.x += r.vx * dt;
        r.y += r.vy * dt;

        // 升空拖尾
        for (let t = 0; t < r.trail.length - 1; t += 1) {
          const frac = (t + 1) / r.trail.length;
          ctx.save();
          ctx.globalAlpha = frac * 0.85;
          ctx.strokeStyle = r.color;
          ctx.lineWidth = Math.max(2, 3.8 * scale * frac);
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(r.trail[t].x, r.trail[t].y);
          ctx.lineTo(r.trail[t + 1].x, r.trail[t + 1].y);
          ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(r.x, r.y, 3.2 * scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        if (r.y <= r.targetY) {
          explodeRocket(r, w, h);
          rockets.splice(i, 1);
        }
      }

      const gravity = Math.max(115, h * 0.28);
      const drag = Math.exp(-2.35 * dt);
      for (let i = sparks.length - 1; i >= 0; i -= 1) {
        const s = sparks[i];
        s.age += dt;
        if (s.age >= s.ttl) {
          sparks.splice(i, 1);
          continue;
        }
        s.prevX = s.x;
        s.prevY = s.y;
        s.vx *= drag;
        s.vy = s.vy * drag + gravity * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;

        const lifeFrac = s.age / s.ttl;
        const fade = lifeFrac > 0.55 ? 1 - (lifeFrac - 0.55) / 0.45 : 1;
        const twinkle = lifeFrac > 0.45 ? 0.55 + 0.45 * Math.sin(s.age * 24 + s.twinklePhase) : 1;
        const alpha = Math.max(0, fade * twinkle);

        ctx.save();
        ctx.globalAlpha = alpha * 0.85;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = Math.max(1.5, s.size * 0.72 * scale);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(s.prevX, s.prevY);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();

        ctx.globalAlpha = alpha;
        ctx.fillStyle = lifeFrac < 0.25 ? "#ffffff" : s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * scale * 0.68, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

/**
 * 一次性粒子爆发：行为插件的 burst 步骤使用。
 * - fireworks 使用多轮升空+散花焰火；
 * - confetti 使用双侧礼花炮+伞状喷射粒子，点击瞬间满屏绽放；
 * - 其余特效复用常规粒子并在可见区内直接生成，持续 durationMs 后淡出清空。
 */
export function startAvatarBurst(
  canvas: HTMLCanvasElement,
  effectId: string,
  durationMs: number,
  getScale?: () => number,
): () => void {
  const stop =
    effectId === "fireworks"
      ? startFireworksBurst(canvas, durationMs, getScale)
      : effectId === "confetti"
        ? startConfettiBurst(canvas, getScale)
        : startAvatarEffect(canvas, effectId, getScale, { spawnInView: true });
  canvas.style.transition = "";
  canvas.style.opacity = "1";
  let finished = false;
  let fadeTimer = 0;
  const cleanup = (): void => {
    window.clearTimeout(fadeTimer);
    stop();
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.style.opacity = "";
    canvas.style.transition = "";
  };
  const fade = (): void => {
    if (finished) return;
    finished = true;
    canvas.style.transition = "opacity 320ms ease";
    canvas.style.opacity = "0";
    fadeTimer = window.setTimeout(cleanup, 340);
  };
  const holdTimer = window.setTimeout(fade, Math.max(400, durationMs));
  return () => {
    finished = true;
    window.clearTimeout(holdTimer);
    cleanup();
  };
}
