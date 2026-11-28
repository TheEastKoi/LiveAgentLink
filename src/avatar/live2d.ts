import { Live2DCubismModel } from "live2d-renderer";
import { CubismModelSettingJson } from "live2d-renderer/build/framework/src/cubismmodelsettingjson";
import type { Live2DBuffers, Live2DModelOptions } from "live2d-renderer/build/renderer/types";

import type { Live2dModelInfo, Live2dUiState } from "../types";
import { modelFileUrl, stemOf } from "./link";

/**
 * 模型加载清单：
 * - settings 是注入 Motions/Expressions 之后的 model3.json（VTube 模型不把这些写进 model3.json）；
 * - fileUrl 把模型目录内相对路径映射到本机桥接地址（带 CORS，供 fetch/WebGL 贴图）。
 */
export interface AvatarModelSource {
  settings: Record<string, unknown>;
  fileUrl: (rel: string) => string;
  /** 可选的预览贴图最长边；不设置时保持直播窗口原始画质。 */
  textureMaxDimension?: number;
}

/**
 * 按目录扫描结果准备加载清单：拉取 model3.json，注入动作/表情引用。
 */
export async function prepareModelSource(
  state: Live2dUiState,
  info: Live2dModelInfo,
): Promise<AvatarModelSource> {
  const fileUrl = (rel: string) => modelFileUrl(state, info, rel);
  const response = await fetch(fileUrl(info.modelFile));
  if (!response.ok) {
    throw new Error(`模型描述文件读取失败（HTTP ${response.status}）`);
  }
  const settings = (await response.json()) as Record<string, unknown> & {
    FileReferences?: Record<string, unknown>;
  };
  // VTube Studio 模型的动作/表情不写在 model3.json 里，这里按目录扫描结果注入
  const refs = (settings.FileReferences = settings.FileReferences ?? {});
  const motions: Record<string, { File: string }[]> = {};
  for (const rel of info.motions) motions[stemOf(rel)] = [{ File: rel }];
  refs.Motions = motions;
  refs.Expressions = info.expressions.map((rel) => ({ Name: stemOf(rel), File: rel }));
  return { settings, fileUrl };
}

/**
 * 皮套窗口的 Live2D 模型：覆写文件加载，全部走桥接 URL。
 *
 * 上游 loadBuffers 用 path.join 拼相对路径，会把绝对 http URL 的协议斜杠吃掉，
 * 而且无法注入扫描到的动作/表情，所以这里整段重写（逻辑对齐上游非 zip 分支）。
 */
export class AvatarLive2DModel extends Live2DCubismModel {
  private readonly source: AvatarModelSource;
  private animationFrame = 0;
  private animationActive = false;

  constructor(canvas: HTMLCanvasElement, options: Live2DModelOptions, source: AvatarModelSource) {
    super(canvas, options);
    this.source = source;
    const upstreamDestroy = this.destroy.bind(this);
    this.destroy = (destroyCubism = false) => {
      this.setAnimationActive(false);
      upstreamDestroy(destroyCubism);
    };
  }

  /**
   * 上游循环只检查一次 autoAnimate，已注册的 RAF 在后台仍会一直运行；
   * 每次恢复还会新增一条循环。这里保存真实句柄，确保可取消且同实例最多一条。
   */
  public animationLoop = (): void => {
    const internal = this as unknown as { autoAnimate: boolean };
    if (!internal.autoAnimate) {
      this.animationActive = false;
      this.update();
      return;
    }
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationActive = true;
    const loop = () => {
      if (!this.animationActive) {
        this.animationFrame = 0;
        return;
      }
      this.update();
      this.animationFrame = window.requestAnimationFrame(loop);
    };
    loop();
  };

  public setAnimationActive(active: boolean): void {
    const internal = this as unknown as { autoAnimate: boolean };
    internal.autoAnimate = active;
    if (active) {
      if (!this.animationActive) this.animationLoop();
      return;
    }
    this.animationActive = false;
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
  }

  /**
   * 直接写模型参数，不触发 core 的 update。
   *
   * 上游 `setParameter()` 内部会调用 `this.model.update()`；而 acting 注入依赖包装
   * `cubismModel.update`，一旦走 `setParameter()` 就会递归回调包装层，帧循环直接爆栈。
   * 这里只做参数写入，由外层统一提交一帧。
   */
  public setParameterRaw = (parameter: string, value: number): void => {
    const parameters = (this as unknown as { parameters?: { ids: string[] } }).parameters;
    const core = this.model as unknown as {
      setParameterValueByIndex?: (index: number, value: number) => void;
    };
    const index = parameters?.ids.indexOf(parameter) ?? -1;
    if (index >= 0) core.setParameterValueByIndex?.(index, value);
  };

