import type { ThrowableAssetId } from "./throwable";

/**
 * 2D 二次元贴纸插画绘制器（用于投掷物、撞击漫画星芒与爱心飘落特效）：
 * - 统一采用日系赛璐珞风格：白色贴纸外环 + 柔和彩色轮廓线 + 多段渐变与高光点；
 * - 投掷物图样按 assetId 懒生成并缓存在 128x128 离屏画布，零逐帧矢量重建开销；
 * - 无 DOM 环境（如 Node 单测）自动安全跳过离屏缓存，确保纯逻辑测试无依赖通过。
 */

const SPRITE_SIZE = 128;
const spriteCache = new Map<ThrowableAssetId, HTMLCanvasElement>();

function createOffscreenCanvas(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_SIZE;
  canvas.height = SPRITE_SIZE;
  return canvas;
}

/** 绘制四芒闪耀星星（kirakira） */
export function drawAnimeSparkle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  fill: string,
  stroke?: string,
): void {
  const inner = radius * 0.28;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.quadraticCurveTo(inner * 0.65, -inner * 0.65, radius, 0);
  ctx.quadraticCurveTo(inner * 0.65, inner * 0.65, 0, radius);
  ctx.quadraticCurveTo(-inner * 0.65, inner * 0.65, -radius, 0);
  ctx.quadraticCurveTo(-inner * 0.65, -inner * 0.65, 0, -radius);
  ctx.closePath();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1.5, radius * 0.24);
    ctx.lineJoin = "round";
    ctx.stroke();
  }
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

/** 绘制二次元高光爱心 */
export function drawAnimeHeart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  fill = "#ff6ca8",
): void {
  const s = size * 0.5;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, s * 0.85);
  ctx.bezierCurveTo(-s * 1.15, s * 0.15, -s * 1.18, -s * 0.72, -s * 0.52, -s * 0.86);
  ctx.bezierCurveTo(-s * 0.14, -s * 0.94, 0, -s * 0.58, 0, -s * 0.42);
  ctx.bezierCurveTo(0, -s * 0.58, s * 0.14, -s * 0.94, s * 0.52, -s * 0.86);
  ctx.bezierCurveTo(s * 1.18, -s * 0.72, s * 1.15, s * 0.15, 0, s * 0.85);
  ctx.closePath();

  // 白色贴纸外环 + 紫红描边
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(2.5, size * 0.24);
  ctx.stroke();
  ctx.strokeStyle = "#872551";
  ctx.lineWidth = Math.max(1.2, size * 0.1);
  ctx.stroke();

  const grad = ctx.createLinearGradient(0, -s, 0, s);
  grad.addColorStop(0, "#ffc2df");
  grad.addColorStop(0.55, fill);
  grad.addColorStop(1, "#e53b7f");
  ctx.fillStyle = grad;
  ctx.fill();

  // 左上弧形高光
  ctx.beginPath();
  ctx.arc(-s * 0.46, -s * 0.42, s * 0.18, Math.PI * 0.95, Math.PI * 1.65);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(1.2, size * 0.1);
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();
}

function drawBobaSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 68);

  // 粉色斜条纹吸管
  ctx.save();
  ctx.translate(10, -34);
  ctx.rotate(0.16);
  ctx.fillStyle = "#ff8bc0";
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 7;
  ctx.lineJoin = "round";
  ctx.strokeRect(-5, -24, 10, 32);
  ctx.strokeStyle = "#7a2c54";
  ctx.lineWidth = 3;
  ctx.strokeRect(-5, -24, 10, 32);
  ctx.fillRect(-5, -24, 10, 32);
  ctx.fillStyle = "#fff2f8";
  ctx.fillRect(-5, -18, 10, 5);
  ctx.fillRect(-5, -7, 10, 5);
  ctx.restore();

  // 杯身路径
  const cupPath = () => {
    ctx.beginPath();
    ctx.moveTo(-26, -24);
    ctx.lineTo(26, -24);
    ctx.lineTo(20, 34);
    ctx.quadraticCurveTo(0, 42, -20, 34);
    ctx.closePath();
  };

  // 白色贴纸描边
  cupPath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.lineJoin = "round";
  ctx.stroke();

  // 奶茶渐变填充
  cupPath();
  const teaGrad = ctx.createLinearGradient(0, -24, 0, 38);
  teaGrad.addColorStop(0, "#fff5e4");
  teaGrad.addColorStop(0.28, "#f7d4a6");
  teaGrad.addColorStop(1, "#d99d66");
  ctx.fillStyle = teaGrad;
  ctx.fill();

  // 顶部奶盖波浪
  ctx.save();
  cupPath();
  ctx.clip();
  ctx.beginPath();
  ctx.moveTo(-28, -26);
  ctx.lineTo(28, -26);
  ctx.lineTo(28, -8);
  ctx.quadraticCurveTo(18, -2, 10, -8);
  ctx.quadraticCurveTo(0, -14, -10, -8);
  ctx.quadraticCurveTo(-18, -2, -28, -8);
  ctx.closePath();
  ctx.fillStyle = "#fffdf9";
  ctx.fill();

  // 珍珠颗粒与高光
  const pearls = [
    [-12, 27],
    [-4, 30],
    [5, 29],
    [13, 26],
    [-7, 21],
    [2, 22],
    [10, 19],
  ];
  for (const [px, py] of pearls) {
    ctx.beginPath();
    ctx.arc(px, py, 4.6, 0, Math.PI * 2);
    ctx.fillStyle = "#482a23";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(px - 1.5, py - 1.5, 1.3, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.fill();
  }
  ctx.restore();

  // 杯身外描边
  cupPath();
  ctx.strokeStyle = "#6b432c";
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // 透明半球杯盖
  ctx.beginPath();
  ctx.arc(0, -24, 26, Math.PI, 0);
  ctx.closePath();
  ctx.fillStyle = "rgba(232, 245, 255, 0.75)";
  ctx.fill();
  ctx.strokeStyle = "#6b432c";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 杯盖弧形高光
  ctx.beginPath();
  ctx.arc(0, -24, 19, Math.PI * 1.15, Math.PI * 1.55);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3.2;
  ctx.lineCap = "round";
  ctx.stroke();

  // 萌系小表情 • ᴗ • + 腮红
  ctx.fillStyle = "#ff8cb7";
  ctx.beginPath();
  ctx.ellipse(-11, 8, 4.2, 2.5, 0, 0, Math.PI * 2);
  ctx.ellipse(11, 8, 4.2, 2.5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#4d2f24";
  ctx.beginPath();
  ctx.arc(-8, 3, 2.4, 0, Math.PI * 2);
  ctx.arc(8, 3, 2.4, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(-2, 4.5, 2.4, 0, Math.PI);
  ctx.arc(2, 4.5, 2.4, 0, Math.PI);
  ctx.strokeStyle = "#4d2f24";
  ctx.lineWidth = 1.8;
  ctx.stroke();

  ctx.restore();
}

function drawCakeSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 68);

  const slicePath = () => {
    ctx.beginPath();
    ctx.moveTo(-34, 4);
    ctx.lineTo(30, -14);
    ctx.lineTo(32, 24);
    ctx.lineTo(-32, 34);
    ctx.closePath();
  };

  // 贴纸白边（包含顶层奶油与草莓）
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 10;
  ctx.lineJoin = "round";
  slicePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-34, 4);
  ctx.quadraticCurveTo(-4, -26, 30, -14);
  ctx.lineTo(-34, 4);
  ctx.stroke();

  // 海绵蛋糕体
  slicePath();
  const spongeGrad = ctx.createLinearGradient(0, -14, 0, 34);
  spongeGrad.addColorStop(0, "#ffe4a1");
  spongeGrad.addColorStop(1, "#f4b968");
  ctx.fillStyle = spongeGrad;
  ctx.fill();

  // 中间草莓夹心层
  ctx.save();
  slicePath();
  ctx.clip();
  ctx.beginPath();
  ctx.moveTo(-36, 15);
  ctx.lineTo(34, 2);
  ctx.lineTo(34, 12);
  ctx.lineTo(-36, 25);
  ctx.closePath();
  ctx.fillStyle = "#ff99bf";
  ctx.fill();
  ctx.restore();

  slicePath();
  ctx.strokeStyle = "#7a4424";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 顶部奶油霜波浪
  ctx.beginPath();
  ctx.moveTo(-35, 5);
  ctx.quadraticCurveTo(-5, -24, 31, -14);
  ctx.lineTo(32, -2);
  ctx.quadraticCurveTo(18, 4, 10, -2);
  ctx.quadraticCurveTo(0, 6, -11, 0);
  ctx.quadraticCurveTo(-24, 10, -35, 5);
  ctx.closePath();
  ctx.fillStyle = "#fffdf8";
  ctx.fill();
  ctx.strokeStyle = "#7a4424";
  ctx.lineWidth = 2.8;
  ctx.lineJoin = "round";
  ctx.stroke();

  // 顶上整颗釉面草莓
  ctx.save();
  ctx.translate(-2, -20);
  ctx.beginPath();
  ctx.moveTo(0, -15);
  ctx.bezierCurveTo(15, -14, 16, 4, 0, 12);
  ctx.bezierCurveTo(-16, 4, -15, -14, 0, -15);
  ctx.closePath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 6;
  ctx.stroke();
  const berryGrad = ctx.createLinearGradient(-8, -14, 8, 12);
  berryGrad.addColorStop(0, "#ff7b9b");
  berryGrad.addColorStop(0.55, "#ff3b6b");
  berryGrad.addColorStop(1, "#c91c4b");
  ctx.fillStyle = berryGrad;
  ctx.fill();
  ctx.strokeStyle = "#781733";
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // 草莓叶子与高光点
  ctx.beginPath();
  ctx.moveTo(-9, -13);
  ctx.quadraticCurveTo(0, -19, 9, -13);
  ctx.quadraticCurveTo(3, -10, 0, -8);
  ctx.quadraticCurveTo(-3, -10, -9, -13);
  ctx.fillStyle = "#6ed66e";
  ctx.fill();
  ctx.strokeStyle = "#2b6b33";
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.beginPath();
  ctx.ellipse(-5, -4, 2.5, 4.5, -0.3, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.8)";
  ctx.fill();
  ctx.restore();

  // 彩色糖针点缀
  ctx.fillStyle = "#ff78b4";
  ctx.fillRect(-18, -7, 5, 2.4);
  ctx.fillStyle = "#72d6ff";
  ctx.fillRect(14, -11, 5, 2.4);

  ctx.restore();
}

function drawTomatoSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 68);

  const bodyPath = () => {
    ctx.beginPath();
    ctx.ellipse(0, 2, 34, 30, 0, 0, Math.PI * 2);
  };
  bodyPath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.stroke();

  bodyPath();
  const grad = ctx.createRadialGradient(-10, -10, 6, 0, 2, 36);
  grad.addColorStop(0, "#ff9b85");
  grad.addColorStop(0.45, "#ff4d4d");
  grad.addColorStop(1, "#c71f37");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = "#7a1929";
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // 翠绿星形蒂
  ctx.beginPath();
  ctx.moveTo(0, -34);
  ctx.lineTo(5, -24);
  ctx.lineTo(18, -26);
  ctx.lineTo(7, -18);
  ctx.lineTo(13, -10);
  ctx.lineTo(0, -15);
  ctx.lineTo(-13, -10);
  ctx.lineTo(-7, -18);
  ctx.lineTo(-18, -26);
  ctx.lineTo(-5, -24);
  ctx.closePath();
  ctx.fillStyle = "#6ae072";
  ctx.fill();
  ctx.strokeStyle = "#266833";
  ctx.lineWidth = 2.4;
  ctx.lineJoin = "round";
  ctx.stroke();

  // 漫画高光
  ctx.beginPath();
  ctx.ellipse(-14, -7, 6.5, 4, -0.5, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.fill();
  ctx.restore();
}

function drawPillowSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 64);

  const pillowPath = () => {
    ctx.beginPath();
    ctx.moveTo(-34, -26);
    ctx.quadraticCurveTo(0, -21, 34, -26);
    ctx.quadraticCurveTo(28, 0, 34, 26);
    ctx.quadraticCurveTo(0, 21, -34, 26);
    ctx.quadraticCurveTo(-28, 0, -34, -26);
    ctx.closePath();
  };

  pillowPath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.lineJoin = "round";
  ctx.stroke();

  pillowPath();
  const grad = ctx.createLinearGradient(-25, -25, 25, 25);
  grad.addColorStop(0, "#fdf6ff");
  grad.addColorStop(0.5, "#dfc8ff");
  grad.addColorStop(1, "#b89bff");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = "#5b4299";
  ctx.lineWidth = 3.2;
  ctx.stroke();

  drawAnimeSparkle(ctx, 0, 0, 13, "#fff4a3", "#8d63b8");
  ctx.restore();
}

function drawDuckSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 66);

  // 头部 + 身体轮廓
  const duckPath = () => {
    ctx.beginPath();
    ctx.arc(-4, -14, 21, Math.PI * 0.65, Math.PI * 2.22);
    ctx.quadraticCurveTo(32, -2, 34, 16);
    ctx.quadraticCurveTo(32, 33, -4, 33);
    ctx.quadraticCurveTo(-30, 33, -28, 12);
    ctx.quadraticCurveTo(-26, 2, -16, -2);
    ctx.closePath();
  };
  duckPath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.lineJoin = "round";
  ctx.stroke();

  duckPath();
  const grad = ctx.createRadialGradient(-8, -18, 5, 0, 6, 40);
  grad.addColorStop(0, "#fff8a6");
  grad.addColorStop(0.6, "#ffd84d");
  grad.addColorStop(1, "#f5a524");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = "#7a4912";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 小翅膀
  ctx.beginPath();
  ctx.ellipse(8, 15, 13, 8, -0.2, 0, Math.PI * 2);
  ctx.fillStyle = "#ffe875";
  ctx.fill();
  ctx.strokeStyle = "#7a4912";
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // 橙色鸭嘴
  ctx.beginPath();
  ctx.ellipse(-26, -12, 11, 6.5, 0.1, 0, Math.PI * 2);
  ctx.fillStyle = "#ff823a";
  ctx.fill();
  ctx.strokeStyle = "#7a3212";
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // 萌眼高光 + 腮红
  ctx.beginPath();
  ctx.arc(-11, -17, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#2b2233";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-12.2, -18.3, 1.4, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(-4, -10, 4.5, 2.6, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 118, 154, 0.68)";
  ctx.fill();
  ctx.restore();
}

function drawRoseSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(58, 70);
  ctx.rotate(-0.16);

  // 甜蜜飞吻唇印路径
  const lipsPath = () => {
    ctx.beginPath();
    ctx.moveTo(-30, 0);
    ctx.bezierCurveTo(-18, -16, -6, -16, 0, -9);
    ctx.bezierCurveTo(6, -16, 18, -16, 30, 0);
    ctx.bezierCurveTo(18, 17, 6, 18, 0, 16);
    ctx.bezierCurveTo(-6, 18, -18, 17, -30, 0);
    ctx.closePath();
  };

  // 白色贴纸外环 + 深红轮廓
  lipsPath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 10;
  ctx.lineJoin = "round";
  ctx.stroke();

  const lipGrad = ctx.createLinearGradient(0, -16, 0, 18);
  lipGrad.addColorStop(0, "#ff7eb6");
  lipGrad.addColorStop(0.5, "#ff3c82");
  lipGrad.addColorStop(1, "#d81b60");
  ctx.fillStyle = lipGrad;
  ctx.fill();

  lipsPath();
  ctx.strokeStyle = "#801540";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 中缝弧线
  ctx.beginPath();
  ctx.moveTo(-22, 0);
  ctx.quadraticCurveTo(-9, 3.5, 0, 1);
  ctx.quadraticCurveTo(9, 3.5, 22, 0);
  ctx.strokeStyle = "#8a113f";
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.stroke();

  // 上下唇水润高光
  ctx.beginPath();
  ctx.ellipse(-10, -7.5, 6, 2.2, -0.2, 0, Math.PI * 2);
  ctx.ellipse(9, 8.5, 7, 2.5, -0.15, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 240, 248, 0.85)";
  ctx.fill();
  ctx.restore();

  // 右上方依偎的粉红小桃心与闪耀星芒
  drawAnimeHeart(ctx, 92, 36, 32, "#ff6fa8");
  drawAnimeSparkle(ctx, 30, 34, 9, "#ffe985", "#9a5d1c");
  drawAnimeSparkle(ctx, 102, 76, 8, "#ffd4f0", "#8e2d5a");
}

function drawHeartSprite(ctx: CanvasRenderingContext2D): void {
  drawAnimeHeart(ctx, 64, 66, 76, "#ff63a5");
  drawAnimeSparkle(ctx, 94, 34, 11, "#fff59e", "#99612a");
}

function drawStarSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 64);

  const starPath = () => {
    ctx.beginPath();
    const spikes = 5;
    for (let i = 0; i < spikes * 2; i += 1) {
      const r = i % 2 === 0 ? 36 : 18;
      const a = (i * Math.PI) / spikes - Math.PI / 2;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  starPath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 10;
  ctx.lineJoin = "round";
  ctx.stroke();

  starPath();
  const grad = ctx.createLinearGradient(0, -34, 0, 34);
  grad.addColorStop(0, "#fff8b8");
  grad.addColorStop(0.55, "#ffd24c");
  grad.addColorStop(1, "#f29624");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = "#8c5115";
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // 小星星高光
  ctx.beginPath();
  ctx.arc(-8, -10, 4.2, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.fill();
  ctx.restore();
}

function drawLollipopSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 60);

  // 糖棒
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#8a94ad";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(-4, 14, 8, 38, 4);
  ctx.fill();
  ctx.stroke();

  // 白色贴纸描边 + 粉蓝螺旋糖盘
  ctx.beginPath();
  ctx.arc(0, -8, 30, 0, Math.PI * 2);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.stroke();

  const candyGrad = ctx.createRadialGradient(-8, -16, 4, 0, -8, 30);
  candyGrad.addColorStop(0, "#fff0f6");
  candyGrad.addColorStop(0.55, "#ff7eb6");
  candyGrad.addColorStop(1, "#ff4d8d");
  ctx.fillStyle = candyGrad;
  ctx.fill();
  ctx.strokeStyle = "#87234f";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 螺旋纹路
  ctx.beginPath();
  ctx.arc(0, -8, 19, 0.2, Math.PI * 1.45);
  ctx.strokeStyle = "#fff5f8";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, -8, 9, Math.PI * 0.6, Math.PI * 2.1);
  ctx.strokeStyle = "#ffe066";
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();
}

function drawRiceballSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 68);

  const ricePath = () => {
    ctx.beginPath();
    ctx.moveTo(0, -34);
    ctx.quadraticCurveTo(32, -26, 36, 16);
    ctx.quadraticCurveTo(36, 30, 18, 30);
    ctx.lineTo(-18, 30);
    ctx.quadraticCurveTo(-36, 30, -36, 16);
    ctx.quadraticCurveTo(-32, -26, 0, -34);
    ctx.closePath();
  };

  ricePath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.lineJoin = "round";
  ctx.stroke();

  ricePath();
  ctx.fillStyle = "#fffdf8";
  ctx.fill();
  ctx.strokeStyle = "#4d4b63";
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // 底部海苔
  ctx.fillStyle = "#2b3933";
  ctx.beginPath();
  ctx.roundRect(-16, 6, 32, 24, 5);
  ctx.fill();

  // 萌系腮红 + 小表情
  ctx.fillStyle = "#ff8fa3";
  ctx.beginPath();
  ctx.ellipse(-14, -4, 4.5, 2.8, 0, 0, Math.PI * 2);
  ctx.ellipse(14, -4, 4.5, 2.8, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#2f3349";
  ctx.beginPath();
  ctx.arc(-8, -10, 2.8, 0, Math.PI * 2);
  ctx.arc(8, -10, 2.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawWaterSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 68);

  const dropPath = () => {
    ctx.beginPath();
    ctx.moveTo(0, -40);
    ctx.bezierCurveTo(18, -16, 34, 2, 34, 18);
    ctx.bezierCurveTo(34, 34, 19, 44, 0, 44);
    ctx.bezierCurveTo(-19, 44, -34, 34, -34, 18);
    ctx.bezierCurveTo(-34, 2, -18, -16, 0, -40);
    ctx.closePath();
  };

  dropPath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.lineJoin = "round";
  ctx.stroke();

  dropPath();
  const waterGrad = ctx.createLinearGradient(0, -34, 0, 44);
  waterGrad.addColorStop(0, "#e0f7ff");
  waterGrad.addColorStop(0.5, "#59c6ff");
  waterGrad.addColorStop(1, "#1e88e5");
  ctx.fillStyle = waterGrad;
  ctx.fill();
  ctx.strokeStyle = "#164e87";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 晶莹高光弧
  ctx.beginPath();
  ctx.arc(-13, 18, 11, Math.PI * 0.9, Math.PI * 1.5);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();
}

function drawConfettiBombSprite(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.translate(64, 66);

  // 金色锥形礼花筒
  ctx.save();
  ctx.rotate(-0.32);
  ctx.beginPath();
  ctx.moveTo(-22, 32);
  ctx.lineTo(-4, -22);
  ctx.lineTo(24, 6);
  ctx.closePath();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 9;
  ctx.lineJoin = "round";
  ctx.stroke();

  const coneGrad = ctx.createLinearGradient(-20, 28, 18, -12);
  coneGrad.addColorStop(0, "#ff8c42");
  coneGrad.addColorStop(1, "#ffd447");
  ctx.fillStyle = coneGrad;
  ctx.fill();
  ctx.strokeStyle = "#7a3914";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  // 爆出的彩色纸屑与星星
  drawAnimeSparkle(ctx, 18, -24, 9, "#ff6ca8", "#ffffff");
  drawAnimeSparkle(ctx, -10, -32, 7.5, "#67d7ff", "#ffffff");
  drawAnimeSparkle(ctx, 28, 2, 7, "#ffe066", "#ffffff");
  ctx.restore();
}

function getThrowableSprite(assetId: ThrowableAssetId): HTMLCanvasElement | null {
  const cached = spriteCache.get(assetId);
  if (cached) return cached;

  const canvas = createOffscreenCanvas();
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  switch (assetId) {
    case "boba":
      drawBobaSprite(ctx);
      break;
    case "cake":
      drawCakeSprite(ctx);
      break;
    case "tomato":
      drawTomatoSprite(ctx);
      break;
    case "pillow":
      drawPillowSprite(ctx);
      break;
    case "duck":
      drawDuckSprite(ctx);
      break;
    case "rose":
      drawRoseSprite(ctx);
      break;
    case "heart":
      drawHeartSprite(ctx);
      break;
    case "star":
      drawStarSprite(ctx);
      break;
    case "lollipop":
      drawLollipopSprite(ctx);
      break;
    case "riceball":
      drawRiceballSprite(ctx);
      break;
    case "water":
      drawWaterSprite(ctx);
      break;
    case "confetti_bomb":
      drawConfettiBombSprite(ctx);
      break;
  }

  spriteCache.set(assetId, canvas);
  return canvas;
}

