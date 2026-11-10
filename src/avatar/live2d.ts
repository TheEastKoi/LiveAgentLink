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

  constructor(canvas: HTMLCanvasElement, options: Live2DModelOptions, source: AvatarModelSource) {
    super(canvas, options);
    this.source = source;
  }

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
      const name = getFileName();
      if (!name) return null;
      try {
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
      const response = await fetch(fileUrl(this.settings.getTextureFileName(i)));
      if (!response.ok) {
        throw new Error(`模型贴图读取失败（HTTP ${response.status}）`);
      }
      const image = new Image();
      image.src = URL.createObjectURL(await response.blob());
      await image.decode();
      URL.revokeObjectURL(image.src);
      textureImages.push(image);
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

/** 高精度遮罩：不把遮罩画进缓冲的经典路径会让口腔/额头等裁剪全部失效（见 docs/live2d修复.md） */
export function enableHighPrecisionMask(model: AvatarLive2DModel): void {
  const renderer = model.getRenderer() as { useHighPrecisionMask?: (high: boolean) => void } | null;
  renderer?.useHighPrecisionMask?.(true);
}

/** 模型画布逻辑宽高比（canvasinfo），用于按窗口尺寸适配缩放 */
export function modelAspect(model: AvatarLive2DModel): number {
  const canvasinfo = (model.model as unknown as { getModel?: () => { canvasinfo: { CanvasWidth: number; CanvasHeight: number } } })
    .getModel?.().canvasinfo;
  if (!canvasinfo || !canvasinfo.CanvasHeight) return 0.5;
  return canvasinfo.CanvasWidth / canvasinfo.CanvasHeight;
}
