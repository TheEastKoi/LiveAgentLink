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

const FIELD_FRAGMENT_SHADER = `
precision highp float;

varying vec2 vUv;

uniform sampler2D uLive2dTex;
uniform float uAspect;
uniform float uSpread;
uniform float uFlameHeight;
uniform vec2 uCharBounds;
uniform float uZoneTop;
uniform float uZoneMid;
uniform float uZoneBottom;

float sampleAlpha(vec2 uv) {
  return texture2D(uLive2dTex, clamp(uv, 0.0, 1.0)).a;
}

float computeZoneGain(float v) {
  float span = max(0.08, uCharBounds.y - uCharBounds.x);
  float h = clamp((uCharBounds.y - v) / span, 0.0, 1.0);
  float topToMid = smoothstep(0.14, 0.48, h);
  float midToBot = smoothstep(0.48, 0.84, h);
  float g1 = mix(uZoneTop, uZoneMid, topToMid);
  return mix(g1, uZoneBottom, midToBot);
}

float ringMax8(vec2 uv, vec2 r, inout float zoneSum, inout float weightSum) {
  float m = 0.0;
  for (int i = 0; i < 8; i++) {
    float ang = float(i) * 0.78539816;
    vec2 dir = vec2(cos(ang), sin(ang));
    vec2 suv = uv + dir * r;
    float a = sampleAlpha(suv);
    m = max(m, a);
    zoneSum += a * computeZoneGain(suv.y);
    weightSum += a;
  }
  return m;
}

float ringMin8(vec2 uv, vec2 r) {
  float m = 1.0;
  for (int i = 0; i < 8; i++) {
    float ang = float(i) * 0.78539816;
    vec2 dir = vec2(cos(ang), sin(ang));
    m = min(m, sampleAlpha(uv + dir * r));
  }
  return m;
}

void main() {
  float safeAspect = max(0.35, uAspect);
  float bodyAlpha = sampleAlpha(vUv);

  float zoneSum = bodyAlpha * computeZoneGain(vUv.y);
  float weightSum = bodyAlpha;

  // R: Smooth isotropic silhouette proximity envelope (2 concentric 8-dir rings + bodyAlpha)
  vec2 rInner = vec2(0.022 * uSpread / safeAspect, 0.022 * uSpread);
  vec2 rOuter = vec2(0.054 * uSpread / safeAspect, 0.054 * uSpread);
  float ring1 = ringMax8(vUv, rInner, zoneSum, weightSum);
  float ring2 = ringMax8(vUv, rOuter, zoneSum, weightSum);
  float nearField = clamp(max(bodyAlpha, max(ring1 * 0.76, ring2 * 0.44)), 0.0, 1.0);

  // G: Smooth upward-rising plume envelope marching 12 steps downward
  vec2 plumeSpan = vec2(0.048 * uSpread / safeAspect, 0.048 * uSpread);
  float plumeMax = 0.0;
  float plumeAvg = 0.0;
  float plumeWeightTotal = 0.0;
  for (int i = 1; i <= 12; i++) {
    float fi = float(i) / 12.0;
    float rise = fi * 1.95 * uFlameHeight;
    float lat = 0.26 * fi;
    vec2 suvC = vUv + vec2(0.0, -rise * plumeSpan.y);
    vec2 suvL = vUv + vec2(-lat * plumeSpan.x, -rise * plumeSpan.y);
    vec2 suvR = vUv + vec2(lat * plumeSpan.x, -rise * plumeSpan.y);
    float sC = sampleAlpha(suvC);
    float sL = sampleAlpha(suvL);
    float sR = sampleAlpha(suvR);
    float s = max(sC, max(sL, sR) * 0.88);
    float w = pow(1.0 - fi * 0.92, 0.85);
    plumeMax = max(plumeMax, s * w);
    plumeAvg += s * w;
    plumeWeightTotal += w;
    zoneSum += sC * w * computeZoneGain(suvC.y);
    zoneSum += sL * w * 0.5 * computeZoneGain(suvL.y);
    zoneSum += sR * w * 0.5 * computeZoneGain(suvR.y);
    weightSum += (sC + (sL + sR) * 0.5) * w;
  }
  plumeAvg /= max(0.001, plumeWeightTotal);
  float plumeField = clamp(max(nearField * 0.82, mix(plumeAvg, plumeMax, 0.65)), 0.0, 1.0);

  // B: Source-weighted zone gain packed into [0..1] by dividing by 2.0 (supports up to 2.0)
  float zoneAvg = weightSum > 0.002 ? (zoneSum / weightSum) : computeZoneGain(vUv.y);
  float zonePacked = clamp(zoneAvg * 0.5, 0.0, 1.0);

  // A: Smooth 8-direction inward erosion mask for crisp rim lighting
  vec2 rimR1 = vec2(0.0055 * uSpread / safeAspect, 0.0055 * uSpread);
  vec2 rimR2 = vec2(0.0135 * uSpread / safeAspect, 0.0135 * uSpread);
  float erode1 = ringMin8(vUv, rimR1);
  float erode2 = ringMin8(vUv, rimR2);
  float thinRim = clamp(bodyAlpha - erode1, 0.0, 1.0);
  float glowRim = clamp(bodyAlpha - erode2, 0.0, 1.0);
  float rimField = clamp(thinRim * 0.72 + glowRim * 0.42, 0.0, 1.0);

  gl_FragColor = vec4(nearField, plumeField, zonePacked, rimField);
}
`;

