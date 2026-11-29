import type { DanceFlameSource } from "../dance/alignment";
import { onAfterLive2dDraw, type AvatarLive2DModel } from "../live2d";
import {
  hexToRgb01,
  measureSilhouetteVerticalBounds,
  type FlameEffectConfig,
} from "./types";

export interface FlameAuraOptions {
  behindCanvas: HTMLCanvasElement;
  frontCanvas: HTMLCanvasElement;
  getModel: () => AvatarLive2DModel | null;
  getDanceSource?: () => DanceFlameSource | null;
  getConfig: () => FlameEffectConfig;
  getOpacity: () => number;
}

export interface FlameAuraHandle {
  rebindModel: () => void;
  stop: () => void;
}

const QUAD_VERTEX_SHADER = `
attribute vec2 aPos;
attribute vec2 aUv;
varying vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FLAME_FRAGMENT_SHADER = `
precision highp float;

varying vec2 vUv;

uniform sampler2D uLive2dTex;
uniform float uTime;
uniform float uAspect;
uniform int uPass;        // 0=behind, 1=front
uniform int uLayerMode;   // 0=wrap, 1=behind, 2=front
uniform vec3 uPrimaryColor;
uniform vec3 uOuterColor;
uniform vec3 uCoreColor;
uniform float uIntensity;
uniform float uSpread;
uniform float uFlameHeight;
uniform float uSpeed;
uniform float uRimGlow;
uniform float uEmbers;
uniform float uOpacity;
uniform vec2 uCharBounds; // (bottomV, topV) in WebGL UV space
uniform float uZoneTop;
uniform float uZoneMid;
uniform float uZoneBottom;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot * p * 2.03 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}

float computeZoneGain(float v) {
  float span = max(0.08, uCharBounds.y - uCharBounds.x);
  float h = clamp((uCharBounds.y - v) / span, 0.0, 1.0);
  float topToMid = smoothstep(0.14, 0.48, h);
  float midToBot = smoothstep(0.48, 0.84, h);
  float g1 = mix(uZoneTop, uZoneMid, topToMid);
  return mix(g1, uZoneBottom, midToBot);
}

float sampleBodyAlpha(vec2 uv) {
  return texture2D(uLive2dTex, clamp(uv, 0.0, 1.0)).a;
}