/** 在指定位置居中绘制二次元投掷物贴纸 */
export function drawAnimeThrowable(
  ctx: CanvasRenderingContext2D,
  assetId: ThrowableAssetId,
  size: number,
): void {
  const sprite = getThrowableSprite(assetId);
  if (!sprite) return;
  ctx.save();
  ctx.shadowColor = "rgba(32, 38, 68, 0.28)";
  ctx.shadowBlur = 10;
  ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
  ctx.restore();
}

/** 绘制日漫风格的撞击星芒（双层不对称锯齿 + 速度线 + 飞溅奶油/星光） */
export function drawAnimeImpactBurst(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  u: number,
  assetId: ThrowableAssetId,
): void {
  const alpha = u < 0.14 ? u / 0.14 : 1 - (u - 0.14) / 0.86;
  const popScale = 0.6 + Math.sin(Math.min(1, u * 1.35) * Math.PI * 0.5) * 0.58;

  ctx.save();
  ctx.globalAlpha = Math.max(0, alpha);
  ctx.translate(x, y);
  ctx.scale(popScale, popScale);

  // 外圈速度辐射线
  ctx.strokeStyle =
    assetId === "water" ? "#a5e8ff" : assetId === "cake" ? "#ffd6e8" : "#ffe98f";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  for (let i = 0; i < 8; i += 1) {
    const angle = (i * Math.PI) / 4 + 0.2;
    const innerR = 30 + u * 8;
    const outerR = 44 + u * 16;
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle) * innerR, Math.sin(angle) * innerR);
    ctx.lineTo(Math.cos(angle) * outerR, Math.sin(angle) * outerR);
    ctx.stroke();
  }

  // 外层粉红 + 白边星芒
  const drawBurstPoly = (outer: number, inner: number, spikes: number) => {
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i += 1) {
      const jitter = (i % 4 === 0 ? 4 : 0) - (i % 6 === 0 ? 2 : 0);
      const r = (i % 2 === 0 ? outer : inner) + jitter;
      const a = (i * Math.PI) / spikes;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  drawBurstPoly(38, 20, 10);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 6;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.fillStyle =
    assetId === "water"
      ? "#38bdf8"
      : assetId === "confetti_bomb"
        ? "#fb923c"
        : assetId === "rose" || assetId === "cake"
          ? "#ff79b0"
          : "#ff5e7e";
  ctx.fill();

  // 内层柠檬黄星芒
  drawBurstPoly(29, 14, 10);
  ctx.fillStyle = assetId === "water" ? "#bae6fd" : "#ffe875";
  ctx.fill();

  // 飞溅粒子点缀（奶油小花 / 星芒）
  const accentColor = assetId === "cake" ? "#fffdf5" : assetId === "rose" ? "#ffc2df" : "#fff5a3";
  drawAnimeSparkle(ctx, -34 - u * 12, -26 - u * 10, 7, accentColor, "#ffffff");
  drawAnimeSparkle(ctx, 35 + u * 14, -22 - u * 8, 6, accentColor, "#ffffff");
  drawAnimeSparkle(ctx, 28 + u * 10, 28 + u * 10, 6.5, accentColor, "#ffffff");

  // 漫画拟声词
  ctx.font = '900 13px "Inter", "Microsoft YaHei", system-ui, sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 4;
  ctx.strokeText(label, 0, 1);
  ctx.fillStyle = "#5b244e";
  ctx.fillText(label, 0, 1);

  ctx.restore();
}
