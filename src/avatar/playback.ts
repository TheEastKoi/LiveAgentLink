import type { AvatarLive2DModel } from "./live2d";

/**
 * 表情/动作播放控制器（皮套窗口与装扮台预览共用）：
 * - 表情是常驻效果，播放后几秒自动恢复默认表情；
 * - 成对的「切出」动作播完后自动播对应的「切回」动作（如 默认手切举手 → 举手切默认手）；
 * - 每次播放动作前先清空动作队列，避免旧动作淡出与新动作叠加产生错影。
 */

/** 表情自动恢复默认的延迟（毫秒） */
export const EXPRESSION_REVERT_MS = 4000;

/** 动作切回的兜底延迟：正常由动作完成回调触发，异常卡住（如循环动作）时强制切回 */
const MOTION_REVERT_FALLBACK_MS = 10000;

/** 成对切换动作的显式映射（切出 → 切回），优先于通用前缀匹配 */
const REVERT_PAIRS: Record<string, string> = {
  默认手切举手: "举手切默认手",
  竖手指切出来动画: "竖手指切回默认",
  狗尾草切换出来: "狗尾草切回默认手",
};

/** 默认表情候选名（按优先级取模型里存在的第一个） */
const DEFAULT_EXPRESSIONS = ["默认体型", "通常", "正常", "标准", "Normal", "Default", "neutral"];

function stopAllExpressions(model: AvatarLive2DModel): void {
  const manager = model.expressionManager as unknown as { stopAllMotions?: () => void } | null;
  manager?.stopAllMotions?.();
}

/** 找「切出」动作对应的「切回」动作组：显式映射优先，其次按公共前缀匹配「xx切回…」 */
function findRevertGroup(model: AvatarLive2DModel, group: string): string | null {
  const groups = model.buffers.motionGroups.map((item) => item.group);
  const explicit = REVERT_PAIRS[group];
  if (explicit && groups.includes(explicit)) return explicit;
  // 切回动作自身不再回切
  if (group.includes("切回") || !group.includes("切")) return null;
  // 「竖手指切出来动画」→ 前缀「竖手指」；「狗尾草切换出来」→ 前缀「狗尾草」
  const prefix = group.replace(/切(换)?出来.*$/u, "").replace(/切.+$/u, "");
  if (!prefix) return null;
  let best: string | null = null;
  for (const candidate of groups) {
    if (!candidate.includes("切回") || !candidate.startsWith(prefix)) continue;
    if (best === null || candidate.length < best.length) best = candidate;
  }
  return best;
}

export class AvatarPlayback {
  private expressionTimer = 0;
  private revertTimer = 0;
  /** 自增令牌：模型重载/新动作触发后，过期的完成回调与兜底计时器不再生效 */
  private motionToken = 0;

  constructor(private readonly getModel: () => AvatarLive2DModel | null) {}

  /** 模型重载/销毁时调用：清掉挂起的恢复计时，避免作用到新模型 */
  clear(): void {
    this.motionToken += 1;
    window.clearTimeout(this.expressionTimer);
    window.clearTimeout(this.revertTimer);
  }

  /** 播放表情；空名 = 重置表情。非空表情几秒后自动恢复默认 */
  applyExpression(name: string): void {
    const model = this.getModel();
    if (!model) return;
    window.clearTimeout(this.expressionTimer);
    if (!name) {
      stopAllExpressions(model);
      return;
    }
    model.setExpression(name);
    this.expressionTimer = window.setTimeout(() => {
      const current = this.getModel();
      if (!current) return;
      stopAllExpressions(current);
      const defaultName = DEFAULT_EXPRESSIONS.find(
        (candidate) => current.expressions.getValue(candidate) !== null,
      );
      if (defaultName) current.setExpression(defaultName);
    }, EXPRESSION_REVERT_MS);
  }

  /**
   * 播放动作（FORCE 优先级，打断当前动作）。
   * 「切出」类动作播完（或超时兜底）自动播对应「切回」动作。
   * 返回是否成功开始播放（组不存在等为 false）。
   */
  async applyMotion(group: string): Promise<boolean> {
    const model = this.getModel();
    if (!model || !group) return false;
    window.clearTimeout(this.revertTimer);
    const token = ++this.motionToken;
    const reverse = findRevertGroup(model, group);
    // 清空队列：旧动作淡出期间会与新动作叠加参数，正是「错影重叠」的来源
    model.motionManager.stopAllMotions();
    let settled = false;
    /** 切回动作结束后还原部件透明度（带令牌校验，完成回调与兜底计时器共享） */
    let restored = false;
    const restoreOpacities = () => {
      if (restored) return;
      restored = true;
      window.clearTimeout(this.revertTimer);
      if (this.motionToken !== token) return;
      const finished = this.getModel();
      if (!finished) return;
      // 切回动作结束后，部件透明度（如默认手/道具手）可能残留在中间值——
      // 两张手贴图半透明叠加正是用户看到的「错影」。动作已不再写透明度，安全还原默认值
      finished.motionManager.stopAllMotions();
      finished.resetPartOpacities();
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(this.revertTimer);
      if (this.motionToken !== token || !reverse) return;
      const current = this.getModel();
      if (!current) return;
      current.motionManager.stopAllMotions();
      void current.startMotion(reverse, 0, 3, undefined, () => {
        // 完成回调在渲染循环迭代动作队列的过程中触发，不能原地改队列，延迟到循环外执行
        window.setTimeout(restoreOpacities, 0);
      });
      // 兜底：切回动作异常卡住（如循环动作）时，超时后强制还原透明度
      this.revertTimer = window.setTimeout(restoreOpacities, MOTION_REVERT_FALLBACK_MS);
    };
    const handle = await model.startMotion(group, 0, 3, undefined, () => {
      // 完成回调在渲染循环迭代动作队列的过程中触发，不能原地改队列
      //（擦除/追加会让迭代器失效，直接摧毁渲染循环），延迟到循环外执行
      window.setTimeout(settle, 0);
    });
    if (handle === undefined) {
      window.clearTimeout(this.revertTimer);
      return false;
    }
    if (reverse) {
      this.revertTimer = window.setTimeout(settle, MOTION_REVERT_FALLBACK_MS);
    }
    return true;
  }
}
