import { Live2DCubismModel } from "live2d-renderer";
import { CubismFramework } from "live2d-renderer/build/framework/src/live2dcubismframework";
import { CubismModelSettingJson } from "live2d-renderer/build/framework/src/cubismmodelsettingjson";
import { CubismMoc } from "live2d-renderer/build/framework/src/model/cubismmoc";
import { ACubismMotion } from "live2d-renderer/build/framework/src/motion/acubismmotion";
import type { CubismCDI3Json, Live2DBuffers, Live2DModelOptions } from "live2d-renderer/build/renderer/types";

import type { Live2dModelInfo, Live2dUiState } from "../types";
import { modelFileUrl, stemOf } from "./link";

/**
 * Cubism 5 Core WASM 线性内存预分配字节数（128 MB → Core 内部预留 256 MB 线性堆）。
 * 同个 WebView 同时挂载舞台预览和动作编排两个 16MB 级模型、以及换肤/重载模型时，
 * 避免 WASM 运行时触发 memory.grow() 导致已存在模型的 TypedArray 视图集体 detach、人物彻底卡死。
 */
export const CUBISM_INITIAL_MEMORY_BYTES = 128 * 1024 * 1024;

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
  // VTube Studio 模型的动作/表情不写在 model3.json 里，这里按目录扫描结果注入；
  // 显式置 FadeInTime/FadeOutTime 为 0，避免 Cubism 1.0s 默认淡入淡出让短动作混合出半透明重影。
  const refs = (settings.FileReferences = settings.FileReferences ?? {});
  const motions: Record<string, { File: string; FadeInTime: number; FadeOutTime: number }[]> = {};
  for (const rel of info.motions) {
    motions[stemOf(rel)] = [{ File: rel, FadeInTime: 0, FadeOutTime: 0 }];
  }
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
      try {
        upstreamDestroy(destroyCubism);
      } catch {
        // 模型未完成加载时上游 model.release() 可能抛错
      }
      // 上游 destroy 只 release model 不释放 _moc 也不删 renderer，反复换肤会泄漏 16MB+ WASM 堆
      const internal = this as unknown as {
        _moc?: CubismMoc | null;
        deleteRenderer?: () => void;
      };
      if (internal._moc) {
        try {
          CubismMoc.delete(internal._moc);
        } catch {
          // 忽略已释放的 moc 句柄
        }
        internal._moc = null;
      }
      try {
        internal.deleteRenderer?.();
      } catch {
        // 忽略上下文已丢失时的 renderer 清理异常
      }
    };
  }

  public loadFramework = async (): Promise<void> => {
    CubismFramework.startUp({ logFunction: (msg: string) => console.log(msg), loggingLevel: 5 });
    CubismFramework.initialize(CUBISM_INITIAL_MEMORY_BYTES);
  };

  /**
   * 运行期热更新或新增单个动作文件，避免导出/保存动作时整套销毁重建 16MB 模型。
   */
  public upsertMotion = async (group: string, rel: string): Promise<boolean> => {
    if (!this.buffers || !group || !rel) return false;
    const rawUrl = this.source.fileUrl(rel);
    const cacheBustedUrl = `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}v=${Date.now()}`;
    const response = await fetch(cacheBustedUrl);
    if (!response.ok) return false;
    const buffer = await response.arrayBuffer();

    const groups = this.buffers.motionGroups;
    const existing = groups.find((entry) => entry.group === group);
    if (existing) {
      existing.motionData = { motionBuffers: [buffer], wavBuffer: existing.motionData.wavBuffer ?? null };
    } else {
      groups.push({ group, motionData: { motionBuffers: [buffer], wavBuffer: null } });
    }
    const motionId = `${group}_0`;
    if (!this.motionIds.includes(motionId)) {
      this.motionIds.push(motionId);
    }

    const prefix = `${group}_`;
    const cachedMotions = (
      this.motions as unknown as { _keyValues?: Array<{ first: string; second: ACubismMotion | null }> }
    )._keyValues;
    if (Array.isArray(cachedMotions)) {
      const motionsMap = this.motions as unknown as {
        setValue: (key: string, val: ACubismMotion | null) => void;
      };
      for (const entry of cachedMotions) {
        if (entry.first.startsWith(prefix) && entry.second !== null) {
          ACubismMotion.delete(entry.second);
          motionsMap.setValue(entry.first, null);
        }
      }
    }

    const settings = this.source.settings as Record<string, unknown> & {
      FileReferences?: { Motions?: Record<string, { File: string; FadeInTime: number; FadeOutTime: number }[]> };
    };
    const refs = (settings.FileReferences = settings.FileReferences ?? {});
    const motionsMap = (refs.Motions = refs.Motions ?? {});
    motionsMap[group] = [{ File: rel, FadeInTime: 0, FadeOutTime: 0 }];
    const settingsBytes = new TextEncoder().encode(JSON.stringify(settings));
    const settingsBuffer = settingsBytes.buffer.slice(
      settingsBytes.byteOffset,
      settingsBytes.byteOffset + settingsBytes.byteLength,
    ) as ArrayBuffer;
    this.settings = new CubismModelSettingJson(settingsBuffer, settingsBuffer.byteLength);
    return true;
  };

  /**
   * 运行期热更新或新增单个表情文件（.exp3.json），无需销毁重建整套模型。
   */
  public upsertExpression = async (name: string, rel: string): Promise<boolean> => {
    if (!this.buffers || !name || !rel) return false;
    const rawUrl = this.source.fileUrl(rel);
    const cacheBustedUrl = `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}v=${Date.now()}`;
    const response = await fetch(cacheBustedUrl);
    if (!response.ok) return false;
    const buffer = await response.arrayBuffer();
    const motion = this.loadExpression(buffer, buffer.byteLength, name);
    if (!motion) return false;

    const existingMotion = this.expressions.getValue(name) as ACubismMotion | null;
    if (existingMotion !== null && existingMotion !== undefined) {
      ACubismMotion.delete(existingMotion);
    }
    this.expressions.setValue(name, motion);

    const existingIdx = this.expressionIds.indexOf(name);
    if (existingIdx >= 0) {
      this.buffers.expressionBuffers[existingIdx] = buffer;
    } else {
      this.expressionIds.push(name);
      this.buffers.expressionBuffers.push(buffer);
    }

    const settings = this.source.settings as Record<string, unknown> & {
      FileReferences?: { Expressions?: { Name: string; File: string }[] };
    };
    const refs = (settings.FileReferences = settings.FileReferences ?? {});
    const exprs = (refs.Expressions = refs.Expressions ?? []);
    const item = exprs.find((entry) => entry.Name === name);
    if (item) {
      item.File = rel;
    } else {
      exprs.push({ Name: name, File: rel });
    }
    const settingsBytes = new TextEncoder().encode(JSON.stringify(settings));
    const settingsBuffer = settingsBytes.buffer.slice(
      settingsBytes.byteOffset,
      settingsBytes.byteOffset + settingsBytes.byteLength,
    ) as ArrayBuffer;
    this.settings = new CubismModelSettingJson(settingsBuffer, settingsBuffer.byteLength);
    return true;
  };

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

    // 加载 cdi3.json 显示信息（loadBuffers 被整段覆写后，上游 zip 分支里的 displayInfo 读取未执行）
    const refs = (settings as { FileReferences?: { DisplayInfo?: unknown } }).FileReferences;
    const displayInfoRel = typeof refs?.DisplayInfo === "string" ? refs.DisplayInfo : "";
    if (displayInfoRel) {
      try {
        const res = await fetch(fileUrl(displayInfoRel));
        if (res.ok) {
          this.displayInfo = (await res.json()) as CubismCDI3Json;
        }
      } catch {
        // 缺失或非法 cdi3.json 时退回 Part ID，不影响模型加载
      }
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

/**
 * 解析 physics3.json 中单输入→单输出的代理物理通道（例如 VTube 模型常见的 AngleX -> ParamAngleX）。
 * 当动作曲线直接写到输出端（ParamAngleX）时，physics.evaluate() 若从零值 AngleX 演算会把动作盖回 0。
 */
export function parseSingleInputPhysicsProxies(
  physicsBuffer: ArrayBuffer | null | undefined,
): Map<string, string> {
  const proxies = new Map<string, string>();
  if (!physicsBuffer || physicsBuffer.byteLength === 0) return proxies;
  try {
    const json = JSON.parse(new TextDecoder().decode(physicsBuffer)) as {
      PhysicsSettings?: Array<{
        Input?: Array<{ Source?: { Id?: string } }>;
        Output?: Array<{ Destination?: { Id?: string } }>;
      }>;
    };
    for (const setting of json.PhysicsSettings ?? []) {
      if (setting.Input?.length !== 1 || setting.Output?.length !== 1) continue;
      const srcId = setting.Input[0]?.Source?.Id;
      const destId = setting.Output[0]?.Destination?.Id;
      if (srcId && destId && srcId !== destId) {
        proxies.set(destId, srcId);
      }
    }
  } catch {
    // 非法物理 JSON 时静默退回空表，不阻塞渲染
  }
  return proxies;
}

/**
 * 安装 Live2D 帧级保护钩子：
 * 1. 若有正在播放的动作曲线，在 physics.evaluate() 前把主控值同步到单输入物理代理并记录快照，
 *    physics.evaluate() 之后恢复被保护的参数，避免 VTube 物理把舞蹈/自定义动作直接盖零；
 * 2. 在 physics/pose 之后、cubismModel.update() 之前注入 AI 拟人微表情与口型，保证表情与口型同样不被物理覆盖。
 */
export function installLive2dFrameHooks(
  model: AvatarLive2DModel,
  getProtectedParams: () => ReadonlySet<string>,
  onBeforeModelUpdate: () => void,
): void {
  const runtime = model as unknown as {
    physics?: { evaluate: (m: unknown, dt: number) => void } | null;
    buffers?: { physicsBuffer?: ArrayBuffer | null } | null;
    parameters?: {
      ids: ArrayLike<string>;
      values: Float32Array | number[];
      defaultValues: Float32Array | number[];
    };
    model?: { update: () => void } | null;
  };
  if (runtime.physics) {
    const proxySources = parseSingleInputPhysicsProxies(runtime.buffers?.physicsBuffer);
    const basePhysicsEvaluate = runtime.physics.evaluate.bind(runtime.physics);
    runtime.physics.evaluate = (cubismModel, deltaTimeSeconds) => {
      const protectedIds = getProtectedParams();
      const params = runtime.parameters;
      if (protectedIds.size > 0 && params) {
        const snapshot: Array<{ index: number; value: number }> = [];
        for (const id of protectedIds) {
          const idx = Array.prototype.indexOf.call(params.ids, id);
          if (idx < 0) continue;
          const val = params.values[idx];
          snapshot.push({ index: idx, value: val });
          const srcId = proxySources.get(id);
          if (srcId && !protectedIds.has(srcId)) {
            const srcIdx = Array.prototype.indexOf.call(params.ids, srcId);
            if (srcIdx >= 0 && Math.abs(params.values[srcIdx] - params.defaultValues[srcIdx]) < 1e-4) {
              params.values[srcIdx] = val;
            }
          }
        }
        basePhysicsEvaluate(cubismModel, deltaTimeSeconds);
        for (const item of snapshot) {
          params.values[item.index] = item.value;
        }
      } else {
        basePhysicsEvaluate(cubismModel, deltaTimeSeconds);
      }
    };
  }
  if (runtime.model) {
    const cubismModel = runtime.model;
    const baseModelUpdate = cubismModel.update.bind(cubismModel);
    cubismModel.update = () => {
      onBeforeModelUpdate();
      baseModelUpdate();
    };
  }
}

type RuntimeModelAccess = {
  parameters?: {
    ids?: ArrayLike<string>;
    minimumValues?: ArrayLike<number>;
    defaultValues?: ArrayLike<number>;
    values?: Float32Array | number[];
    count?: number;
  };
  model?: {
    getModel?: () => { parameters?: RuntimeModelAccess["parameters"] };
    setParameterValueByIndex?: (index: number, value: number) => void;
    saveParameters?: () => void;
    update?: () => void;
  };
  motionManager?: { stopAllMotions?: () => void };
  expressionManager?: {
    stopAllMotions?: () => void;
    _expressionParameterValues?: { clear?: () => void };
    _fadeWeights?: { clear?: () => void };
  };
  resetParameters?: () => void;
  resetPartOpacities?: () => void;
};

/**
 * 重置 VTube 热键挂件参数（黑脸/脸红/眼镜等 key* 参数默认关闭取 minimumValue）。
 */
export function resetHotkeyParams(model: AvatarLive2DModel): void {
  const runtime = model as unknown as RuntimeModelAccess;
  const params = runtime.parameters ?? runtime.model?.getModel?.()?.parameters;
  if (!params?.ids) return;
  const count = params.count ?? params.ids.length;
  for (let i = 0; i < count; i += 1) {
    const id = params.ids[i];
    if (/^key\d*$/i.test(id)) {
      model.setParameterRaw(id, params.minimumValues?.[i] ?? 0);
    }
  }
}

/**
 * 将指定参数恢复到干净基线（key* 回到 minimumValue，其余回到 defaultValue）并写入快照。
 */
export function resetModelParametersToBaseline(
  model: AvatarLive2DModel,
  ids: Iterable<string>,
): void {
  const runtime = model as unknown as RuntimeModelAccess;
  const params = runtime.parameters ?? runtime.model?.getModel?.()?.parameters;
  if (!params?.ids) return;
  for (const id of ids) {
    const index = Array.prototype.indexOf.call(params.ids, id);
    if (index < 0) continue;
    const baseline = /^key\d*$/i.test(id)
      ? (params.minimumValues?.[index] ?? 0)
      : (params.defaultValues?.[index] ?? 0);
    if (runtime.model?.setParameterValueByIndex) {
      runtime.model.setParameterValueByIndex(index, baseline);
    } else if (params.values) {
      params.values[index] = baseline;
    }
  }
  runtime.model?.saveParameters?.();
}

/**
 * 一键初始化 Live2D 人物姿态与图层：停止所有动作与表情、恢复默认参数与部件透明度并关掉热键挂件。
 */
export function resetLive2dModelPose(model: AvatarLive2DModel): void {
  const runtime = model as unknown as RuntimeModelAccess;
  runtime.motionManager?.stopAllMotions?.();
  runtime.expressionManager?.stopAllMotions?.();
  runtime.expressionManager?._expressionParameterValues?.clear?.();
  runtime.expressionManager?._fadeWeights?.clear?.();
  runtime.resetParameters?.();
  resetHotkeyParams(model);
  runtime.resetPartOpacities?.();
  runtime.model?.saveParameters?.();
  runtime.model?.update?.();
}

const afterDrawHooks = new WeakMap<AvatarLive2DModel, Set<() => void>>();

/**
 * 订阅 Live2D 单帧渲染完成后的回调：在 webGLRenderer.draw() 结束、绘图缓冲仍保留本帧像素时同步触发，
 * 避免独立 RAF 读到被清空的 WebGL 画布或滞后一帧。
 */
export function onAfterLive2dDraw(
  model: AvatarLive2DModel,
  callback: () => void,
): () => void {
  let listeners = afterDrawHooks.get(model);
  if (!listeners) {
    listeners = new Set();
    afterDrawHooks.set(model, listeners);
    const renderer = model.webGLRenderer as unknown as { draw?: () => void } | null;
    if (renderer?.draw) {
      const baseDraw = renderer.draw.bind(renderer);
      const currentListeners = listeners;
      renderer.draw = () => {
        baseDraw();
        for (const fn of currentListeners) {
          try {
            fn();
          } catch {
            // 单个后处理钩子异常不应中断 Live2D 主渲染循环
          }
        }
      };
    }
  }
  listeners.add(callback);
  return () => {
    listeners?.delete(callback);
  };
}