float computeAuraField(vec2 uv, float t, float n1, float n2) {
  float r = (0.048 * uSpread);
  vec2 px = vec2(r / max(0.35, uAspect), r);

  float sway = (n1 - 0.5) * 2.0;
  float turb = (n2 - 0.5) * 2.0;

  // 紧贴人物外缘的内环高光与多向膨胀，同时按源采样点局部权重加权
  float rawRing = 0.0;
  float weightedRing = 0.0;
  vec2 r0 = uv + vec2( px.x * 0.28,  0.0);
  vec2 r1 = uv + vec2(-px.x * 0.28,  0.0);
  vec2 r2 = uv + vec2( 0.0,  px.y * 0.28);
  vec2 r3 = uv + vec2( 0.0, -px.y * 0.34);
  vec2 r4 = uv + vec2( px.x * 0.22, -px.y * 0.24);
  vec2 r5 = uv + vec2(-px.x * 0.22, -px.y * 0.24);
  float a0 = sampleBodyAlpha(r0); rawRing += a0; weightedRing += a0 * computeZoneGain(r0.y);
  float a1 = sampleBodyAlpha(r1); rawRing += a1; weightedRing += a1 * computeZoneGain(r1.y);
  float a2 = sampleBodyAlpha(r2); rawRing += a2; weightedRing += a2 * computeZoneGain(r2.y);
  float a3 = sampleBodyAlpha(r3); rawRing += a3; weightedRing += a3 * computeZoneGain(r3.y);
  float a4 = sampleBodyAlpha(r4); rawRing += a4; weightedRing += a4 * computeZoneGain(r4.y);
  float a5 = sampleBodyAlpha(r5); rawRing += a5; weightedRing += a5 * computeZoneGain(r5.y);
  rawRing /= 6.0;
  weightedRing /= 6.0;
  float avgZoneRing = rawRing > 0.001 ? weightedRing / rawRing : 0.0;

  // 向上升腾的多层流体火舌（采样点向下方及外侧回溯，叠加 FBM 涡流）
  float rawPlume = 0.0;
  float weightedPlume = 0.0;
  float wSum = 0.0;
  for (int i = 1; i <= 8; i++) {
    float fi = float(i) / 8.0;
    float rise = fi * 1.65 * uFlameHeight;
    float jitterX = sway * (0.28 + fi * 0.72) + sin(uv.y * 18.0 - t * 4.5 + fi * 4.0) * 0.14;
    float jitterY = rise + turb * 0.22 * fi;
    vec2 sUv1 = uv + vec2((jitterX + 0.32 * fi) * px.x, -jitterY * px.y);
    vec2 sUv2 = uv + vec2((jitterX - 0.32 * fi) * px.x, -jitterY * px.y);
    float s1 = sampleBodyAlpha(sUv1);
    float s2 = sampleBodyAlpha(sUv2);
    float g1 = computeZoneGain(sUv1.y);
    float g2 = computeZoneGain(sUv2.y);
    float weight = (1.0 - fi * 0.72);
    rawPlume += max(s1, s2) * weight;
    weightedPlume += max(s1 * g1, s2 * g2) * weight;
    wSum += weight;
  }
  rawPlume /= max(0.001, wSum);
  weightedPlume /= max(0.001, wSum);
  float avgZonePlume = rawPlume > 0.001 ? weightedPlume / rawPlume : 0.0;

  // 局部侵蚀火舌，避免出现单调椭圆糊边
  float lickNoise = smoothstep(0.24, 0.78, n1 * 0.65 + n2 * 0.35);
  float bodyMask = sampleBodyAlpha(uv) * computeZoneGain(uv.y);
  float innerGlow = smoothstep(0.06, 0.45, rawRing) * (0.85 + 0.3 * n2) * avgZoneRing;
  float flames = smoothstep(0.05, 0.68, rawPlume * (0.62 + 0.78 * lickNoise)) * avgZonePlume;
  float outerAura = max(innerGlow * 0.95, flames * 1.12);

  // 人物实心内部略微压低背后火焰，但保留边缘穿插感
  return max(outerAura, bodyMask * 0.42);
}

float computeEmbers(vec2 uv, float t, float maskHere) {
  if (uEmbers <= 0.01) return 0.0;
  float glow = 0.0;
  for (int layer = 0; layer < 2; layer++) {
    float fl = float(layer);
    float scale = 18.0 + fl * 12.0;
    vec2 p = vec2(uv.x * uAspect * scale, uv.y * scale - t * (1.8 + fl * 0.9));
    vec2 cell = floor(p);
    vec2 f = fract(p);
    float rnd = hash21(cell + fl * 37.0);
    if (rnd > 0.80) {
      vec2 center = vec2(
        0.5 + sin(t * 2.5 + rnd * 24.0) * 0.22,
        fract(rnd * 17.3) * 0.6 + 0.2
      );
      float dist = length(f - center);
      float life = 0.45 + 0.55 * sin(t * 5.0 + rnd * 31.0);
      float spark = smoothstep(0.16, 0.01, dist) * life;
      glow += spark;
    }
  }
  float zone = clamp(maskHere * 1.8, 0.0, 1.0);
  return glow * zone * uEmbers;
}