  public loadBuffers = async (): Promise<Live2DBuffers> => {
    const { settings, fileUrl } = this.source;
    const settingsBytes = new TextEncoder().encode(JSON.stringify(settings));
    const settingsBuffer = settingsBytes.buffer.slice(
      settingsBytes.byteOffset,
      settingsBytes.byteOffset + settingsBytes.byteLength,
    ) as ArrayBuffer;
    this.settings = new CubismModelSettingJson(settingsBuffer, settingsBuffer.byteLength);

    const fetchBuffer = async (rel: string): Promise<ArrayBuffer> => {
      const response = await fetch(fileUrl(rel));
      if (!response.ok) throw new Error(`模型文件 ${rel} 读取失败（HTTP ${response.status}）`);
      return response.arrayBuffer();
    };
    const fetchOptional = async (getFileName: () => string): Promise<ArrayBuffer | null> => {
      try {
        // 部分模型没有 Pose/UserData；上游 getter 在字段缺失时也可能直接抛错。
        const name = getFileName();
        if (!name) return null;
        return await fetchBuffer(name);
      } catch {
        return null;
      }
    };

    const modelBuffer = await fetchBuffer(this.settings.getModelFileName());
    this.size = modelBuffer.byteLength;

    const physicsBuffer = await fetchOptional(() => this.settings.getPhysicsFileName());
    const poseBuffer = await fetchOptional(() => this.settings.getPoseFileName());
    const userDataBuffer = await fetchOptional(() => this.settings.getUserDataFile());

    const expressionBuffers: ArrayBuffer[] = [];
    this.expressionIds.length = 0;
    for (let i = 0; i < this.settings.getExpressionCount(); i += 1) {
      const file = this.settings.getExpressionFileName(i);
      expressionBuffers.push(await fetchBuffer(file));
      // 用表情名（文件名去后缀）做 key，与主窗口触发逻辑一致；模型未命名时退回文件路径
      this.expressionIds.push(this.settings.getExpressionName(i) || file);
    }

    const motionGroups: Live2DBuffers["motionGroups"] = [];
    this.motionIds.length = 0;
    for (let i = 0; i < this.settings.getMotionGroupCount(); i += 1) {
      const group = this.settings.getMotionGroupName(i);
      const motionBuffers: ArrayBuffer[] = [];
      for (let j = 0; j < this.settings.getMotionCount(group); j += 1) {
        motionBuffers.push(await fetchBuffer(this.settings.getMotionFileName(group, j)));
      }
      motionGroups.push({ group, motionData: { motionBuffers, wavBuffer: null } });
      for (let j = 0; j < motionBuffers.length; j += 1) {
        this.motionIds.push(`${group}_${j}`);
      }
    }

    const textureImages: HTMLImageElement[] = [];
    for (let i = 0; i < this.settings.getTextureCount(); i += 1) {
      const rel = this.settings.getTextureFileName(i);
      const response = await fetch(fileUrl(rel));
      if (!response.ok) {
        throw new Error(`模型贴图 ${rel} 读取失败（HTTP ${response.status}）`);
      }
      textureImages.push(await decodeTextureImage(await response.blob(), rel, this.source.textureMaxDimension));
    }

    this.buffers = {
      modelBuffer,
      expressionBuffers,
      physicsBuffer,
      poseBuffer,
      userDataBuffer,
      motionGroups,
      textureImages,
    };
    return this.buffers;
  };
}

/**
 * 解码单张贴图，多路径兜底：
 * 1. `<img>.decode()` 常规路径；
 * 2. `createImageBitmap` —— Chromium 里它走独立的 GPU 进程解码管线，很多 `<img>` 解码失败的环境它能成功；
 * 3. 逐次减半尺寸再 createImageBitmap —— 部分 WebView2 环境无法按原尺寸分配超大贴图（如 8192×8192），
 *    半尺寸通常能过；贴图坐标是归一化 UV，缩小后模型照常渲染，只是略糊。
 * 返回类型保持 HTMLImageElement 以兼容上游 buffers 类型，实际可能是 ImageBitmap（texImage2D 均接受）。
 */
