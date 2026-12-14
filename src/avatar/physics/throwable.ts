import type { ActingImpulseInput } from "../acting/types";
import type { DanceAnchorBox } from "../dance/types";
import {
  drawAnimeHeart,
  drawAnimeImpactBurst,
  drawAnimeSparkle,
  drawAnimeThrowable,
} from "./animeArt";

/**
 * 2D 物理投掷物砸脸 / 投喂引擎：
 * - 基于舞台人物脚底包围盒衍生头部碰撞圆与嘴部接收点；
 * - 独立请求动画帧仅在存在活跃刚体/粒子时运行，空闲 0 GPU/CPU 消耗；
 * - 砸脸（hit）产生真实碰撞反弹 + 漫画星芒撞击贴纸 + 方向性受击后仰冲击；
 * - 投喂（feed）精准吸入嘴部 + 飘爱心粒子 + 触发短暂咀嚼微动画；
 * - 飞吻（kiss）柔和飘入脸颊/心口并融入身体 + 满屏桃心星光绽放。
 */

export type ThrowableAssetId =
  | "rose"
  | "cake"
  | "tomato"
  | "pillow"
  | "duck"
  | "heart"
  | "star"
  | "boba"
  | "lollipop"
  | "riceball"
  | "water"
  | "confetti_bomb";

export type ThrowableMode = "hit" | "feed" | "kiss";

export interface ThrowableAssetDef {
  id: ThrowableAssetId;
  label: string;
  emoji: string;
  defaultMode: ThrowableMode;
}

export const THROWABLE_ASSETS: ThrowableAssetDef[] = [
  { id: "tomato", label: "番茄砸脸", emoji: "🍅", defaultMode: "hit" },
  { id: "pillow", label: "抱枕暴击", emoji: "🛋️", defaultMode: "hit" },
  { id: "duck", label: "尖叫小黄鸭", emoji: "🐤", defaultMode: "hit" },
  { id: "rose", label: "甜蜜飞吻", emoji: "💋", defaultMode: "kiss" },
  { id: "water", label: "水花泼脸", emoji: "💦", defaultMode: "hit" },
  { id: "cake", label: "投喂蛋糕", emoji: "🍰", defaultMode: "feed" },
  { id: "boba", label: "投喂奶茶", emoji: "🧋", defaultMode: "feed" },
  { id: "lollipop", label: "投喂棒棒糖", emoji: "🍭", defaultMode: "feed" },
  { id: "riceball", label: "投喂饭团", emoji: "🍙", defaultMode: "feed" },
  { id: "heart", label: "投喂爱心", emoji: "💖", defaultMode: "feed" },
  { id: "star", label: "星光砸头", emoji: "⭐", defaultMode: "hit" },
];

export const THROWABLE_ASSET_IDS: ReadonlySet<string> = new Set(THROWABLE_ASSETS.map((a) => a.id));

export interface ThrowableSpawnPayload {
  assetId: ThrowableAssetId;
  mode?: ThrowableMode;
  count?: number;
}

export interface StageHeadAnchor {
  headX: number;
  headY: number;
  headRadius: number;
  mouthX: number;
  mouthY: number;
  crownY: number;
}

export interface ThrowableImpactEvent {
  mode: ThrowableMode;
  assetId: ThrowableAssetId;
  impulse: ActingImpulseInput;
  hitX: number;
  hitY: number;
}

interface PendingSpawn {
  at: number;
  side: -1 | 1;
  assetId: ThrowableAssetId;
  mode: ThrowableMode;
  emoji: string;
}

interface ProjectileBody {
  assetId: ThrowableAssetId;
  mode: ThrowableMode;
  side: -1 | 1;
  emoji: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  radius: number;
  scale: number;
  alpha: number;
  hitDone: boolean;
  swallowProgress: number;
  ageSec: number;
  trail: Array<{ x: number; y: number }>;
}

interface ImpactBurst {
  kind: "starburst" | "hearts";
  assetId: ThrowableAssetId;
  x: number;
  y: number;
  label: string;
  ageSec: number;
  durationSec: number;
  particles: Array<{ dx: number; dy: number; vx: number; vy: number; scale: number }>;
}

const GRAVITY_PX_S2 = 1180;

export function normalizeThrowableAssetId(raw: unknown): ThrowableAssetId {
  if (raw === "confetti_bomb") return "star";
  return typeof raw === "string" && THROWABLE_ASSET_IDS.has(raw) ? (raw as ThrowableAssetId) : "tomato";
}

export function resolveThrowableAsset(id: ThrowableAssetId): ThrowableAssetDef {
  return THROWABLE_ASSETS.find((item) => item.id === id) ?? THROWABLE_ASSETS[0];
}

