import type { AiPerformanceAllow } from "../../live-assistant/types";

export const MOTION_ACTION_PREFIX = "motion:";
export const GESTURE_ACTION_PREFIX = "gesture:";
export const DANCE_ACTION_PREFIX = "dance:";

export interface AiAllowDraft {
  expressions: string[];
  emotions: string[];
  actions: string[];
  dances: string[];
}

export interface AiAllowOptionLists {
  expressions: string[];
  emotions: string[];
  motions: string[];
  gestures: string[];
  dances?: string[];
}

export function encodeMotionAction(name: string): string {
  return `${MOTION_ACTION_PREFIX}${name}`;
}

export function encodeGestureAction(value: string): string {
  return `${GESTURE_ACTION_PREFIX}${value}`;
}

export function encodeDanceAction(name: string): string {
  return `${DANCE_ACTION_PREFIX}${name}`;
}

export function splitAllowedActions(actions: readonly string[]): {
  motions: string[];
  gestures: string[];
} {
  const motions: string[] = [];
  const gestures: string[] = [];
  const seenMotions = new Set<string>();
  const seenGestures = new Set<string>();
  for (const raw of actions) {
    if (raw.startsWith(MOTION_ACTION_PREFIX)) {
      const name = raw.slice(MOTION_ACTION_PREFIX.length);
      if (name && !seenMotions.has(name)) {
        seenMotions.add(name);
        motions.push(name);
      }
    } else if (raw.startsWith(GESTURE_ACTION_PREFIX)) {
      const value = raw.slice(GESTURE_ACTION_PREFIX.length);
      if (value && !seenGestures.has(value)) {
        seenGestures.add(value);
        gestures.push(value);
      }
    }
  }
  return { motions, gestures };
}

function dedupeValid(items: readonly string[], valid: readonly string[]): string[] {
  const validSet = new Set(valid);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (validSet.has(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** 根据后端持久化的 allow 与当前可用选项初始化四块白名单草稿（表情 / 情绪 / 动作 / 舞蹈）。 */
export function resolveInitialAiAllow(
  allow: AiPerformanceAllow | null | undefined,
  options: AiAllowOptionLists,
): AiAllowDraft {
  const danceOptions = options.dances ?? [];
  const hasV2 = Boolean(allow && (Array.isArray(allow.emotions) || Array.isArray(allow.gestures)));
  const hasV1 = Boolean(allow && (allow.expressions?.length || allow.motions?.length));

  let expressions: string[];
  let emotions: string[];
  let motions: string[];
  let gestures: string[];
  let dances: string[];

  if (hasV2 && allow) {
    expressions = dedupeValid(allow.expressions ?? [], options.expressions);
    motions = dedupeValid(allow.motions ?? [], options.motions);
    emotions = Array.isArray(allow.emotions)
      ? dedupeValid(allow.emotions, options.emotions)
      : dedupeValid(options.emotions, options.emotions);
    gestures = Array.isArray(allow.gestures)
      ? dedupeValid(allow.gestures, options.gestures)
      : dedupeValid(options.gestures, options.gestures);
    dances = Array.isArray(allow.dances)
      ? dedupeValid(allow.dances, danceOptions)
      : dedupeValid(danceOptions, danceOptions);
  } else if (hasV1 && allow) {
    expressions = dedupeValid(allow.expressions ?? [], options.expressions);
    motions = dedupeValid(allow.motions ?? [], options.motions);
    emotions = dedupeValid(options.emotions, options.emotions);
    gestures = dedupeValid(options.gestures, options.gestures);
    dances = dedupeValid(danceOptions, danceOptions);
  } else {
    expressions = dedupeValid(options.expressions, options.expressions);
    emotions = dedupeValid(options.emotions, options.emotions);
    motions = dedupeValid(options.motions, options.motions);
    gestures = dedupeValid(options.gestures, options.gestures);
    dances = dedupeValid(danceOptions, danceOptions);
  }

  return {
    expressions,
    emotions,
    actions: [
      ...motions.map(encodeMotionAction),
      ...gestures.map(encodeGestureAction),
    ],
    dances,
  };
}

function mergeCategory(
  current: readonly string[],
  prevOptions: readonly string[],
  nextOptions: readonly string[],
): string[] {
  const prevSet = new Set(prevOptions);
  const added = nextOptions.filter((item) => !prevSet.has(item));
  return dedupeValid([...current, ...added], nextOptions);
}

/** 候选清单增删（例如在动作编排新建/导出/删除条目）时增量同步允许清单，不覆盖已取消勾选的旧项。 */
export function syncAiAllowWithOptions(
  draft: AiAllowDraft,
  prev: AiAllowOptionLists,
  next: AiAllowOptionLists,
): { draft: AiAllowDraft; changed: boolean } {
  const expressions = mergeCategory(draft.expressions, prev.expressions, next.expressions);
  const emotions = mergeCategory(draft.emotions, prev.emotions, next.emotions);
  const { motions: curMotions, gestures: curGestures } = splitAllowedActions(draft.actions);
  const motions = mergeCategory(curMotions, prev.motions, next.motions);
  const gestures = mergeCategory(curGestures, prev.gestures, next.gestures);
  const dances = mergeCategory(draft.dances, prev.dances ?? [], next.dances ?? []);
  const actions = [
    ...motions.map(encodeMotionAction),
    ...gestures.map(encodeGestureAction),
  ];

  const changed =
    !sameList(draft.expressions, expressions) ||
    !sameList(draft.emotions, emotions) ||
    !sameList(draft.actions, actions) ||
    !sameList(draft.dances, dances);

  return {
    draft: { expressions, emotions, actions, dances },
    changed,
  };
}
