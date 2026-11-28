import type { AvatarLive2DModel } from "./live2d";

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
 * 停止调度要比动作时长略早（毫秒）：Loop 动作在时间到达时长后会循环回第一帧，
 * 停在循环点正好又是中间值（重影），提前一点留在结束帧
 */
const MOTION_STOP_AHEAD_MS = 80;

/** 默认表情候选名（按优先级取模型里存在的第一个） */
const DEFAULT_EXPRESSIONS = ["默认体型", "通常", "正常", "标准", "Normal", "Default", "neutral"];

function stopAllExpressions(model: AvatarLive2DModel): void {
  const manager = model.expressionManager as unknown as { stopAllMotions?: () => void } | null;
  manager?.stopAllMotions?.();
}

interface MotionMeta {
  /** Meta.Duration × 1000（动作播一遍的时长） */
  durationMs: number;
}

/** 每个模型解析一次的动作元信息缓存（buffers 在模型生命周期内不变） */
const motionMetaCache = new WeakMap<AvatarLive2DModel, Map<string, MotionMeta | null>>();

/** 从 motion3.json 原始字节里读时长；解析失败返回 null（走兜底时长） */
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
      const json = JSON.parse(new TextDecoder().decode(buffer)) as { Meta?: { Duration?: number } };
      const duration = typeof json.Meta?.Duration === "number" ? json.Meta.Duration : 0;
      meta = { durationMs: Math.max(200, Math.round(duration * 1000)) };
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

  constructor(private readonly getModel: () => AvatarLive2DModel | null) {}

  /** 模型重载/销毁时调用：清掉挂起的恢复计时，避免作用到新模型 */
  clear(): void {
    this.motionToken += 1;
    this.expressionEndNotify?.();
    this.expressionEndNotify = null;
    this.motionEndNotify?.();
    this.motionEndNotify = null;
    window.clearTimeout(this.expressionTimer);
    window.clearTimeout(this.motionTimer);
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
    // Loop 动作一到时长就循环回第一帧（中间值重影），提前一点停在结束帧
    const holdMs = Math.max(200, (meta?.durationMs || MOTION_FALLBACK_MS) - MOTION_STOP_AHEAD_MS);
    /** 单发停在结束帧：只停动作，不动参数（参数停在结束帧正是动作的最终效果） */
    const holdEndFrame = () => {
      if (this.motionToken !== token) return;
      this.getModel()?.motionManager.stopAllMotions();
      fireEnded();
    };

    // 清空队列：旧动作淡出期间会与新动作叠加参数，正是「错影重叠」的来源
    model.motionManager.stopAllMotions();
    const handle = await model.startMotion(group, 0, 3, undefined, () => {
      // 非 Loop 动作自然播完走这里；Loop 动作永不触发，由时长调度覆盖。
      // 回调在渲染循环迭代动作队列的过程中触发，不能原地改队列，延迟到循环外执行
      window.setTimeout(holdEndFrame, 0);
    });
    if (handle === undefined) {
      window.clearTimeout(this.motionTimer);
      fireEnded();
      return false;
    }
    this.motionTimer = window.setTimeout(holdEndFrame, holdMs);
    return true;
  }
}