/** 从角色脚底锚点推算头部碰撞圆、嘴部吃食目标点与头顶贴纸基准坐标（按标准二次元全身比例标定） */
export function deriveHeadAndMouthAnchor(anchor: DanceAnchorBox): StageHeadAnchor {
  const safeHeight = Math.max(80, anchor.height);
  const topY = anchor.footY - safeHeight;
  const headY = topY + safeHeight * 0.118;
  const headRadius = Math.max(18, Math.min(82, safeHeight * 0.094));
  return {
    headX: anchor.centerX,
    headY,
    headRadius,
    mouthX: anchor.centerX,
    mouthY: topY + safeHeight * 0.155,
    crownY: topY + safeHeight * 0.028,
  };
}

export class ThrowablePhysicsEngine {
  private readonly pending: PendingSpawn[] = [];
  private readonly bodies: ProjectileBody[] = [];
  private readonly bursts: ImpactBurst[] = [];
  private sideToggle: -1 | 1 = -1;

  spawn(
    payload: ThrowableSpawnPayload,
    stageW: number,
    stageH: number,
    anchor: DanceAnchorBox,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): void {
    const asset = resolveThrowableAsset(normalizeThrowableAssetId(payload.assetId));
    const mode: ThrowableMode =
      payload.mode === "hit" || payload.mode === "feed" || payload.mode === "kiss"
        ? payload.mode
        : asset.defaultMode;
    const count = Math.min(12, Math.max(1, Math.round(Number(payload.count ?? 1) || 1)));

    for (let i = 0; i < count; i += 1) {
      this.sideToggle = this.sideToggle === -1 ? 1 : -1;
      if (i === 0) {
        this.launchOne(asset.id, mode, asset.emoji, this.sideToggle, stageW, stageH, anchor);
      } else {
        this.pending.push({
          at: now + i * 85,
          side: this.sideToggle,
          assetId: asset.id,
          mode,
          emoji: asset.emoji,
        });
      }
    }
  }

  private launchOne(
    assetId: ThrowableAssetId,
    mode: ThrowableMode,
    emoji: string,
    side: -1 | 1,
    stageW: number,
    stageH: number,
    anchor: DanceAnchorBox,
  ): void {
    const safeW = Math.max(240, stageW);
    const safeH = Math.max(240, stageH);
    const head = deriveHeadAndMouthAnchor(anchor);
    const isKiss = mode === "kiss";
    const targetX = mode === "feed" ? head.mouthX : head.headX;
    const targetY =
      mode === "feed"
        ? head.mouthY
        : isKiss
          ? head.mouthY + head.headRadius * 0.45
          : head.headY;

    const jitter = ((this.bodies.length % 5) - 2) * 0.04;
    const startX = side < 0 ? -24 : safeW + 24;
    const startY = Math.max(20, Math.min(safeH * 0.65, head.headY * (0.72 + jitter)));
    const flightSec = isKiss ? 0.52 : 0.36;
    const gravity = isKiss ? GRAVITY_PX_S2 * 0.22 : GRAVITY_PX_S2;
    const vx = (targetX - startX) / flightSec;
    const vy = (targetY - startY - 0.5 * gravity * flightSec * flightSec) / flightSec;
    const radius = Math.max(14, Math.min(30, head.headRadius * 0.48));

    this.bodies.push({
      assetId,
      mode,
      side,
      emoji,
      x: startX,
      y: startY,
      vx,
      vy,
      rot: 0,
      vr: isKiss ? side * -1.4 : side * -9.5,
      radius,
      scale: 1,
      alpha: 1,
      hitDone: false,
      swallowProgress: 0,
      ageSec: 0,
      trail: [],
    });
  }