const FLAME_FRAGMENT_SHADER = `
precision highp float;

varying vec2 vUv;

uniform sampler2D uLive2dTex;
uniform sampler2D uFieldTex;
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
uniform float uSharpness;
uniform float uDetail;
uniform float uSpeed;
uniform float uRimGlow;
uniform float uEmbers;
uniform float uOpacity;
uniform vec2 uCharBounds; // (bottomV, topV) in WebGL UV space

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

// 2D Simplex Noise (eliminates square grid artifacts)
vec3 mod289_3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289_2(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289_3(((x * 34.0) + 1.0) * x); }

float snoise(vec2 v) {
  const vec4 C = vec4(
    0.211324865405187,
    0.366025403784439,
   -0.577350269189626,
    0.024390243902439
  );
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289_2(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * (snoise(p) * 0.5 + 0.5);
    p = rot * p * 2.04 + vec2(17.1, 9.3);
    a *= 0.5;
  }
  return v;
}

float ridgedFbm(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  float w = 1.0;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    float r = 1.0 - abs(snoise(p));
    r = r * r;
    r *= w;
    w = clamp(r * 1.45, 0.0, 1.0);
    v += a * r;
    p = rot * p * 2.12 + vec2(11.7, 23.4);
    a *= 0.5;
  }
  return clamp(v, 0.0, 1.0);
}

// 3-layer velocity-tilted streaked sharp embers
void computeEmbers(vec2 uv, float t, float zoneMask, out vec3 emberColor, out float emberAlpha) {
  emberColor = vec3(0.0);
  emberAlpha = 0.0;
  if (uEmbers <= 0.01 || zoneMask <= 0.02) return;

  float safeAspect = max(0.35, uAspect);
  float totalSpark = 0.0;
  float totalHot = 0.0;

  for (int layer = 0; layer < 3; layer++) {
    float fl = float(layer);
    float scaleX = (22.0 + fl * 14.0) * (0.75 + 0.25 * uDetail);
    float scaleY = scaleX * 0.58;
    float driftX = sin(uv.y * (5.0 + fl * 2.0) - t * (1.8 + fl * 0.6) + fl) * 0.35;
    vec2 p = vec2(uv.x * safeAspect * scaleX + driftX, uv.y * scaleY - t * (2.2 + fl * 1.15));
    vec2 cell = floor(p);
    vec2 f = fract(p);
    float rnd = hash21(cell + fl * 41.7);
    float threshold = 0.86 - min(0.12, uEmbers * 0.06);
    if (rnd > threshold) {
      float phase = rnd * 37.0;
      float vx = sin(t * (2.4 + fl * 0.7) + phase) * 0.26;
      vec2 center = vec2(
        0.5 + vx,
        0.22 + fract(rnd * 19.3) * 0.56
      );
      vec2 d = f - center;
      // Tilt spark along local horizontal drift velocity and stretch vertically into sharp streak
      float tilt = vx * 0.85;
      vec2 td = vec2(d.x - d.y * tilt, d.y);
      td.x *= 2.4;
      td.y *= 0.72;
      float dist = length(td);
      float life = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(t * (5.5 + fl * 1.8) + phase), 1.6);
      float radius = mix(0.15, 0.09, clamp(uSharpness, 0.2, 1.0)) * (1.0 - fl * 0.16);
      float halo = smoothstep(radius * 1.8, radius * 0.25, dist) * life;
      float hot = smoothstep(radius * 0.65, 0.0, dist) * life;
      totalSpark += halo * (0.85 - fl * 0.16);
      totalHot += hot * (1.0 - fl * 0.15);
    }
  }

  float zone = clamp(zoneMask * 1.6, 0.0, 1.0);
  float sparkStrength = totalSpark * zone * uEmbers;
  float hotStrength = totalHot * zone * uEmbers;
  emberAlpha = clamp(sparkStrength * 0.85 + hotStrength, 0.0, 1.0);
  vec3 sparkHue = mix(uPrimaryColor, uCoreColor, clamp(hotStrength * 1.4, 0.0, 1.0));
  emberColor = mix(sparkHue, vec3(1.0), clamp(hotStrength * 0.85, 0.0, 1.0));
}

void compositeFlames(
  float bloomField,
  float outerField,
  float wispField,
  float midField,
  float coreField,
  float nMacro,
  float nRidge,
  float nMicro,
  float edgeSoft,
  float intensity,
  out vec3 col,
  out float alpha
) {
  // Layer 1: Soft outer luminous bloom
  float bloom = smoothstep(0.08, 0.82, bloomField) * 0.30 * clamp(intensity, 0.2, 1.5);

  // Layer 2: Crisp outer flame tongues + detached floating curls
  float outerMask = smoothstep(0.46 - edgeSoft, 0.46 + edgeSoft, outerField);
  float wispMask = smoothstep(0.58 - edgeSoft * 0.85, 0.58 + edgeSoft * 0.85, wispField);
  float flameBody = max(outerMask, wispMask * 0.92);

  // Layer 3: Vivid mid-layer swirling ribbons + ridged spines
  float midMask = smoothstep(0.56 - edgeSoft * 0.8, 0.56 + edgeSoft * 0.8, midField) * flameBody;

  // Layer 4: Incandescent core along silhouette roots and flame spines
  float coreMask = smoothstep(0.68 - edgeSoft * 0.7, 0.68 + edgeSoft * 0.7, coreField) * flameBody;

  vec3 outerTone = mix(uOuterColor, uPrimaryColor, 0.22 + 0.28 * nMacro);
  vec3 midTone = mix(uPrimaryColor, uCoreColor, clamp(0.18 + 0.48 * nRidge + 0.18 * nMicro, 0.0, 1.0));
  vec3 coreTone = mix(uCoreColor, vec3(1.0), 0.35);

  col = outerTone;
  col = mix(col, outerTone * 1.15, flameBody);
  col = mix(col, midTone, midMask);
  col = mix(col, coreTone, coreMask);

  alpha = clamp(max(bloom, flameBody * 0.96), 0.0, 1.0);
}

void main() {
  if (uOpacity <= 0.004) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float safeAspect = max(0.35, uAspect);
  float t = uTime * uSpeed;
  float detail = clamp(uDetail, 0.3, 1.5);
  float sharpness = clamp(uSharpness, 0.2, 1.0);
  float edgeSoft = mix(0.18, 0.026, sharpness);

  // Anisotropic UV coordinates: ~2.5x horizontal compression yields slender vertical tongues
  vec2 flowUv = vec2(vUv.x * safeAspect * 7.8 * detail, vUv.y * 3.1 * detail - t * 1.85);

  // 2-stage upward domain warping
  vec2 q = vec2(
    fbm(flowUv + vec2(0.0, 0.0)) - 0.5,
    fbm(flowUv + vec2(5.2, 1.3) - vec2(0.0, t * 0.45)) - 0.5
  );
  vec2 warpedUv = flowUv + q * vec2(1.45, 0.95);
  float nMacro = fbm(warpedUv);
  float nRidge = ridgedFbm(warpedUv * 1.35 + vec2(0.0, -t * 0.75));
  float nMicro = ridgedFbm(warpedUv * 2.45 + vec2(q.y * 1.1, -t * 1.35));

  // Unwarped field (tight silhouette core attachment) & domain-warped field lookups
  vec4 fBase = texture2D(uFieldTex, vUv);
  float bodyAlpha = texture2D(uLive2dTex, vUv).a;

  // Attenuate spatial warp inside solid character silhouette so inner core stays anchored
  float outerWeight = 1.0 - smoothstep(0.15, 0.88, bodyAlpha);
  vec2 warpAmp = vec2(0.028 * uSpread / safeAspect, 0.036 * max(0.5, uFlameHeight)) * (0.35 + 0.65 * outerWeight);
  vec2 fieldWarp = vec2(
    (q.x * 1.35 + (nMacro - 0.5) * 0.65) * warpAmp.x,
    (-(abs(q.y) * 0.6 + nRidge * 0.45)) * warpAmp.y
  );

  vec4 fWarped = texture2D(uFieldTex, clamp(vUv + fieldWarp, 0.0, 1.0));
  vec4 fWisp = texture2D(
    uFieldTex,
    clamp(vUv + fieldWarp * 1.45 + vec2(0.0, -0.022 * uFlameHeight), 0.0, 1.0)
  );

  float nearBase = fBase.r;
  float zoneBase = fBase.b * 2.0;
  float rimBase = fBase.a;

  float nearWarped = fWarped.r;
  float plumeWarped = fWarped.g;
  float zoneWarped = fWarped.b * 2.0;

  float plumeWisp = fWisp.g;
  float zoneWisp = fWisp.b * 2.0;

  float effectiveZone = max(zoneWarped, zoneBase * 0.6);
  float intScale = clamp(uIntensity, 0.2, 2.0);
  float intBoost = 0.58 + 0.52 * intScale;

  // Upper/outer erosion cutouts so flame tips split into sharp licking filaments
  float outerCutWeight = clamp(1.0 - nearBase * 1.15, 0.0, 1.0);
  float holeMask = smoothstep(0.55, 0.85, 1.0 - nRidge * 0.65 - nMicro * 0.35) * outerCutWeight;

  vec3 outColor = vec3(0.0);
  float outAlpha = 0.0;

  if (uPass == 0) {
    // Behind Pass: Multi-layer sharp rising aura
    float baseEnvelope = max(nearBase * 0.94, plumeWarped * 1.06);
    float outerField = baseEnvelope * zoneWarped * intBoost * (0.48 + 0.58 * nMacro + 0.42 * nRidge) - holeMask * 0.34;
    float wispField = plumeWisp * zoneWisp * intBoost * (0.35 + 0.82 * nRidge * nMicro) * (1.0 - nearBase * 0.7) - holeMask * 0.25;
    float midField = max(nearBase * 0.82, plumeWarped * 0.95) * zoneWarped * intBoost * (0.34 + 0.68 * nRidge + 0.24 * nMicro) - holeMask * 0.28;
    float coreField = max(nearBase * 0.96, nearWarped * 0.62) * max(zoneBase, zoneWarped * 0.7) * (0.62 + 0.46 * nRidge) * (0.75 + 0.25 * intScale);
    float bloomField = max(nearBase * 0.85, plumeWarped) * zoneWarped * intScale * (0.65 + 0.35 * nMacro);

    compositeFlames(
      bloomField, outerField, wispField, midField, coreField,
      nMacro, nRidge, nMicro, edgeSoft, intScale,
      outColor, outAlpha
    );

    vec3 emberCol;
    float emberAlpha;
    computeEmbers(vUv, t, max(nearBase * zoneBase, outAlpha), emberCol, emberAlpha);
    outColor = mix(outColor, emberCol, clamp(emberAlpha * 0.92, 0.0, 1.0));
    outAlpha = max(outAlpha, emberAlpha);
  } else if (uLayerMode == 2) {
    // Pure Front Mode: Full multi-layer sharp flames + rim + embers in front
    float baseEnvelope = max(nearBase * 0.94, plumeWarped * 1.06);
    float outerField = baseEnvelope * zoneWarped * intBoost * (0.48 + 0.58 * nMacro + 0.42 * nRidge) - holeMask * 0.34;
    float wispField = plumeWisp * zoneWisp * intBoost * (0.35 + 0.82 * nRidge * nMicro) * (1.0 - nearBase * 0.7) - holeMask * 0.25;
    float midField = max(nearBase * 0.82, plumeWarped * 0.95) * zoneWarped * intBoost * (0.34 + 0.68 * nRidge + 0.24 * nMicro) - holeMask * 0.28;
    float coreField = max(nearBase * 0.96, nearWarped * 0.62) * max(zoneBase, zoneWarped * 0.7) * (0.62 + 0.46 * nRidge) * (0.75 + 0.25 * intScale);
    float bloomField = max(nearBase * 0.85, plumeWarped) * zoneWarped * intScale * (0.65 + 0.35 * nMacro);

    compositeFlames(
      bloomField, outerField, wispField, midField, coreField,
      nMacro, nRidge, nMicro, edgeSoft, intScale,
      outColor, outAlpha
    );

    if (uRimGlow > 0.01) {
      float rimPower = rimBase * zoneBase * (0.68 + 0.52 * nRidge) * uRimGlow * 1.35;
      float rimMask = smoothstep(0.18 - edgeSoft * 0.4, 0.38 + edgeSoft * 0.4, rimPower);
      vec3 rimCol = mix(uPrimaryColor, uCoreColor, smoothstep(0.45, 0.95, rimPower));
      outColor = mix(outColor, rimCol, rimMask * 0.85);
      outAlpha = max(outAlpha, rimMask * 0.9);
    }

    vec3 emberCol;
    float emberAlpha;
    computeEmbers(vUv, t, max(nearBase * zoneBase, outAlpha), emberCol, emberAlpha);
    outColor = mix(outColor, emberCol, clamp(emberAlpha, 0.0, 1.0));
    outAlpha = max(outAlpha, emberAlpha);
  } else if (uLayerMode == 0) {
    // Wrap Mode (Front Pass): Flickering sharp rim + foreground wrapping flame wisps + face protection
    float charSpan = max(0.08, uCharBounds.y - uCharBounds.x);
    float headDist = clamp((uCharBounds.y - vUv.y) / charSpan, 0.0, 1.0);
    // Protect upper 38% interior (face/eyes) from foreground flame overlap while keeping outer edge wisps crisp
    float interiorFace = smoothstep(0.38, 0.14, headDist) * smoothstep(0.25, 0.85, bodyAlpha) * (1.0 - smoothstep(0.08, 0.42, rimBase));
    float wrapMask = 1.0 - interiorFace * 0.88;

    // 1) Crisp flickering silhouette rim light
    float rimIntensity = 0.0;
    vec3 rimCol = uPrimaryColor;
    if (uRimGlow > 0.01) {
      float rimSignal = rimBase * zoneBase * (0.72 + 0.55 * nRidge + 0.25 * nMicro) * uRimGlow;
      float rimSharp = smoothstep(0.14 - edgeSoft * 0.35, 0.36 + edgeSoft * 0.35, rimSignal);
      float rimHot = smoothstep(0.42, 0.88, rimSignal);
      rimIntensity = clamp(rimSharp * 0.92 + rimBase * zoneBase * uRimGlow * 0.24, 0.0, 1.0);
      rimCol = mix(uPrimaryColor, mix(uCoreColor, vec3(1.0), 0.3), rimHot);
    }

    // 2) Foreground curling flame wisps licking around sleeves/skirt/outer silhouette
    float curlBand = smoothstep(0.04, 0.45, rimBase + (1.0 - bodyAlpha) * 0.55);
    float wispDrive = max(nearWarped * 0.85, plumeWarped * 0.92) * zoneWarped * intBoost * wrapMask * curlBand;
    float frontWispField = wispDrive * (0.28 + 0.78 * nRidge + 0.28 * nMicro) - holeMask * 0.24;
    float frontWispMask = smoothstep(0.64 - edgeSoft * 0.8, 0.64 + edgeSoft * 0.8, frontWispField) * (0.45 + 0.55 * clamp(uRimGlow, 0.2, 1.2));
    float frontWispCore = smoothstep(0.76 - edgeSoft * 0.6, 0.76 + edgeSoft * 0.6, frontWispField) * frontWispMask;
    vec3 wispCol = mix(uOuterColor, uPrimaryColor, 0.55 + 0.45 * nRidge);
    wispCol = mix(wispCol, uCoreColor, frontWispCore * 0.85);

    outColor = rimCol;
    outAlpha = rimIntensity;
    if (frontWispMask > 0.005) {
      outColor = mix(outColor, wispCol, frontWispMask);
      outAlpha = max(outAlpha, frontWispMask * 0.88);
    }

    // 3) Foreground sharp streaked embers
    vec3 emberCol;
    float emberAlpha;
    float emberZone = max(rimBase * zoneBase, nearBase * zoneBase * 0.42 * wrapMask);
    computeEmbers(vUv, t, emberZone, emberCol, emberAlpha);
    outColor = mix(outColor, emberCol, clamp(emberAlpha, 0.0, 1.0));
    outAlpha = max(outAlpha, emberAlpha);
  }

  float finalAlpha = clamp(outAlpha * uOpacity, 0.0, 1.0);
  if (finalAlpha <= 0.003) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec3 finalRgb = clamp(outColor, 0.0, 1.0);
  gl_FragColor = vec4(finalRgb * finalAlpha, finalAlpha);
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

function clampDim(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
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

  let fieldProg: WebGLProgram | null = null;
  let flameProg: WebGLProgram | null = null;
  let quadBuf: WebGLBuffer | null = null;
  let live2dTex: WebGLTexture | null = null;
  let fieldTex: WebGLTexture | null = null;
  let fieldFbo: WebGLFramebuffer | null = null;
  let fieldW = 0;
  let fieldH = 0;

  try {
    fieldProg = linkProgram(gl, QUAD_VERTEX_SHADER, FIELD_FRAGMENT_SHADER);
    flameProg = linkProgram(gl, QUAD_VERTEX_SHADER, FLAME_FRAGMENT_SHADER);
    if (!fieldProg || !flameProg) throw new Error("flame program link failed");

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

    fieldTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, fieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    fieldFbo = gl.createFramebuffer();
  } catch {
    gl.deleteProgram(fieldProg);
    gl.deleteProgram(flameProg);
    gl.deleteBuffer(quadBuf);
    gl.deleteTexture(live2dTex);
    gl.deleteTexture(fieldTex);
    gl.deleteFramebuffer(fieldFbo);
    return { rebindModel: () => {}, stop: () => {} };
  }

  // Pass 1 uniforms & attributes
  const fLive2dTex = gl.getUniformLocation(fieldProg, "uLive2dTex");
  const fAspect = gl.getUniformLocation(fieldProg, "uAspect");
  const fSpread = gl.getUniformLocation(fieldProg, "uSpread");
  const fFlameHeight = gl.getUniformLocation(fieldProg, "uFlameHeight");
  const fCharBounds = gl.getUniformLocation(fieldProg, "uCharBounds");
  const fZoneTop = gl.getUniformLocation(fieldProg, "uZoneTop");
  const fZoneMid = gl.getUniformLocation(fieldProg, "uZoneMid");
  const fZoneBottom = gl.getUniformLocation(fieldProg, "uZoneBottom");
  const aFieldPos = gl.getAttribLocation(fieldProg, "aPos");
  const aFieldUv = gl.getAttribLocation(fieldProg, "aUv");

  // Pass 2 uniforms & attributes
  const uLive2dTex = gl.getUniformLocation(flameProg, "uLive2dTex");
  const uFieldTex = gl.getUniformLocation(flameProg, "uFieldTex");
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
  const uSharpness = gl.getUniformLocation(flameProg, "uSharpness");
  const uDetail = gl.getUniformLocation(flameProg, "uDetail");
  const uSpeed = gl.getUniformLocation(flameProg, "uSpeed");
  const uRimGlow = gl.getUniformLocation(flameProg, "uRimGlow");
  const uEmbers = gl.getUniformLocation(flameProg, "uEmbers");
  const uOpacity = gl.getUniformLocation(flameProg, "uOpacity");
  const uCharBounds = gl.getUniformLocation(flameProg, "uCharBounds");
  const aQuadPos = gl.getAttribLocation(flameProg, "aPos");
  const aQuadUv = gl.getAttribLocation(flameProg, "aUv");

  const ensureFieldTarget = (targetW: number, targetH: number): boolean => {
    if (!fieldFbo || !fieldTex) return false;
    if (fieldW !== targetW || fieldH !== targetH) {
      fieldW = targetW;
      fieldH = targetH;
      gl.bindTexture(gl.TEXTURE_2D, fieldTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        fieldW,
        fieldH,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, fieldFbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        fieldTex,
        0,
      );
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (!complete) {
        fieldW = 0;
        fieldH = 0;
        return false;
      }
    }
    return true;
  };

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

    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    let renderW = Math.round(cw * dpr);
    let renderH = Math.round(ch * dpr);
    const maxDim = Math.max(renderW, renderH);
    if (maxDim > 1024) {
      const s = 1024 / maxDim;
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

    const targetFieldW = clampDim(renderW * 0.5, 64, 512);
    const targetFieldH = clampDim(renderH * 0.5, 64, 512);
    if (!ensureFieldTarget(targetFieldW, targetFieldH)) {
      return;
    }

    // 上传当前帧人物剪影（Live2D 或舞蹈视频帧）到 WebGL 纹理
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, live2dTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
    } catch {
      return;
    }

    const aspect = renderW / Math.max(1, renderH);

    // Pass 1: Render silhouette distance/plume/zone/rim prepass into half-res FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, fieldFbo);
    gl.viewport(0, 0, fieldW, fieldH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(fieldProg);

    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(aFieldPos);
    gl.vertexAttribPointer(aFieldPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aFieldUv);
    gl.vertexAttribPointer(aFieldUv, 2, gl.FLOAT, false, 16, 8);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, live2dTex);
    gl.uniform1i(fLive2dTex, 0);
    gl.uniform1f(fAspect, aspect);
    gl.uniform1f(fSpread, config.spread);
    gl.uniform1f(fFlameHeight, config.flameHeight);
    gl.uniform2f(fCharBounds, smoothBottomV, smoothTopV);
    gl.uniform1f(fZoneTop, config.zoneTop);
    gl.uniform1f(fZoneMid, config.zoneMid);
    gl.uniform1f(fZoneBottom, config.zoneBottom);

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Pass 2: Restore default framebuffer & full viewport for crisp layered flame rendering
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, renderW, renderH);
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
    gl.bindTexture(gl.TEXTURE_2D, fieldTex);
    gl.uniform1i(uFieldTex, 1);

    const [pr, pg, pb] = hexToRgb01(config.primaryColor);
    const [or, og, ob] = hexToRgb01(config.outerColor);
    const [cr, cg, cb] = hexToRgb01(config.coreColor);
    const layerCode = config.layerMode === "behind" ? 1 : config.layerMode === "front" ? 2 : 0;

    gl.uniform1f(uTime, (now - startTime) * 0.001);
    gl.uniform1f(uAspect, aspect);
    gl.uniform1i(uLayerMode, layerCode);
    gl.uniform3f(uPrimaryColor, pr, pg, pb);
    gl.uniform3f(uOuterColor, or, og, ob);
    gl.uniform3f(uCoreColor, cr, cg, cb);
    gl.uniform1f(uIntensity, config.intensity);
    gl.uniform1f(uSpread, config.spread);
    gl.uniform1f(uFlameHeight, config.flameHeight);
    gl.uniform1f(uSharpness, config.sharpness);
    gl.uniform1f(uDetail, config.detail);
    gl.uniform1f(uSpeed, config.speed);
    gl.uniform1f(uRimGlow, config.rimGlow);
    gl.uniform1f(uEmbers, config.embers);
    gl.uniform1f(uOpacity, opacity);
    gl.uniform2f(uCharBounds, smoothBottomV, smoothTopV);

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
      gl.deleteFramebuffer(fieldFbo);
      gl.deleteTexture(fieldTex);
      gl.deleteProgram(fieldProg);
      gl.deleteProgram(flameProg);
      gl.deleteBuffer(quadBuf);
      gl.deleteTexture(live2dTex);
    },
  };
}
