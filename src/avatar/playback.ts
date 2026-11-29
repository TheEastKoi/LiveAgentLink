import { resetLive2dModelPose, resetModelParametersToBaseline, type AvatarLive2DModel } from "./live2d";

/**
 * 表情/动作播放控制器（皮套窗口与装扮台预览共用）。
 *
 * 动作：点了只播一遍、停在结束帧看效果，不做任何自动切回/还原——
 * 模型动作全是 Loop=true，完成回调永不触发，按时长调度停止。
 *
 * 表情：手动检查点了就常驻；autoRevert（直播互动触发）几秒后平滑淡回默认表情，
 * 用 fadeIn 过渡代替硬切，避免恢复时表情瞬间跳变显得僵硬。
 */

/** 互动触发的表情自动恢复默认的延迟（毫秒） */
export const EXPRESSION_REVERT_MS = 4000;

/** 恢复默认表情时的淡入时长（毫秒）：权重 0→1 渐变，不生硬 */
const EXPRESSION_FADE_IN_MS = 700;

/** 动作时长读不到时的兜底（毫秒） */
const MOTION_FALLBACK_MS = 2000;

/**
 * 停止兜底缓冲（毫秒）：CubismMotion 默认 _isLoop = false 会在时长结束时触发 onEndMotion；
 * 这里在 durationMs 之后延迟一点作为兜底，不再提前 80ms 截断尾帧，并在结束时落定末帧参数。
 */
const MOTION_END_SAFETY_MS = 150;

/** 默认表情候选名（按优先级取模型里存在的第一个） */
const DEFAULT_EXPRESSIONS = ["默认体型", "通常", "正常", "标准", "Normal", "Default", "neutral"];

function stopAllExpressions(model: AvatarLive2DModel): void {
  const manager = model.expressionManager as unknown as { stopAllMotions?: () => void } | null;
  manager?.stopAllMotions?.();
}

interface MotionMeta {
  /** Meta.Duration × 1000（动作播一遍的时长） */
  durationMs: number;
  /** motion3 曲线控制的参数 id（用于保护当前动作不被 physics3 覆盖） */
  curveIds: string[];
  /** Parameter 曲线末尾键值，动作结束后落定到精确末帧 */
  endValues: Array<{ id: string; value: number }>;
}

const EMPTY_ACTIVE_PARAMS: ReadonlySet<string> = new Set();

/** 每个模型解析一次的动作元信息缓存（buffers 在模型生命周期内不变） */
const motionMetaCache = new WeakMap<AvatarLive2DModel, Map<string, MotionMeta | null>>();

/** 从 motion3.json 原始字节里读时长与控制的参数清单；解析失败返回 null（走兜底时长） */
function motionMeta(model: AvatarLive2DModel, group: string): MotionMeta | null {
  let cache = motionMetaCache.get(model);
  if (!cache) {
    cache = new Map<string, MotionMeta | null>();
    motionMetaCache.set(model, cache);
  }
  if (cache.has(group)) return cache.get(group) ?? null;
  const entry = model.buffers.motionGroups.find((item) => item.group === group);
  const buffer = entry?.motionData.motionBuffers[0];
  let meta: MotionMeta | null = null;
  if (buffer) {
    try {
      const json = JSON.parse(new TextDecoder().decode(buffer)) as {
        Meta?: { Duration?: number };
        Curves?: { Target?: string; Id?: string; Segments?: unknown[] }[];
      };
      const duration = typeof json.Meta?.Duration === "number" ? json.Meta.Duration : 0;
      const curveIds = Array.isArray(json.Curves)
        ? json.Curves.map((c) => c?.Id).filter((id): id is string => typeof id === "string" && id.length > 0)
        : [];
      const endValues: Array<{ id: string; value: number }> = [];
      if (Array.isArray(json.Curves)) {
        for (const curve of json.Curves) {
          if (curve?.Target && curve.Target !== "Parameter") continue;
          const id = curve?.Id;
          const segments = curve?.Segments;
          if (typeof id !== "string" || !id || !Array.isArray(segments) || segments.length < 2) continue;
          const last = segments[segments.length - 1];
          if (typeof last === "number" && Number.isFinite(last)) {
            endValues.push({ id, value: last });
          }
        }
      }
      meta = { durationMs: Math.max(200, Math.round(duration * 1000)), curveIds, endValues };
    } catch {
      meta = null;
    }
  }
  cache.set(group, meta);
  return meta;
}