  step(
    dtSec: number,
    stageW: number,
    stageH: number,
    anchor: DanceAnchorBox,
    now = typeof performance !== "undefined" ? performance.now() : Date.now(),
  ): ThrowableImpactEvent[] {
    const dt = Math.min(0.05, Math.max(0.001, dtSec));
    for (let i = this.pending.length - 1; i >= 0; i -= 1) {
      if (now >= this.pending[i].at) {
        const item = this.pending.splice(i, 1)[0];
        this.launchOne(item.assetId, item.mode, item.emoji, item.side, stageW, stageH, anchor);
      }
    }

    const head = deriveHeadAndMouthAnchor(anchor);
    const impacts: ThrowableImpactEvent[] = [];

    for (let i = this.bodies.length - 1; i >= 0; i -= 1) {
      const b = this.bodies[i];
      b.ageSec += dt;

      if (b.mode === "feed" && b.hitDone) {
        b.swallowProgress += dt / 0.16;
        b.x += (head.mouthX - b.x) * 0.35;
        b.y += (head.mouthY - b.y) * 0.35;
        b.scale = Math.max(0.1, 1 - b.swallowProgress * 0.9);
        b.alpha = Math.max(0, 1 - b.swallowProgress);
        if (b.swallowProgress >= 1) {
          this.bodies.splice(i, 1);
        }
        continue;
      }

      if (b.mode === "kiss" && b.hitDone) {
        b.swallowProgress += dt / 0.3;
        const kissTargetY = head.mouthY + head.headRadius * 0.45;
        b.x += (head.headX - b.x) * 0.25;
        b.y += (kissTargetY - b.y) * 0.25;
        b.scale =
          b.swallowProgress < 0.35
            ? 1 + (b.swallowProgress / 0.35) * 0.28
            : Math.max(0.15, 1.28 * (1 - (b.swallowProgress - 0.35) / 0.65));
        b.alpha = Math.max(0, 1 - Math.max(0, (b.swallowProgress - 0.15) / 0.85));
        if (b.swallowProgress >= 1) {
          this.bodies.splice(i, 1);
        }
        continue;
      }

      b.trail.push({ x: b.x, y: b.y });
      if (b.trail.length > 6) b.trail.shift();

      const bodyGravity = b.mode === "kiss" ? GRAVITY_PX_S2 * 0.22 : GRAVITY_PX_S2;
      b.vy += bodyGravity * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt + (b.mode === "kiss" ? Math.sin(b.ageSec * 9) * 18 * dt : 0);
      b.rot += b.vr * dt;

      if (!b.hitDone) {
        if (b.mode === "hit") {
          const dx = b.x - head.headX;
          const dy = b.y - head.headY;
          const dist = Math.hypot(dx, dy);
          if (dist <= head.headRadius + b.radius) {
            b.hitDone = true;
            const nx = dist > 0.001 ? dx / dist : b.vx >= 0 ? -1 : 1;
            const ny = dist > 0.001 ? dy / dist : -0.4;
            const dot = b.vx * nx + b.vy * ny;
            b.vx = (b.vx - 2 * dot * nx) * 0.55;
            b.vy = Math.min(-110, (b.vy - 2 * dot * ny) * 0.55 - 80);
            b.vr = -b.vr * 1.15;

            const impactX = head.headX + nx * head.headRadius * 0.85;
            const impactY = head.headY + ny * head.headRadius * 0.85;
            const flinchSide = dx < 0 ? 0.85 : -0.85;
            impacts.push({
              mode: "hit",
              assetId: b.assetId,
              hitX: impactX,
              hitY: impactY,
              impulse: {
                angleX: flinchSide,
                angleY: 0.48,
                bodyX: flinchSide * 0.42,
                eyeCloseMs: 220,
                durationMs: 580,
              },
            });
            this.bursts.push({
              kind: "starburst",
              assetId: b.assetId,
              x: impactX,
              y: impactY,
              label:
                b.assetId === "pillow"
                  ? "POOF!"
                  : b.assetId === "rose"
                    ? "SMOOCH!"
                    : b.assetId === "water"
                      ? "SPLASH!"
                      : b.assetId === "confetti_bomb"
                        ? "BANG!"
                        : b.assetId === "cake" || b.assetId === "tomato"
                          ? "SPLAT!"
                          : "BONK!",
              ageSec: 0,
              durationSec: 0.42,
              particles: [],
            });
          }
        } else if (b.mode === "kiss") {
          const kissTargetY = head.mouthY + head.headRadius * 0.45;
          const dx = b.x - head.headX;
          const dy = b.y - kissTargetY;
          if (Math.hypot(dx, dy) <= Math.max(26, head.headRadius * 0.65)) {
            b.hitDone = true;
            b.vx = 0;
            b.vy = 0;
            b.vr = 0;
            impacts.push({
              mode: "kiss",
              assetId: b.assetId,
              hitX: head.headX,
              hitY: kissTargetY,
              impulse: {
                angleX: b.side * 0.24,
                angleY: -0.18,
                bodyX: b.side * 0.1,
                durationMs: 650,
              },
            });
            this.bursts.push({
              kind: "hearts",
              assetId: b.assetId,
              x: head.headX,
              y: kissTargetY - 6,
              label: "💋",
              ageSec: 0,
              durationSec: 1.05,
              particles: [
                { dx: -18, dy: -4, vx: -34, vy: -86, scale: 1.1 },
                { dx: 16, dy: -6, vx: 32, vy: -94, scale: 1.2 },
                { dx: 0, dy: -12, vx: 4, vy: -108, scale: 1.0 },
                { dx: -8, dy: 4, vx: -18, vy: -70, scale: 0.85 },
                { dx: 10, dy: 2, vx: 20, vy: -76, scale: 0.9 },
                { dx: -2, dy: -18, vx: -6, vy: -118, scale: 0.95 },
              ],
            });
          }
        } else {
          const dx = b.x - head.mouthX;
          const dy = b.y - head.mouthY;
          if (Math.hypot(dx, dy) <= Math.max(20, head.headRadius * 0.45)) {
            b.hitDone = true;
            b.vx = 0;
            b.vy = 0;
            impacts.push({
              mode: "feed",
              assetId: b.assetId,
              hitX: head.mouthX,
              hitY: head.mouthY,
              impulse: {
                angleY: 0.16,
                chewMs: 920,
                durationMs: 420,
              },
            });
            this.bursts.push({
              kind: "hearts",
              assetId: b.assetId,
              x: head.mouthX,
              y: head.mouthY - 10,
              label: "💗",
              ageSec: 0,
              durationSec: 0.85,
              particles: [
                { dx: -14, dy: -4, vx: -26, vy: -72, scale: 0.9 },
                { dx: 12, dy: -6, vx: 28, vy: -84, scale: 1.05 },
                { dx: 0, dy: -12, vx: 6, vy: -96, scale: 0.85 },
                { dx: -6, dy: 2, vx: -14, vy: -64, scale: 0.75 },
              ],
            });
          }
        }
      }

      if (b.ageSec > 3.2 || b.y > stageH + 90 || b.x < -120 || b.x > stageW + 120) {
        this.bodies.splice(i, 1);
      }
    }

    for (let i = this.bursts.length - 1; i >= 0; i -= 1) {
      const burst = this.bursts[i];
      burst.ageSec += dt;
      for (const p of burst.particles) {
        p.dx += p.vx * dt;
        p.dy += p.vy * dt;
      }
      if (burst.ageSec >= burst.durationSec) {
        this.bursts.splice(i, 1);
      }
    }

    return impacts;
  }

