import { parseHexRgb, rgbToCbCr } from "./alignment";
import type { DanceChromaConfig } from "./types";

const VERTEX_SHADER = `
attribute vec2 a_pos;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D u_texture;
uniform vec3 u_keyRgb;
uniform vec2 u_keyCbCr;
uniform float u_keySat;
uniform float u_similarity;
uniform float u_smoothness;
uniform float u_spill;
varying vec2 v_uv;

vec2 toCbCr(vec3 c) {
  float cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b + 0.5;
  float cr = 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b + 0.5;
  return vec2(cb, cr);
}

void main() {
  vec4 tex = texture2D(u_texture, v_uv);
  float dist = 0.0;
  if (u_keySat >= 0.06) {
    dist = distance(toCbCr(tex.rgb), u_keyCbCr);
  } else {
    dist = distance(tex.rgb, u_keyRgb) / 1.7320508;
  }

  float alpha = smoothstep(u_similarity, u_similarity + max(0.005, u_smoothness), dist);
  vec3 color = tex.rgb;

  if (u_keySat >= 0.06 && u_spill > 0.0) {
    float keyDom = 0.0;
    if (u_keyRgb.g >= u_keyRgb.b && u_keyRgb.g >= u_keyRgb.r) {
      float avg = 0.5 * (color.r + color.b);
      keyDom = max(0.0, color.g - avg);
      color.g -= keyDom * u_spill;
    } else if (u_keyRgb.b >= u_keyRgb.g && u_keyRgb.b >= u_keyRgb.r) {
      float avg = 0.5 * (color.r + color.g);
      keyDom = max(0.0, color.b - avg);
      color.b -= keyDom * u_spill;
    }
    // 对半透明边缘进一步柔和压抑幕布染色
    float luma = dot(color, vec3(0.299, 0.587, 0.114));
    float spillFactor = (1.0 - alpha) * u_spill * 0.55;
    color = mix(color, vec3(luma), spillFactor);
  }

  gl_FragColor = vec4(color * alpha, alpha);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("无法创建 WebGL 着色器");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const msg = gl.getShaderInfoLog(shader) || "shader compile failed";
    gl.deleteShader(shader);
    throw new Error(msg);
  }
  return shader;
}

/** 轻量级 WebGL 实时色度抠像渲染器：支持绿幕/蓝幕/白底与边缘去溢色，透明直出。 */
export class ChromaVideoRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private buffer: WebGLBuffer | null = null;
  private uKeyRgb: WebGLUniformLocation | null = null;
  private uKeyCbCr: WebGLUniformLocation | null = null;
  private uKeySat: WebGLUniformLocation | null = null;
  private uSimilarity: WebGLUniformLocation | null = null;
  private uSmoothness: WebGLUniformLocation | null = null;
  private uSpill: WebGLUniformLocation | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.initGl();
  }

  private initGl(): void {
    const gl = this.canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) return;

    try {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
      const program = gl.createProgram();
      if (!program) return;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return;
      }

      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([
          -1, -1, 0, 1,
          1, -1, 1, 1,
          -1, 1, 0, 0,
          1, 1, 1, 0,
        ]),
        gl.STATIC_DRAW,
      );

      gl.useProgram(program);
      const posLoc = gl.getAttribLocation(program, "a_pos");
      const uvLoc = gl.getAttribLocation(program, "a_uv");
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(uvLoc);
      gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);

      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      this.gl = gl;
      this.program = program;
      this.texture = texture;
      this.buffer = buffer;
      this.uKeyRgb = gl.getUniformLocation(program, "u_keyRgb");
      this.uKeyCbCr = gl.getUniformLocation(program, "u_keyCbCr");
      this.uKeySat = gl.getUniformLocation(program, "u_keySat");
      this.uSimilarity = gl.getUniformLocation(program, "u_similarity");
      this.uSmoothness = gl.getUniformLocation(program, "u_smoothness");
      this.uSpill = gl.getUniformLocation(program, "u_spill");
    } catch {
      this.dispose();
    }
  }

  renderFrame(video: HTMLVideoElement, chroma: DanceChromaConfig): boolean {
    if (!this.gl || !this.program || !this.texture) return false;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
    const gl = this.gl;

    if (this.canvas.width !== video.videoWidth || this.canvas.height !== video.videoHeight) {
      this.canvas.width = video.videoWidth;
      this.canvas.height = video.videoHeight;
    }

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    const [r, g, b] = parseHexRgb(chroma.color);
    const [cb, cr] = rgbToCbCr(r, g, b);
    const sat = Math.hypot(cb - 0.5, cr - 0.5);

    gl.uniform3f(this.uKeyRgb, r / 255, g / 255, b / 255);
    gl.uniform2f(this.uKeyCbCr, cb, cr);
    gl.uniform1f(this.uKeySat, sat);
    gl.uniform1f(this.uSimilarity, chroma.similarity);
    gl.uniform1f(this.uSmoothness, chroma.smoothness);
    gl.uniform1f(this.uSpill, chroma.spill);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      return false;
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }

  dispose(): void {
    const gl = this.gl;
    if (gl) {
      if (this.texture) gl.deleteTexture(this.texture);
      if (this.buffer) gl.deleteBuffer(this.buffer);
      if (this.program) gl.deleteProgram(this.program);
    }
    this.gl = null;
    this.program = null;
    this.texture = null;
    this.buffer = null;
  }
}