void main() {
  if (uOpacity <= 0.004) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float t = uTime * uSpeed;
  vec2 noiseUv = vec2(vUv.x * uAspect * 5.8, vUv.y * 5.2 - t * 1.45);
  float n1 = fbm(noiseUv);
  float n2 = fbm(noiseUv * 1.85 + vec2(sin(t * 0.7) * 0.8, -t * 1.1));

  float zoneHere = computeZoneGain(vUv.y);
  float bodyAlpha = sampleBodyAlpha(vUv);

  float heat = 0.0;
  float emberZone = bodyAlpha * zoneHere;

  if (uPass == 0) {
    // Behind Pass：完整包裹于人物背后的流体升腾烈焰
    float aura = computeAuraField(vUv, t, n1, n2);
    emberZone = max(bodyAlpha * zoneHere, aura * 0.8);
    float sparks = computeEmbers(vUv, t, emberZone);
    heat = aura * uIntensity + sparks * 0.95;
  } else {
    // Front Pass
    if (uLayerMode == 2) {
      // 纯前景模式：全套火焰均在人物前方
      float aura = computeAuraField(vUv, t, n1, n2);
      emberZone = max(bodyAlpha * zoneHere, aura * 0.8);
      float rim = 0.0;
      if (uRimGlow > 0.01) {
        vec2 o = vec2(0.012 * uSpread / max(0.35, uAspect), 0.012 * uSpread);
        float inner = min(
          min(sampleBodyAlpha(vUv + vec2(o.x, 0.0)), sampleBodyAlpha(vUv - vec2(o.x, 0.0))),
          min(sampleBodyAlpha(vUv + vec2(0.0, o.y)), sampleBodyAlpha(vUv - vec2(0.0, o.y)))
        );
        rim = clamp(bodyAlpha - inner, 0.0, 1.0) * zoneHere * (0.85 + 0.4 * n2) * uRimGlow * 1.35;
      }
      float sparks = computeEmbers(vUv, t, emberZone);
      heat = aura * uIntensity + rim + sparks * 1.1;
    } else if (uLayerMode == 0) {
      // Wrap 环绕模式：前景只画边缘贴光 + 漂浮火星（不糊住五官与服饰细节）
      float rim = 0.0;
      if (uRimGlow > 0.01) {
        vec2 o1 = vec2(0.0085 * uSpread / max(0.35, uAspect), 0.0085 * uSpread);
        vec2 o2 = o1 * 1.85;
        float erode1 = min(
          min(sampleBodyAlpha(vUv + vec2(o1.x, 0.0)), sampleBodyAlpha(vUv - vec2(o1.x, 0.0))),
          min(sampleBodyAlpha(vUv + vec2(0.0, o1.y)), sampleBodyAlpha(vUv - vec2(0.0, o1.y)))
        );
        float erode2 = min(
          min(sampleBodyAlpha(vUv + vec2(o2.x, 0.0)), sampleBodyAlpha(vUv - vec2(o2.x, 0.0))),
          min(sampleBodyAlpha(vUv + vec2(0.0, o2.y)), sampleBodyAlpha(vUv - vec2(0.0, o2.y)))
        );
        float edge = clamp(bodyAlpha - erode1 * 0.65 - erode2 * 0.35, 0.0, 1.0) * zoneHere;
        float halo = smoothstep(0.05, 0.6, computeAuraField(vUv, t, n1, n2)) * (1.0 - bodyAlpha) * 0.32;
        rim = (edge * (0.95 + 0.45 * n2) + halo) * uRimGlow * 1.25;
        emberZone = clamp(edge + halo, 0.0, 1.0);
      }
      float sparks = computeEmbers(vUv, t, max(emberZone, bodyAlpha * zoneHere * 0.35));
      heat = rim + sparks * 1.15;
    }
  }

  float alpha = clamp(smoothstep(0.04, 0.72, heat) * uOpacity, 0.0, 1.0);
  if (alpha <= 0.003) {
    gl_FragColor = vec4(0.0);
    return;
  }

  // 三段色温映射：外焰 -> 主焰 -> 白炽焰心
  vec3 col = mix(uOuterColor, uPrimaryColor, smoothstep(0.08, 0.58, heat));
  col = mix(col, uCoreColor, smoothstep(0.58, 1.38, heat));
  col *= (1.0 + clamp(heat - 0.65, 0.0, 1.0) * 0.45);

  gl_FragColor = vec4(col * alpha, alpha);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("无法创建火焰着色器");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const msg = gl.getShaderInfoLog(shader) || "shader compile failed";
    gl.deleteShader(shader);
    throw new Error(msg);
  }
  return shader;
}

function linkProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function clearCanvas2d(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

function syncTargetSize(target: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D | null {
  if (target.width !== w || target.height !== h) {
    target.width = w;
    target.height = h;
  }
  return target.getContext("2d");
}

export function startFlameAura(options: FlameAuraOptions): FlameAuraHandle {
  const glCanvas = document.createElement("canvas");
  const gl = glCanvas.getContext("webgl", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    preserveDrawingBuffer: true,
  });

  if (!gl) {
    return { rebindModel: () => {}, stop: () => {} };
  }

  let flameProg: WebGLProgram | null = null;
  let quadBuf: WebGLBuffer | null = null;
  let live2dTex: WebGLTexture | null = null;

  try {
    flameProg = linkProgram(gl, QUAD_VERTEX_SHADER, FLAME_FRAGMENT_SHADER);
    if (!flameProg) throw new Error("flame program link failed");

    quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        -1, -1, 0, 0,
         1, -1, 1, 0,
        -1,  1, 0, 1,
         1,  1, 1, 1,
      ]),
      gl.STATIC_DRAW,
    );

    live2dTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, live2dTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  } catch {
    gl.deleteProgram(flameProg);
    gl.deleteBuffer(quadBuf);
    gl.deleteTexture(live2dTex);
    return { rebindModel: () => {}, stop: () => {} };
  }

  const uLive2dTex = gl.getUniformLocation(flameProg, "uLive2dTex");
  const uTime = gl.getUniformLocation(flameProg, "uTime");
  const uAspect = gl.getUniformLocation(flameProg, "uAspect");
  const uPass = gl.getUniformLocation(flameProg, "uPass");
  const uLayerMode = gl.getUniformLocation(flameProg, "uLayerMode");
  const uPrimaryColor = gl.getUniformLocation(flameProg, "uPrimaryColor");
  const uOuterColor = gl.getUniformLocation(flameProg, "uOuterColor");
  const uCoreColor = gl.getUniformLocation(flameProg, "uCoreColor");
  const uIntensity = gl.getUniformLocation(flameProg, "uIntensity");
  const uSpread = gl.getUniformLocation(flameProg, "uSpread");
  const uFlameHeight = gl.getUniformLocation(flameProg, "uFlameHeight");
  const uSpeed = gl.getUniformLocation(flameProg, "uSpeed");
  const uRimGlow = gl.getUniformLocation(flameProg, "uRimGlow");
  const uEmbers = gl.getUniformLocation(flameProg, "uEmbers");
  const uOpacity = gl.getUniformLocation(flameProg, "uOpacity");
  const uCharBounds = gl.getUniformLocation(flameProg, "uCharBounds");
  const uZoneTop = gl.getUniformLocation(flameProg, "uZoneTop");
  const uZoneMid = gl.getUniformLocation(flameProg, "uZoneMid");
  const uZoneBottom = gl.getUniformLocation(flameProg, "uZoneBottom");

  const aQuadPos = gl.getAttribLocation(flameProg, "aPos");
  const aQuadUv = gl.getAttribLocation(flameProg, "aUv");

  const danceCompositeCanvas = document.createElement("canvas");
  const danceCompositeCtx = danceCompositeCanvas.getContext("2d");
  const boundsProbeCanvas = document.createElement("canvas");
  boundsProbeCanvas.width = 48;
  boundsProbeCanvas.height = 64;
  const boundsProbeCtx = boundsProbeCanvas.getContext("2d", { willReadFrequently: true });

  let disposed = false;
  let boundModel: AvatarLive2DModel | null = null;
  let unhookDraw: (() => void) | null = null;
  let lastSourceKind: "none" | "live2d" | "dance" = "none";
  let hasBounds = false;
  let smoothBottomV = 0.05;
  let smoothTopV = 0.95;
  let lastBoundsProbeAt = 0;
  const startTime = performance.now();
  let fallbackRaf = 0;

  const renderFrame = (
    model: AvatarLive2DModel | null,
    danceSource: DanceFlameSource | null,
  ) => {
    if (disposed) return;

    const hostCanvas = options.behindCanvas;
    const cw = hostCanvas.clientWidth || options.frontCanvas.clientWidth || 320;
    const ch = hostCanvas.clientHeight || options.frontCanvas.clientHeight || 480;
    if (cw <= 0 || ch <= 0) return;

    const dpr = Math.min(1.25, window.devicePixelRatio || 1);
    let renderW = Math.round(cw * dpr);
    let renderH = Math.round(ch * dpr);
    const maxDim = Math.max(renderW, renderH);
    if (maxDim > 640) {
      const s = 640 / maxDim;
      renderW = Math.max(64, Math.round(renderW * s));
      renderH = Math.max(64, Math.round(renderH * s));
    }

    const opacity = Math.min(1, Math.max(0, options.getOpacity()));
    const config = options.getConfig();

    let sourceCanvas: HTMLCanvasElement | null = null;
    let sourceKind: "none" | "live2d" | "dance" = "none";

    if (opacity > 0.004) {
      if (danceSource && danceCompositeCtx) {
        if (danceCompositeCanvas.width !== renderW || danceCompositeCanvas.height !== renderH) {
          danceCompositeCanvas.width = renderW;
          danceCompositeCanvas.height = renderH;
        }
        danceCompositeCtx.clearRect(0, 0, renderW, renderH);
        const sx = renderW / cw;
        const sy = renderH / ch;
        try {
          danceCompositeCtx.drawImage(
            danceSource.element,
            danceSource.rect.left * sx,
            danceSource.rect.top * sy,
            danceSource.rect.width * sx,
            danceSource.rect.height * sy,
          );
          sourceCanvas = danceCompositeCanvas;
          sourceKind = "dance";
        } catch {
          sourceCanvas = null;
        }
      } else if (
        model &&
        model.loaded &&
        model.canvas &&
        model.canvas.width > 0 &&
        model.canvas.height > 0
      ) {
        sourceCanvas = model.canvas;
        sourceKind = "live2d";
      }
    }

    if (!sourceCanvas || opacity <= 0.004) {
      lastSourceKind = "none";
      const bCtx = syncTargetSize(options.behindCanvas, renderW, renderH);
      const fCtx = syncTargetSize(options.frontCanvas, renderW, renderH);
      bCtx?.clearRect(0, 0, renderW, renderH);
      fCtx?.clearRect(0, 0, renderW, renderH);
      return;
    }

    if (glCanvas.width !== renderW || glCanvas.height !== renderH) {
      glCanvas.width = renderW;
      glCanvas.height = renderH;
    }

    const now = performance.now();
    const uniformZones =
      Math.abs(config.zoneTop - config.zoneMid) < 0.005 &&
      Math.abs(config.zoneMid - config.zoneBottom) < 0.005;

    if (
      !uniformZones &&
      boundsProbeCtx &&
      (!hasBounds || sourceKind !== lastSourceKind || now - lastBoundsProbeAt >= 90)
    ) {
      lastBoundsProbeAt = now;
      boundsProbeCtx.clearRect(0, 0, boundsProbeCanvas.width, boundsProbeCanvas.height);
      try {
        boundsProbeCtx.drawImage(
          sourceCanvas,
          0,
          0,
          boundsProbeCanvas.width,
          boundsProbeCanvas.height,
        );
        const img = boundsProbeCtx.getImageData(
          0,
          0,
          boundsProbeCanvas.width,
          boundsProbeCanvas.height,
        );
        const measured = measureSilhouetteVerticalBounds(
          img.data,
          boundsProbeCanvas.width,
          boundsProbeCanvas.height,
        );
        if (measured.found) {
          if (!hasBounds || sourceKind !== lastSourceKind) {
            smoothBottomV = measured.bottomV;
            smoothTopV = measured.topV;
            hasBounds = true;
          } else {
            smoothBottomV += (measured.bottomV - smoothBottomV) * 0.35;
            smoothTopV += (measured.topV - smoothTopV) * 0.35;
          }
        }
      } catch {
        // 忽略偶发未就绪读取异常
      }
    }
    lastSourceKind = sourceKind;

    // 上传当前帧人物剪影（Live2D 或舞蹈视频帧）到 WebGL 纹理
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, live2dTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
    } catch {
      return;
    }

    // 绑定火焰主程序参数
    gl.viewport(0, 0, renderW, renderH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(flameProg);

    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(aQuadPos);
    gl.vertexAttribPointer(aQuadPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aQuadUv);
    gl.vertexAttribPointer(aQuadUv, 2, gl.FLOAT, false, 16, 8);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, live2dTex);
    gl.uniform1i(uLive2dTex, 0);

    const [pr, pg, pb] = hexToRgb01(config.primaryColor);
    const [or, og, ob] = hexToRgb01(config.outerColor);
    const [cr, cg, cb] = hexToRgb01(config.coreColor);
    const layerCode = config.layerMode === "behind" ? 1 : config.layerMode === "front" ? 2 : 0;

    gl.uniform1f(uTime, (now - startTime) * 0.001);
    gl.uniform1f(uAspect, renderW / Math.max(1, renderH));
    gl.uniform1i(uLayerMode, layerCode);
    gl.uniform3f(uPrimaryColor, pr, pg, pb);
    gl.uniform3f(uOuterColor, or, og, ob);
    gl.uniform3f(uCoreColor, cr, cg, cb);
    gl.uniform1f(uIntensity, config.intensity);
    gl.uniform1f(uSpread, config.spread);
    gl.uniform1f(uFlameHeight, config.flameHeight);
    gl.uniform1f(uSpeed, config.speed);
    gl.uniform1f(uRimGlow, config.rimGlow);
    gl.uniform1f(uEmbers, config.embers);
    gl.uniform1f(uOpacity, opacity);
    gl.uniform2f(uCharBounds, smoothBottomV, smoothTopV);
    gl.uniform1f(uZoneTop, config.zoneTop);
    gl.uniform1f(uZoneMid, config.zoneMid);
    gl.uniform1f(uZoneBottom, config.zoneBottom);

    const drawBehind = config.layerMode !== "front";
    const drawFront = config.layerMode !== "behind";

    const behindCtx = syncTargetSize(options.behindCanvas, renderW, renderH);
    const frontCtx = syncTargetSize(options.frontCanvas, renderW, renderH);

    if (drawBehind && behindCtx) {
      gl.uniform1i(uPass, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      behindCtx.clearRect(0, 0, renderW, renderH);
      behindCtx.drawImage(glCanvas, 0, 0, renderW, renderH);
    } else {
      behindCtx?.clearRect(0, 0, renderW, renderH);
    }

    if (drawFront && frontCtx) {
      gl.uniform1i(uPass, 1);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      frontCtx.clearRect(0, 0, renderW, renderH);
      frontCtx.drawImage(glCanvas, 0, 0, renderW, renderH);
    } else {
      frontCtx?.clearRect(0, 0, renderW, renderH);
    }
  };

  const rebindModel = () => {
    if (disposed) return;
    const nextModel = options.getModel();
    const danceSource = options.getDanceSource?.() ?? null;
    if (nextModel === boundModel) {
      renderFrame(boundModel, danceSource);
      return;
    }
    unhookDraw?.();
    unhookDraw = null;
    boundModel = nextModel;

    if (nextModel) {
      unhookDraw = onAfterLive2dDraw(nextModel, () => {
        if (!options.getDanceSource?.()) {
          renderFrame(nextModel, null);
        }
      });
      renderFrame(nextModel, danceSource);
    } else {
      renderFrame(null, danceSource);
    }
  };

  // 保底轮询：驱动舞蹈帧火焰、模型切换瞬间与退舞切回 Live2D
  const fallbackTick = () => {
    if (disposed) return;
    if (!document.hidden) {
      const current = options.getModel();
      const danceSource = options.getDanceSource?.() ?? null;
      if (danceSource) {
        renderFrame(current, danceSource);
      } else if (current !== boundModel) {
        rebindModel();
      } else if (lastSourceKind === "dance") {
        renderFrame(current, null);
      } else if (!current) {
        renderFrame(null, null);
      }
    }
    fallbackRaf = window.requestAnimationFrame(fallbackTick);
  };

  rebindModel();
  fallbackRaf = window.requestAnimationFrame(fallbackTick);

  const active = options.getModel();
  if (active && !options.getDanceSource?.()) {
    (active as unknown as { unthrottledUpdate?: () => void }).unthrottledUpdate?.();
  }

  return {
    rebindModel,
    stop: () => {
      if (disposed) return;
      disposed = true;
      window.cancelAnimationFrame(fallbackRaf);
      unhookDraw?.();
      unhookDraw = null;
      clearCanvas2d(options.behindCanvas);
      clearCanvas2d(options.frontCanvas);
      gl.deleteProgram(flameProg);
      gl.deleteBuffer(quadBuf);
      gl.deleteTexture(live2dTex);
    },
  };
}