async function decodeTextureImage(
  blob: Blob,
  rel: string,
  maxDimension?: number,
): Promise<HTMLImageElement> {
  const attempts: string[] = [];
  const pngSize = (() => {
    // PNG 头固定布局：16-19 宽、20-23 高（大端）
    try {
      return blob.slice(0, 24).arrayBuffer().then((buffer) => {
        const view = new DataView(buffer);
        return view.byteLength >= 24 && view.getUint32(0) === 0x89504e47
          ? { width: view.getUint32(16), height: view.getUint32(20) }
          : null;
      });
    } catch {
      return Promise.resolve(null);
    }
  })();
  const size = await pngSize;

  // 编排预览不需要把 8192×8192 原图完整驻留内存；按最长边等比解码，UV 和图层关系不变。
  if (maxDimension && size && Math.max(size.width, size.height) > maxDimension) {
    const scale = maxDimension / Math.max(size.width, size.height);
    try {
      const bitmap = await createImageBitmap(blob, {
        resizeWidth: Math.max(1, Math.round(size.width * scale)),
        resizeHeight: Math.max(1, Math.round(size.height * scale)),
        resizeQuality: "high",
        premultiplyAlpha: "premultiply",
      });
      console.warn(`[live2d] 预览贴图 ${rel} 已缩至 ${bitmap.width}×${bitmap.height}`);
      return bitmap as unknown as HTMLImageElement;
    } catch (error) {
      attempts.push(`预览缩图: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  try {
    const image = new Image();
    image.src = URL.createObjectURL(blob);
    await image.decode();
    URL.revokeObjectURL(image.src);
    return image;
  } catch (error) {
    attempts.push(`img.decode: ${error instanceof Error ? error.message : String(error)}`);
  }

  // 注意：Live2D 模型是预乘 alpha 渲染（UNPACK_PREMULTIPLY_ALPHA_WEBGL 对 ImageBitmap 源不生效，
  // 预乘必须在解码时做进去），否则半透明辉光材质（尾巴等）颜色失真
  try {
    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "premultiply" });
    console.warn(`[live2d] 贴图 ${rel} 经 createImageBitmap 兜底解码`);
    return bitmap as unknown as HTMLImageElement;
  } catch (error) {
    attempts.push(`createImageBitmap: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (size) {
    for (let scale = 2; scale <= 16; scale *= 2) {
      try {
        const bitmap = await createImageBitmap(blob, {
          resizeWidth: Math.max(1, Math.round(size.width / scale)),
          resizeHeight: Math.max(1, Math.round(size.height / scale)),
          resizeQuality: "high",
          premultiplyAlpha: "premultiply",
        });
        console.warn(`[live2d] 贴图 ${rel} 已按 1/${scale} 尺寸解码（原 ${size.width}×${size.height}）`);
        return bitmap as unknown as HTMLImageElement;
      } catch {
        // 继续缩小
      }
    }
  }
  throw new Error(`模型贴图 ${rel} 解码失败（${attempts.join("；")}）`);
}

/** 高精度遮罩：不把遮罩画进缓冲的经典路径会让口腔/额头等裁剪全部失效（见 docs/live2d修复.md） */
export function enableHighPrecisionMask(model: AvatarLive2DModel): void {
  const renderer = model.getRenderer() as { useHighPrecisionMask?: (high: boolean) => void } | null;
  renderer?.useHighPrecisionMask?.(true);
}

/**
 * 把模型渲染循环限制到指定帧率。
 * 上游 animationLoop 用 requestAnimationFrame 递归，240Hz 屏幕上等于 240fps；
 * 一个 Live2D 窗口就能吃满一个 CPU 核（实测 96%+）。Live2D 的呼吸/眨眼在 30fps 下观感几乎无差别。
 */
export function limitFrameRate(model: AvatarLive2DModel, fps: number): void {
  const frameMs = 1000 / fps;
  let lastFrame = 0;
  const base = model.update.bind(model);
  // 暴露未节流的原始 update：centerModel 的像素扫描等场景必须先拿到最新一帧，
  // 否则限帧窗口内 update 空转，扫到空白/旧画布会让角色定位瞬移
  (model as unknown as { unthrottledUpdate: () => void }).unthrottledUpdate = base;
  model.update = () => {
    const now = performance.now();
    if (now - lastFrame < frameMs) return;
    lastFrame = now;
    base();
  };
}

/** 立即渲染一帧（绕过限帧节流），供定位/扫描等需要最新画面的场景使用 */
export function renderNow(model: AvatarLive2DModel): void {
  (model as unknown as { unthrottledUpdate?: () => void }).unthrottledUpdate?.();
}

/** 暂停/恢复渲染循环（窗口隐藏、预览不可见时用，避免后台空烧 CPU） */
export function setAnimating(model: AvatarLive2DModel, animating: boolean): void {
  if (animating) {
    model.lastFrame = performance.now();
  }
  model.setAnimationActive(animating);
}

/** 模型画布逻辑宽高比（canvasinfo），用于按窗口尺寸适配缩放 */
export function modelAspect(model: AvatarLive2DModel): number {
  const canvasinfo = (model.model as unknown as { getModel?: () => { canvasinfo: { CanvasWidth: number; CanvasHeight: number } } })
    .getModel?.().canvasinfo;
  if (!canvasinfo || !canvasinfo.CanvasHeight) return 0.5;
  return canvasinfo.CanvasWidth / canvasinfo.CanvasHeight;
}

/**
 * 保住高分后援：上游 resize() 在 keepAspect=false（默认）时会把画布重置回 CSS 像素，
 * 与 fitModel 按 devicePixelRatio 放大的后援冲突——每帧尺寸拉锯会把角色位置按 dpr 倍率拉偏。
 * 这里包一层：临时降回 CSS 尺寸执行原逻辑（逻辑可视区只依赖宽高比，两种尺寸结果一致），
 * 再恢复设备像素尺寸。
 */
export function preserveHiDpiBacking(model: AvatarLive2DModel): void {
  const canvas = model.canvas;
  const original = model.resize.bind(model);
  model.resize = () => {
    const dw = canvas.width;
    const dh = canvas.height;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (cw > 0 && ch > 0 && (dw !== cw || dh !== ch)) {
      canvas.width = cw;
      canvas.height = ch;
      original();
      canvas.width = dw;
      canvas.height = dh;
    } else {
      original();
    }
  };
}