  isActive(): boolean {
    return this.pending.length > 0 || this.bodies.length > 0 || this.bursts.length > 0;
  }

  draw(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    ctx.clearRect(0, 0, width, height);

    for (const b of this.bodies) {
      if (b.trail.length >= 2) {
        for (let t = 0; t < b.trail.length - 1; t += 1) {
          const p0 = b.trail[t];
          const p1 = b.trail[t + 1];
          const frac = (t + 1) / b.trail.length;
          ctx.save();
          ctx.globalAlpha = frac * 0.42 * b.alpha;
          ctx.strokeStyle =
            b.mode === "kiss" ? "#ff7eb9" : b.mode === "feed" ? "#ff9ed0" : "#ffd875";
          ctx.lineWidth = Math.max(3, b.radius * 0.58 * frac);
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
          ctx.restore();
        }
        if (b.trail.length >= 2) {
          const tailPt = b.trail[Math.floor(b.trail.length / 2)];
          ctx.save();
          ctx.globalAlpha = 0.75 * b.alpha;
          if (b.mode === "kiss") {
            drawAnimeHeart(ctx, tailPt.x, tailPt.y, Math.max(8, b.radius * 0.52), "#ff7eb9");
          } else {
            drawAnimeSparkle(
              ctx,
              tailPt.x,
              tailPt.y,
              Math.max(4, b.radius * 0.28),
              b.mode === "feed" ? "#ffe3f3" : "#fff7b8",
              "#ffffff",
            );
          }
          ctx.restore();
        }
      }

      ctx.save();
      ctx.globalAlpha = b.alpha;
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      ctx.scale(b.scale, b.scale);
      drawAnimeThrowable(ctx, b.assetId, b.radius * 2.45);
      ctx.restore();
    }

    for (const burst of this.bursts) {
      const u = Math.min(1, burst.ageSec / burst.durationSec);
      const alpha = u < 0.15 ? u / 0.15 : 1 - (u - 0.15) / 0.85;
      if (burst.kind === "starburst") {
        drawAnimeImpactBurst(ctx, burst.x, burst.y, burst.label, u, burst.assetId);
      } else {
        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha);
        burst.particles.forEach((p, idx) => {
          const sway = Math.sin(u * Math.PI * 3 + idx * 1.4) * 5;
          const pop = 0.75 + Math.sin(Math.min(1, u * 1.8) * Math.PI * 0.5) * 0.35;
          const px = burst.x + p.dx + sway;
          const py = burst.y + p.dy;
          if (idx % 2 === 0) {
            drawAnimeHeart(ctx, px, py, 20 * p.scale * pop);
          } else {
            drawAnimeSparkle(ctx, px, py, 9 * p.scale * pop, "#ffe57f", "#ffffff");
          }
        });
        ctx.restore();
      }
    }
  }

  reset(): void {
    this.pending.length = 0;
    this.bodies.length = 0;
    this.bursts.length = 0;
  }
}