export class AvatarPlayback {
  private expressionTimer = 0;
  private motionTimer = 0;
  /** 自增令牌：模型重载/新动作触发后，过期的计时器不再生效 */
  private motionToken = 0;
  /** 当前表情的结束通知：被打断/重载时立即触发，避免上游表演回执超时兜底 */
  private expressionEndNotify: (() => void) | null = null;
  /** 当前动作的结束通知：被打断/重载时立即触发，避免上游表演回执只能靠超时兜底 */
  private motionEndNotify: (() => void) | null = null;
  /** 当前正在播放的动作控制的参数 id 集合 */
  private activeMotionCurves = new Set<string>();
  /** 本次模型会话里被动作写入过、需要在切换不相干动作时清理回基线的参数 id 集合 */
  private dirtyMotionParams = new Set<string>();

  constructor(private readonly getModel: () => AvatarLive2DModel | null) {}

  /** 当前正在播放的动作所控制的参数 id（动作未在播放时为空集） */
  activeMotionParams(model?: AvatarLive2DModel | null): ReadonlySet<string> {
    const current = model ?? this.getModel();
    if (!this.activeMotionCurves.size || !current || current.motionManager.isFinished()) {
      return EMPTY_ACTIVE_PARAMS;
    }
    return this.activeMotionCurves;
  }

  /** 模型重载/销毁时调用：清掉挂起的恢复计时，避免作用到新模型 */
  clear(): void {
    this.motionToken += 1;
    this.activeMotionCurves.clear();
    this.dirtyMotionParams.clear();
    this.expressionEndNotify?.();
    this.expressionEndNotify = null;
    this.motionEndNotify?.();
    this.motionEndNotify = null;
    window.clearTimeout(this.expressionTimer);
    window.clearTimeout(this.motionTimer);
  }

  /** 一键初始化人物：清空表情与动作、还原所有参数与部件透明度，并按需重新进入待机动作 */
  async resetAll(idleGroup?: string): Promise<void> {
    this.clear();
    const model = this.getModel();
    if (!model) return;
    resetLive2dModelPose(model);
    if (idleGroup) {
      try {
        await model.startMotion(idleGroup, 0, 1);
      } catch {
        // 待机动作启动失败时保持已复位的中立姿态
      }
    }
  }

  /** 动作文件新增/覆盖后失效对应元信息缓存，确保下次播放读取最新时长与曲线清单 */
  invalidateMotion(group: string, model?: AvatarLive2DModel | null): void {
    const current = model ?? this.getModel();
    if (!current || !group) return;
    motionMetaCache.get(current)?.delete(group);
  }

  /**
   * 播放表情；空名 = 重置表情。
   * autoRevert=false（默认，手动检查）：常驻不还原；
   * autoRevert=true（直播互动触发）：几秒后平滑淡回默认表情。
   * onEnded：淡回完成后回调（统一回复队列的表演结束回执）。
   */
  applyExpression(name: string, autoRevert = false, onEnded?: () => void): void {
    window.clearTimeout(this.expressionTimer);
    this.expressionEndNotify?.();
    this.expressionEndNotify = null;
    const model = this.getModel();
    if (!model) {
      onEnded?.();
      return;
    }
    if (!name) {
      stopAllExpressions(model);
      onEnded?.();
      return;
    }
    model.setExpression(name);
    if (!autoRevert) {
      onEnded?.();
      return;
    }
    let ended = false;
    const fireEnded = () => {
      if (ended) return;
      ended = true;
      if (this.expressionEndNotify === fireEnded) this.expressionEndNotify = null;
      onEnded?.();
    };
    this.expressionEndNotify = fireEnded;
    this.expressionTimer = window.setTimeout(() => {
      const current = this.getModel();
      if (!current) {
        fireEnded();
        return;
      }
      const defaultName = DEFAULT_EXPRESSIONS.find(
        (candidate) => (current.expressions as unknown as { getValue?: (key: string) => unknown }).getValue?.(candidate) !== null,
      );
      if (!defaultName) {
        stopAllExpressions(current);
        fireEnded();
        return;
      }
      // 平滑恢复：直接播默认表情（与手动点「默认体型」同一效果），
      // 旧表情不用 stopAllMotions 硬停——硬停会先跳回中立脸再渐变，正是「僵硬」的来源；
      // 新表情 fadeIn 权重 0→1 的过程中自然盖过旧表情
      const motion = (current.expressions as unknown as { getValue?: (key: string) => unknown }).getValue?.(defaultName) as unknown as {
        setFadeInTime?: (seconds: number) => void;
      } | null;
      motion?.setFadeInTime?.(EXPRESSION_FADE_IN_MS / 1000);
      current.setExpression(defaultName);
      fireEnded();
    }, EXPRESSION_REVERT_MS);
  }

