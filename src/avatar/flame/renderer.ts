import { onAfterLive2dDraw, type AvatarLive2DModel } from "../live2d";
import {
  buildDrawableIndexMap,
  cubismIdToString,
  projectFlamePin,
  resolveSelectedDrawables,
  type CubismModelRuntime,
} from "./parts";
import { hexToRgb01, type FlameEffectConfig, type ProjectedFlamePin } from "./types";

export interface FlameAuraOptions {
  behindCanvas: HTMLCanvasElement;
  frontCanvas: HTMLCanvasElement;
  getModel: () => AvatarLive2DModel | null;
  getConfig: () => FlameEffectConfig;
  getOpacity: () => number;
  onPinsProjected?: (pins: ProjectedFlamePin[]) => void;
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

const MASK_VERTEX_SHADER = `
attribute vec2 aPos;
uniform mat4 uMvp;
void main() {
  gl_Position = uMvp * vec4(aPos, 0.0, 1.0);
}
`;

const MASK_FRAGMENT_SHADER = `
precision mediump float;
uniform float uAlpha;
void main() {
  gl_FragColor = vec4(uAlpha, uAlpha, uAlpha, uAlpha);
}
`;

const FLAME_FRAGMENT_SHADER = `
precision highp float;

varying vec2 vUv;

uniform sampler2D uLive2dTex;
uniform sampler2D uPartMaskTex;
uniform float uTime;
uniform float uAspect;
uniform int uMode;        // 0=silhouette, 1=parts, 2=both
uniform int uPass;        // 0=behind, 1=front
uniform int uLayerMode;   // 0=wrap, 1=behind, 2=front
uniform float uHasPartMask;
uniform vec3 uPrimaryColor;
uniform vec3 uOuterColor;
uniform vec3 uCoreColor;
uniform float uIntensity;
uniform float uSpread;
uniform float uSpeed;
uniform float uRimGlow;
uniform float uEmbers;
uniform float uOpacity;
uniform vec4 uPinPos[16];  // (u, v_gl, radius, depthFlag: 0=auto, 1=front, -1=behind)
uniform vec4 uPinMeta[16]; // (active, seed, 0, 0)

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

float sampleBaseMask(vec2 uv) {
  vec2 cuv = clamp(uv, 0.0, 1.0);
  float bodyAlpha = texture2D(uLive2dTex, cuv).a;
  if (uMode == 0) {
    return bodyAlpha;
  }
  if (uHasPartMask < 0.5) {
    return uMode == 2 ? bodyAlpha * 0.85 : 0.0;
  }
  float partAlpha = texture2D(uPartMaskTex, cuv).a;
  float maskedPart = min(bodyAlpha, partAlpha);
  if (uMode == 1) {
    return maskedPart;
  }
  return max(bodyAlpha * 0.82, maskedPart * 1.15);
}

float computeAuraField(vec2 uv, float t, float n1, float n2) {
  float r = (0.048 * uSpread);
  vec2 px = vec2(r / max(0.35, uAspect), r);

  float sway = (n1 - 0.5) * 2.0;
  float turb = (n2 - 0.5) * 2.0;

  // 紧贴人物外缘的内环高光与多向膨胀
  float ring = 0.0;
  ring += sampleBaseMask(uv + vec2( px.x * 0.28,  0.0));
  ring += sampleBaseMask(uv + vec2(-px.x * 0.28,  0.0));
  ring += sampleBaseMask(uv + vec2( 0.0,  px.y * 0.28));
  ring += sampleBaseMask(uv + vec2( 0.0, -px.y * 0.34));
  ring += sampleBaseMask(uv + vec2( px.x * 0.22, -px.y * 0.24));
  ring += sampleBaseMask(uv + vec2(-px.x * 0.22, -px.y * 0.24));
  ring /= 6.0;

  // 向上升腾的多层流体火舌（采样点向下方及外侧回溯，叠加 FBM 涡流）
  float plume = 0.0;
  float wSum = 0.0;
  for (int i = 1; i <= 8; i++) {
    float fi = float(i) / 8.0;
    float rise = fi * 1.65;
    float jitterX = sway * (0.28 + fi * 0.72) + sin(uv.y * 18.0 - t * 4.5 + fi * 4.0) * 0.14;
    float jitterY = rise + turb * 0.22 * fi;
    vec2 sUv1 = uv + vec2((jitterX + 0.32 * fi) * px.x, -jitterY * px.y);
    vec2 sUv2 = uv + vec2((jitterX - 0.32 * fi) * px.x, -jitterY * px.y);
    float s = max(sampleBaseMask(sUv1), sampleBaseMask(sUv2));
    float weight = (1.0 - fi * 0.72);
    plume += s * weight;
    wSum += weight;
  }
  plume /= max(0.001, wSum);

  // 局部侵蚀火舌，避免出现单调椭圆糊边
  float lickNoise = smoothstep(0.24, 0.78, n1 * 0.65 + n2 * 0.35);
  float bodyMask = sampleBaseMask(uv);
  float innerGlow = smoothstep(0.06, 0.45, ring) * (0.85 + 0.3 * n2);
  float flames = smoothstep(0.05, 0.68, plume * (0.62 + 0.78 * lickNoise));
  float outerAura = max(innerGlow * 0.95, flames * 1.12);

  // 人物实心内部略微压低背后火焰，但保留边缘穿插感
  return max(outerAura, bodyMask * 0.42);
}

float computePinFlames(vec2 uv, float t, float passSel) {
  float sum = 0.0;
  for (int i = 0; i < 16; i++) {
    if (uPinMeta[i].x < 0.5) continue;
    float depthFlag = uPinPos[i].w;
    bool belongFront = (uLayerMode == 2) || (depthFlag > 0.5) || (uLayerMode == 0 && depthFlag > -0.5);
    bool wantThisPass = (passSel > 0.5) ? belongFront : (!belongFront || uLayerMode == 1);
    if (!wantThisPass) continue;

    vec2 p = uPinPos[i].xy;
    float rad = max(0.015, uPinPos[i].z * uSpread);
    vec2 d = uv - p;
    d.x *= uAspect;

    // 火苗主体向上拉伸，底部圆润收拢，上方扭曲摇曳
    float seed = uPinMeta[i].y;
    float nPin = fbm(vec2(d.x / rad * 2.4 + seed, d.y / rad * 1.8 - t * 3.1 + seed));
    float dyShift = clamp(d.y / (rad * 2.4), -0.4, 1.4);
    float swayPin = (nPin - 0.5) * rad * (0.45 + max(0.0, dyShift) * 0.75);
    vec2 warped = vec2(d.x - swayPin, d.y * (d.y > 0.0 ? 0.56 : 1.18) - rad * 0.25);

    float dist = length(warped) / rad;
    float teardrop = smoothstep(1.18, 0.05, dist + (nPin - 0.45) * 0.48);
    float corePin = smoothstep(0.55, 0.02, dist) * 0.65;
    sum = max(sum, teardrop + corePin);
  }
  return sum;
}

float computeEmbers(vec2 uv, float t, float maskHere, float pinEnergy) {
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
  float zone = clamp(maskHere * 1.8 + pinEnergy * 1.6, 0.0, 1.0);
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

  float bodyAlpha = texture2D(uLive2dTex, vUv).a;
  float baseMask = sampleBaseMask(vUv);
  float pinHeat = computePinFlames(vUv, t, uPass == 1 ? 1.0 : 0.0);

  float heat = 0.0;
  float emberZone = baseMask;

  if (uPass == 0) {
    // Behind Pass：完整包裹于人物背后的流体升腾烈焰 + 背后深度挂点火焰
    float aura = computeAuraField(vUv, t, n1, n2);
    emberZone = max(baseMask, aura * 0.8);
    float sparks = computeEmbers(vUv, t, emberZone, pinHeat);
    heat = (aura * uIntensity + pinHeat * uIntensity * 1.15 + sparks * 0.95);
  } else {
    // Front Pass
    if (uLayerMode == 2) {
      // 纯前景模式：全套火焰均在人物前方
      float aura = computeAuraField(vUv, t, n1, n2);
      emberZone = max(baseMask, aura * 0.8);
      float rim = 0.0;
      if (uRimGlow > 0.01) {
        vec2 o = vec2(0.012 * uSpread / max(0.35, uAspect), 0.012 * uSpread);
        float inner = min(
          min(sampleBaseMask(vUv + vec2(o.x, 0.0)), sampleBaseMask(vUv - vec2(o.x, 0.0))),
          min(sampleBaseMask(vUv + vec2(0.0, o.y)), sampleBaseMask(vUv - vec2(0.0, o.y)))
        );
        rim = clamp(baseMask - inner, 0.0, 1.0) * (0.85 + 0.4 * n2) * uRimGlow * 1.35;
      }
      float sparks = computeEmbers(vUv, t, emberZone, pinHeat);
      heat = aura * uIntensity + rim + pinHeat * uIntensity * 1.18 + sparks * 1.1;
    } else if (uLayerMode == 0) {
      // Wrap 环绕模式：前景只画边缘贴光 + 挂点火焰 + 漂浮火星（绝不糊住五官和衣服）
      float rim = 0.0;
      if (uRimGlow > 0.01) {
        vec2 o1 = vec2(0.0085 * uSpread / max(0.35, uAspect), 0.0085 * uSpread);
        vec2 o2 = o1 * 1.85;
        float erode1 = min(
          min(sampleBaseMask(vUv + vec2(o1.x, 0.0)), sampleBaseMask(vUv - vec2(o1.x, 0.0))),
          min(sampleBaseMask(vUv + vec2(0.0, o1.y)), sampleBaseMask(vUv - vec2(0.0, o1.y)))
        );
        float erode2 = min(
          min(sampleBaseMask(vUv + vec2(o2.x, 0.0)), sampleBaseMask(vUv - vec2(o2.x, 0.0))),
          min(sampleBaseMask(vUv + vec2(0.0, o2.y)), sampleBaseMask(vUv - vec2(0.0, o2.y)))
        );
        float edge = clamp(baseMask - erode1 * 0.65 - erode2 * 0.35, 0.0, 1.0);
        // 人物外部一圈微薄辉光，自然衔接到背后火焰
        float halo = smoothstep(0.05, 0.6, computeAuraField(vUv, t, n1, n2)) * (1.0 - bodyAlpha) * 0.32;
        rim = (edge * (0.95 + 0.45 * n2) + halo) * uRimGlow * 1.25;
        emberZone = clamp(edge + halo, 0.0, 1.0);
      }
      float sparks = computeEmbers(vUv, t, max(emberZone, bodyAlpha * 0.35), pinHeat);
      heat = rim + pinHeat * uIntensity * 1.22 + sparks * 1.15;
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

function buildSelectionKey(model: AvatarLive2DModel, config: FlameEffectConfig): string {
  const cubism = model.model as unknown as CubismModelRuntime | null;
  const partCount = cubism?.getPartCount?.() ?? 0;
  return `${partCount}|${config.mode}|${config.bodyGroups.join(",")}|${config.partIds.join(",")}`;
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
  let maskProg: WebGLProgram | null = null;
  let quadBuf: WebGLBuffer | null = null;
  let maskVbo: WebGLBuffer | null = null;
  let maskIbo: WebGLBuffer | null = null;
  let live2dTex: WebGLTexture | null = null;
  let partMaskTex: WebGLTexture | null = null;
  let partMaskFbo: WebGLFramebuffer | null = null;
  let maskW = 0;
  let maskH = 0;

  try {
    flameProg = linkProgram(gl, QUAD_VERTEX_SHADER, FLAME_FRAGMENT_SHADER);
    maskProg = linkProgram(gl, MASK_VERTEX_SHADER, MASK_FRAGMENT_SHADER);
    if (!flameProg || !maskProg) throw new Error("flame program link failed");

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

    maskVbo = gl.createBuffer();
    maskIbo = gl.createBuffer();

    live2dTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, live2dTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    partMaskTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, partMaskTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    partMaskFbo = gl.createFramebuffer();
  } catch {
    gl.deleteProgram(flameProg);
    gl.deleteProgram(maskProg);
    gl.deleteBuffer(quadBuf);
    gl.deleteBuffer(maskVbo);
    gl.deleteBuffer(maskIbo);
    gl.deleteTexture(live2dTex);
    gl.deleteTexture(partMaskTex);
    gl.deleteFramebuffer(partMaskFbo);
    return { rebindModel: () => {}, stop: () => {} };
  }

  const uLive2dTex = gl.getUniformLocation(flameProg, "uLive2dTex");
  const uPartMaskTex = gl.getUniformLocation(flameProg, "uPartMaskTex");
  const uTime = gl.getUniformLocation(flameProg, "uTime");
  const uAspect = gl.getUniformLocation(flameProg, "uAspect");
  const uMode = gl.getUniformLocation(flameProg, "uMode");
  const uPass = gl.getUniformLocation(flameProg, "uPass");
  const uLayerMode = gl.getUniformLocation(flameProg, "uLayerMode");
  const uHasPartMask = gl.getUniformLocation(flameProg, "uHasPartMask");
  const uPrimaryColor = gl.getUniformLocation(flameProg, "uPrimaryColor");
  const uOuterColor = gl.getUniformLocation(flameProg, "uOuterColor");
  const uCoreColor = gl.getUniformLocation(flameProg, "uCoreColor");
  const uIntensity = gl.getUniformLocation(flameProg, "uIntensity");
  const uSpread = gl.getUniformLocation(flameProg, "uSpread");
  const uSpeed = gl.getUniformLocation(flameProg, "uSpeed");
  const uRimGlow = gl.getUniformLocation(flameProg, "uRimGlow");
  const uEmbers = gl.getUniformLocation(flameProg, "uEmbers");
  const uOpacity = gl.getUniformLocation(flameProg, "uOpacity");
  const uPinPos = gl.getUniformLocation(flameProg, "uPinPos[0]");
  const uPinMeta = gl.getUniformLocation(flameProg, "uPinMeta[0]");

  const aQuadPos = gl.getAttribLocation(flameProg, "aPos");
  const aQuadUv = gl.getAttribLocation(flameProg, "aUv");
  const aMaskPos = gl.getAttribLocation(maskProg, "aPos");
  const uMaskMvp = gl.getUniformLocation(maskProg, "uMvp");
  const uMaskAlpha = gl.getAttribLocation(maskProg, "aPos") >= 0 ? gl.getUniformLocation(maskProg, "uAlpha") : null;

  let disposed = false;
  let boundModel: AvatarLive2DModel | null = null;
  let unhookDraw: (() => void) | null = null;
  let cachedSelectionKey = "";
  let cachedSelection: { drawableIndices: number[]; partIndices: number[] } = {
    drawableIndices: [],
    partIndices: [],
  };
  let cachedDrawableMap: Map<string, number> = new Map();
  let overriddenModel: AvatarLive2DModel | null = null;
  const overriddenParts = new Set<number>();
  let lastPinEmitAt = 0;
  let lastPinSignature = "";
  const startTime = performance.now();
  let fallbackRaf = 0;

  const clearPartOverrides = () => {
    const cubism = overriddenModel?.model as unknown as CubismModelRuntime | undefined;
    if (cubism && overriddenParts.size > 0) {
      for (const pIdx of overriddenParts) {
        try {
          cubism.setPartScreenColorByRGBA?.(pIdx, 0, 0, 0, 0);
          cubism.setOverrideColorForPartScreenColors?.(pIdx, false);
        } catch {
          // 忽略模型销毁时的异常
        }
      }
    }
    overriddenParts.clear();
    overriddenModel = null;
  };

  const ensureMaskFboSize = (targetW: number, targetH: number) => {
    const longest = Math.max(targetW, targetH);
    const scale = longest > 256 ? 256 / longest : 1;
    const nw = Math.max(64, Math.round(targetW * scale));
    const nh = Math.max(64, Math.round(targetH * scale));
    if (nw === maskW && nh === maskH) return;
    maskW = nw;
    maskH = nh;
    gl.bindTexture(gl.TEXTURE_2D, partMaskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, nw, nh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, partMaskFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, partMaskTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  const pinPosArray = new Float32Array(16 * 4);
  const pinMetaArray = new Float32Array(16 * 4);

  const renderFrame = (model: AvatarLive2DModel | null) => {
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

    if (opacity <= 0.004 || !model || !model.loaded || !model.canvas || model.canvas.width <= 0 || model.canvas.height <= 0) {
      clearPartOverrides();
      const bCtx = syncTargetSize(options.behindCanvas, renderW, renderH);
      const fCtx = syncTargetSize(options.frontCanvas, renderW, renderH);
      bCtx?.clearRect(0, 0, renderW, renderH);
      fCtx?.clearRect(0, 0, renderW, renderH);
      if (options.onPinsProjected && config.pins.length > 0) {
        options.onPinsProjected(
          config.pins.map((p) => projectFlamePin(null, p)),
        );
      }
      return;
    }

    if (glCanvas.width !== renderW || glCanvas.height !== renderH) {
      glCanvas.width = renderW;
      glCanvas.height = renderH;
    }
    ensureMaskFboSize(renderW, renderH);

    // 1. 解析并缓存所选部件列表
    const selKey = buildSelectionKey(model, config);
    if (selKey !== cachedSelectionKey) {
      cachedSelectionKey = selKey;
      cachedSelection = resolveSelectedDrawables(model, config);
      cachedDrawableMap = buildDrawableIndexMap(model);
    }

    // 2. 投影并上报挂点坐标
    pinPosArray.fill(0);
    pinMetaArray.fill(0);
    const projectedPins: ProjectedFlamePin[] = [];
    const pinPartIndices = new Set<number>();
    const cubism = model.model as unknown as CubismModelRuntime | null;

    for (let i = 0; i < Math.min(16, config.pins.length); i += 1) {
      const pin = config.pins[i];
      const proj = projectFlamePin(model, pin, cachedDrawableMap);
      projectedPins.push(proj);
      if (proj.visible) {
        const idx4 = i * 4;
        pinPosArray[idx4] = proj.x;
        pinPosArray[idx4 + 1] = 1 - proj.y;
        pinPosArray[idx4 + 2] = 0.048 * pin.scale * proj.scaleFactor;
        pinPosArray[idx4 + 3] = pin.depth === "front" ? 1 : pin.depth === "behind" ? -1 : 0;
        pinMetaArray[idx4] = 1;
        pinMetaArray[idx4 + 1] = (i + 1) * 3.17;
      }
      if (cubism) {
        const dIdx = cachedDrawableMap.get(pin.drawableId);
        if (dIdx !== undefined) {
          const pIdx = cubism.getDrawableParentPartIndex(dIdx);
          if (pIdx >= 0) pinPartIndices.add(pIdx);
        }
      }
    }

    const now = performance.now();
    if (options.onPinsProjected && (now - lastPinEmitAt > 66 || projectedPins.length !== lastPinSignature.length)) {
      const sig = projectedPins.map((p) => `${p.id}:${p.x.toFixed(3)},${p.y.toFixed(3)},${p.visible}`).join("|");
      if (sig !== lastPinSignature || now - lastPinEmitAt > 250) {
        lastPinSignature = sig;
        lastPinEmitAt = now;
        options.onPinsProjected(projectedPins);
      }
    }

    // 3. 可选角色部位火光 ScreenColor 映射
    const [pr, pg, pb] = hexToRgb01(config.primaryColor);
    const targetGlowParts = new Set<number>();
    if (config.partGlow > 0.01 && cubism) {
      if (config.mode !== "silhouette") {
        for (const p of cachedSelection.partIndices) targetGlowParts.add(p);
      }
      for (const p of pinPartIndices) targetGlowParts.add(p);
    }

    if (cubism && targetGlowParts.size > 0) {
      if (overriddenModel && overriddenModel !== model) {
        clearPartOverrides();
      }
      overriddenModel = model;
      for (const oldPart of Array.from(overriddenParts)) {
        if (!targetGlowParts.has(oldPart)) {
          try {
            cubism.setPartScreenColorByRGBA?.(oldPart, 0, 0, 0, 0);
            cubism.setOverrideColorForPartScreenColors?.(oldPart, false);
          } catch {
            // ignore
          }
          overriddenParts.delete(oldPart);
        }
      }
      const timeSec = (now - startTime) * 0.001;
      const flicker = 0.85 + 0.15 * Math.sin(timeSec * 11.0 * config.speed);
      const glow = config.partGlow * 0.34 * opacity * flicker;
      for (const pIdx of targetGlowParts) {
        try {
          cubism.setOverrideColorForPartScreenColors?.(pIdx, true);
          cubism.setPartScreenColorByRGBA?.(pIdx, pr * glow, pg * glow, pb * glow, 0);
          overriddenParts.add(pIdx);
        } catch {
          // ignore
        }
      }
    } else {
      clearPartOverrides();
    }

    // 4. 上传 Live2D 当前帧到纹理
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, live2dTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, model.canvas);
    } catch {
      return;
    }

    // 5. 若选择具体部位或混合模式，渲染选中部位精确网格遮罩到 FBO
    let hasPartMask = 0;
    if (
      config.mode !== "silhouette" &&
      cachedSelection.drawableIndices.length > 0 &&
      cubism &&
      model.projection
    ) {
      hasPartMask = 1;
      gl.bindFramebuffer(gl.FRAMEBUFFER, partMaskFbo);
      gl.viewport(0, 0, maskW, maskH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(maskProg);
      gl.uniformMatrix4fv(uMaskMvp, false, model.projection.getArray());

      gl.enableVertexAttribArray(aMaskPos);
      for (const dIdx of cachedSelection.drawableIndices) {
        if (!cubism.getDrawableDynamicFlagIsVisible(dIdx)) continue;
        const dAlpha = cubism.getDrawableOpacity(dIdx);
        if (dAlpha < 0.03) continue;
        const vCount = cubism.getDrawableVertexCount(dIdx);
        const iCount = cubism.getDrawableVertexIndexCount(dIdx);
        if (vCount <= 0 || iCount <= 0) continue;

        const verts = cubism.getDrawableVertexPositions(dIdx);
        const indices = cubism.getDrawableVertexIndices(dIdx);
        gl.bindBuffer(gl.ARRAY_BUFFER, maskVbo);
        gl.bufferData(gl.ARRAY_BUFFER, verts.subarray(0, vCount * 2), gl.DYNAMIC_DRAW);
        gl.vertexAttribPointer(aMaskPos, 2, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, maskIbo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices.subarray(0, iCount), gl.DYNAMIC_DRAW);
        if (uMaskAlpha) gl.uniform1f(uMaskAlpha, Math.min(1, dAlpha));
        gl.drawElements(gl.TRIANGLES, iCount, gl.UNSIGNED_SHORT, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // 6. 绑定火焰主程序参数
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
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, partMaskTex);
    gl.uniform1i(uPartMaskTex, 1);

    const [or, og, ob] = hexToRgb01(config.outerColor);
    const [cr, cg, cb] = hexToRgb01(config.coreColor);
    const modeCode = config.mode === "parts" ? 1 : config.mode === "both" ? 2 : 0;
    const layerCode = config.layerMode === "behind" ? 1 : config.layerMode === "front" ? 2 : 0;

    gl.uniform1f(uTime, (now - startTime) * 0.001);
    gl.uniform1f(uAspect, renderW / Math.max(1, renderH));
    gl.uniform1i(uMode, modeCode);
    gl.uniform1i(uLayerMode, layerCode);
    gl.uniform1f(uHasPartMask, hasPartMask);
    gl.uniform3f(uPrimaryColor, pr, pg, pb);
    gl.uniform3f(uOuterColor, or, og, ob);
    gl.uniform3f(uCoreColor, cr, cg, cb);
    gl.uniform1f(uIntensity, config.intensity);
    gl.uniform1f(uSpread, config.spread);
    gl.uniform1f(uSpeed, config.speed);
    gl.uniform1f(uRimGlow, config.rimGlow);
    gl.uniform1f(uEmbers, config.embers);
    gl.uniform1f(uOpacity, opacity);
    gl.uniform4fv(uPinPos, pinPosArray);
    gl.uniform4fv(uPinMeta, pinMetaArray);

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
    if (nextModel === boundModel) {
      cachedSelectionKey = "";
      renderFrame(boundModel);
      return;
    }
    unhookDraw?.();
    unhookDraw = null;
    clearPartOverrides();
    boundModel = nextModel;
    cachedSelectionKey = "";
    cachedDrawableMap.clear();

    if (nextModel) {
      unhookDraw = onAfterLive2dDraw(nextModel, () => renderFrame(nextModel));
      renderFrame(nextModel);
    } else {
      renderFrame(null);
    }
  };

  // 保底轮询：模型切换瞬间或暂停状态下也维持挂钩对齐与配置热响应
  const fallbackTick = () => {
    if (disposed) return;
    const current = options.getModel();
    if (current !== boundModel) {
      rebindModel();
    } else if (!current) {
      renderFrame(null);
    }
    fallbackRaf = window.requestAnimationFrame(fallbackTick);
  };

  rebindModel();
  fallbackRaf = window.requestAnimationFrame(fallbackTick);

  // 触发一帧立即渲染，避免停顿状态添加特效后等待下一 RAF
  const active = options.getModel();
  if (active) {
    (active as unknown as { unthrottledUpdate?: () => void }).unthrottledUpdate?.();
  }

  // 防 lint 未使用告警：cubismIdToString 由 parts.ts 统一管理
  void cubismIdToString;

  return {
    rebindModel,
    stop: () => {
      if (disposed) return;
      disposed = true;
      window.cancelAnimationFrame(fallbackRaf);
      unhookDraw?.();
      unhookDraw = null;
      clearPartOverrides();
      clearCanvas2d(options.behindCanvas);
      clearCanvas2d(options.frontCanvas);
      gl.deleteProgram(flameProg);
      gl.deleteProgram(maskProg);
      gl.deleteBuffer(quadBuf);
      gl.deleteBuffer(maskVbo);
      gl.deleteBuffer(maskIbo);
      gl.deleteTexture(live2dTex);
      gl.deleteTexture(partMaskTex);
      gl.deleteFramebuffer(partMaskFbo);
    },
  };
}