  /**
   * 播放动作（FORCE 优先级，打断当前动作），按时长播一遍后停在结束帧。
   * 不自动切回、不还原参数——点了看效果，想复位请点「重置表情与口型」。
   * 返回是否成功开始播放（组不存在等为 false）。
   * onEnded：动作停在结束帧后回调（统一回复队列的表演结束回执）。
   */
  async applyMotion(group: string, onEnded?: () => void): Promise<boolean> {
    const model = this.getModel();
    if (!model || !group) {
      onEnded?.();
      return false;
    }
    window.clearTimeout(this.motionTimer);
    // 旧动作被打断：它的表演随之结束，立即触发上游结束回执
    this.motionEndNotify?.();
    this.motionEndNotify = null;
    const token = ++this.motionToken;
    let ended = false;
    const fireEnded = () => {
      if (ended) return;
      ended = true;
      if (this.motionEndNotify === notifyRef) this.motionEndNotify = null;
      onEnded?.();
    };
    const notifyRef = fireEnded;
    this.motionEndNotify = notifyRef;
    const meta = motionMeta(model, group);
    // 兜底停止稍晚于动作实际时长，避免提前截断；自然结束由 onEndMotion 触发
    const holdMs = Math.max(200, (meta?.durationMs || MOTION_FALLBACK_MS) + MOTION_END_SAFETY_MS);
    /** 单发停在结束帧：停动作并精确落定末帧参数，防止淡出或丢帧导致图层半透明残留 */
    const holdEndFrame = () => {
      if (this.motionToken !== token) return;
      this.activeMotionCurves.clear();
      const current = this.getModel();
      current?.motionManager.stopAllMotions();
      if (current && meta?.endValues.length) {
        for (const item of meta.endValues) {
          current.setParameterRaw(item.id, item.value);
        }
        (current.model as unknown as { saveParameters?: () => void })?.saveParameters?.();
      }
      fireEnded();
    };

    // 清空队列：旧动作淡出期间会与新动作叠加参数，正是「错影重叠」的来源
    model.motionManager.stopAllMotions();
    const nextCurves = new Set(meta?.curveIds ?? []);
    const staleParams = [...this.dirtyMotionParams].filter((id) => !nextCurves.has(id));
    if (staleParams.length > 0) {
      resetModelParametersToBaseline(model, staleParams);
      for (const id of staleParams) this.dirtyMotionParams.delete(id);
    }
    this.activeMotionCurves = new Set(nextCurves);
    const handle = await model.startMotion(group, 0, 3, undefined, () => {
      // 非 Loop 动作自然播完走这里；Loop 动作永不触发，由时长调度覆盖。
      // 回调在渲染循环迭代动作队列的过程中触发，不能原地改队列，延迟到循环外执行
      window.setTimeout(holdEndFrame, 0);
    });
    if (handle === undefined) {
      if (this.motionToken === token) this.activeMotionCurves.clear();
      window.clearTimeout(this.motionTimer);
      fireEnded();
      return false;
    }
    this.dirtyMotionParams = new Set(nextCurves);
    this.motionTimer = window.setTimeout(holdEndFrame, holdMs);
    return true;
  }
}
