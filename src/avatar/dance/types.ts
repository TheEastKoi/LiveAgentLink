export type DanceKeyMode = "alpha" | "chroma";

export interface DanceChromaConfig {
  /** 背景抠像主色（#rrggbb，默认纯绿幕 #00ff00） */
  color: string;
  /** 色度容差（0.02 ~ 0.65，越大抠得越宽） */
  similarity: number;
  /** 边缘羽化平滑度（0.01 ~ 0.35） */
  smoothness: number;
  /** 边缘溢色抑制（0 ~ 1） */
  spill: number;
}

export interface DanceCalibration {
  /** 视频画面中人物水平中心位置（0 ~ 1） */
  centerX: number;
  /** 视频画面中人物脚底纵坐标（0 ~ 1） */
  footY: number;
  /** 视频画面中人物头顶到脚底占比（0.08 ~ 1） */
  charHeight: number;
  /** 微调缩放倍率（0.3 ~ 2.5，1 = 与 Live2D 身高 1:1） */
  fineScale: number;
  /** 相对 Live2D 人物身高的水平偏移微调（-1 ~ 1） */
  offsetX: number;
  /** 相对 Live2D 人物身高的垂直偏移微调（-1 ~ 1） */
  offsetY: number;
}

export interface DanceChoreography {
  /** 开场前摇停留毫秒（Live2D 先演完开场表情/粒子再切视频，0 ~ 3000） */
  introMs: number;
  /** 开场切换的表情名（空 = 不改变） */
  introExpression: string;
  /** 开场叠加的粒子特效 id（空 = 不放粒子） */
  introEffect: string;
  /** 开场弹出的字幕（空 = 不发字幕） */
  introSubtitle: string;
  /** 跳完切回 Live2D 时的收尾表情（空 = 恢复原状态） */
  outroExpression: string;
  /** Live2D 与视频之间淡入淡出毫秒（0 ~ 600） */
  fadeMs: number;
}

export interface DanceAsset {
  id: string;
  name: string;
  /** 相对皮肤目录的视频路径（例如 Dances/dance-xxx.mp4） */
  videoRel: string;
  keyMode: DanceKeyMode;
  chroma: DanceChromaConfig;
  trimStartSec: number;
  /** 0 表示一直播到视频结尾 */
  trimEndSec: number;
  /** 循环次数：1 = 播 1 遍，0 = 直到手动停止前循环 */
  loopCount: number;
  /** 0 ~ 1 */
  volume: number;
  durationSec: number;
  width: number;
  height: number;
  posterDataUrl: string;
  calibration: DanceCalibration;
  choreography: DanceChoreography;
}

/** 舞台坐标系下 Live2D 人物当前锚点框（单位：CSS 像素） */
export interface DanceAnchorBox {
  centerX: number;
  footY: number;
  height: number;
}

export interface DancePlayEvent {
  danceId: string;
  taskId?: string;
}

export const DEFAULT_DANCE_CHROMA: DanceChromaConfig = {
  color: "#00ff00",
  similarity: 0.24,
  smoothness: 0.08,
  spill: 0.6,
};

export const DEFAULT_DANCE_CALIBRATION: DanceCalibration = {
  centerX: 0.5,
  footY: 0.9,
  charHeight: 0.75,
  fineScale: 1,
  offsetX: 0,
  offsetY: 0,
};

export const DEFAULT_DANCE_CHOREOGRAPHY: DanceChoreography = {
  introMs: 900,
  introExpression: "",
  introEffect: "",
  introSubtitle: "",
  outroExpression: "",
  fadeMs: 140,
};

function clampNum(raw: unknown, min: number, max: number, fallback: number, precision = 3): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  const factor = Math.pow(10, precision);
  return Math.min(max, Math.max(min, Math.round(num * factor) / factor));
}

function validHex(raw: unknown, fallback: string): string {
  return typeof raw === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.trim())
    ? raw.trim().toLowerCase()
    : fallback;
}

export function normalizeDanceAsset(raw: unknown): DanceAsset | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Partial<DanceAsset>;
  const id = typeof v.id === "string" ? v.id.trim() : "";
  const videoRel = typeof v.videoRel === "string" ? v.videoRel.trim().replace(/\\/g, "/") : "";
  if (!id || !videoRel) return null;

  const rawName = typeof v.name === "string" ? v.name.trim() : "";
  const name = rawName ? rawName.slice(0, 40) : id;
  const keyMode: DanceKeyMode = v.keyMode === "alpha" ? "alpha" : "chroma";
  const rawChroma = (v.chroma ?? {}) as Partial<DanceChromaConfig>;
  const rawCal = (v.calibration ?? {}) as Partial<DanceCalibration>;
  const rawChor = (v.choreography ?? {}) as Partial<DanceChoreography>;

  const durationSec = clampNum(v.durationSec, 0, 3600, 0, 2);
  const trimStartSec = clampNum(v.trimStartSec, 0, 3600, 0, 2);
  let trimEndSec = clampNum(v.trimEndSec, 0, 3600, 0, 2);
  if (trimEndSec > 0 && trimEndSec <= trimStartSec + 0.05) {
    trimEndSec = 0;
  }

  return {
    id,
    name,
    videoRel,
    keyMode,
    chroma: {
      color: validHex(rawChroma.color, DEFAULT_DANCE_CHROMA.color),
      similarity: clampNum(rawChroma.similarity, 0.02, 0.65, DEFAULT_DANCE_CHROMA.similarity),
      smoothness: clampNum(rawChroma.smoothness, 0.01, 0.35, DEFAULT_DANCE_CHROMA.smoothness),
      spill: clampNum(rawChroma.spill, 0, 1, DEFAULT_DANCE_CHROMA.spill),
    },
    trimStartSec,
    trimEndSec,
    loopCount: Math.round(clampNum(v.loopCount, 0, 20, 1, 0)),
    volume: clampNum(v.volume, 0, 1, 0.85, 2),
    durationSec,
    width: Math.round(clampNum(v.width, 0, 7680, 0, 0)),
    height: Math.round(clampNum(v.height, 0, 7680, 0, 0)),
    posterDataUrl:
      typeof v.posterDataUrl === "string" && v.posterDataUrl.startsWith("data:image/")
        ? v.posterDataUrl
        : "",
    calibration: {
      centerX: clampNum(rawCal.centerX, 0.05, 0.95, DEFAULT_DANCE_CALIBRATION.centerX),
      footY: clampNum(rawCal.footY, 0.2, 1, DEFAULT_DANCE_CALIBRATION.footY),
      charHeight: clampNum(rawCal.charHeight, 0.08, 1, DEFAULT_DANCE_CALIBRATION.charHeight),
      fineScale: clampNum(rawCal.fineScale, 0.3, 2.5, DEFAULT_DANCE_CALIBRATION.fineScale),
      offsetX: clampNum(rawCal.offsetX, -1, 1, DEFAULT_DANCE_CALIBRATION.offsetX),
      offsetY: clampNum(rawCal.offsetY, -1, 1, DEFAULT_DANCE_CALIBRATION.offsetY),
    },
    choreography: {
      introMs: Math.round(
        clampNum(rawChor.introMs, 0, 3000, DEFAULT_DANCE_CHOREOGRAPHY.introMs, 0),
      ),
      introExpression:
        typeof rawChor.introExpression === "string" ? rawChor.introExpression.trim() : "",
      introEffect: typeof rawChor.introEffect === "string" ? rawChor.introEffect.trim() : "",
      introSubtitle:
        typeof rawChor.introSubtitle === "string" ? rawChor.introSubtitle.trim().slice(0, 120) : "",
      outroExpression:
        typeof rawChor.outroExpression === "string" ? rawChor.outroExpression.trim() : "",
      fadeMs: Math.round(clampNum(rawChor.fadeMs, 0, 600, DEFAULT_DANCE_CHOREOGRAPHY.fadeMs, 0)),
    },
  };
}

export function normalizeDanceList(raw: unknown): DanceAsset[] {
  if (!Array.isArray(raw)) return [];
  const out: DanceAsset[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const asset = normalizeDanceAsset(item);
    if (!asset || seen.has(asset.id)) continue;
    seen.add(asset.id);
    out.push(asset);
  }
  return out;
}

export interface DancePromptPreset {
  id: string;
  label: string;
  description: string;
  cnPrompt: string;
  enPrompt: string;
}

export const DANCE_PROMPT_PRESETS: DancePromptPreset[] = [
  {
    id: "ghost-sheet",
    label: "幽灵布舞蹈（动作迁移）",
    description: "适合批上白布摆臂扭腰、末尾半透明显影的搞笑可爱风",
    cnPrompt:
      "保持原角色五官、发型、发色与腿部特征完全不变，角色披着一件白色幽灵布料跟随后景参考视频节奏跳舞，布料随动作自然飘动。固定机位拍摄，严禁推拉缩放或旋转镜头，全身与双脚始终完整入画且站在原地地面中心，背景为纯净均匀的{bgName}（{bgHex}），平光均匀照明无投影。",
    enPrompt:
      "Keep the exact character face, hair, colors and proportions from the reference image. The character wears a cute white ghost sheet costume dancing to the motion reference video. Fixed static tripod camera, zero zoom or camera pan, full body from head to shoes stays centered in frame, solid flat uniform {bgHex} chroma background, even soft lighting, no floor shadows.",
  },
  {
    id: "motion-mimic",
    label: "通用舞蹈动作迁移（最省点数）",
    description: "适合可灵 / LibTV Wan Animate，直接把参考舞视频动作迁到当前皮肤",
    cnPrompt:
      "严格保持输入立绘角色的服装、发型、比例与二次元画风，按参考视频动作自然流畅跳舞。固定三脚架正前方机位，不切换景别不运镜，头部和双脚始终完整保留在画面安全区内，不要裁切手脚，纯色均匀{bgName}（{bgHex}）背景，无杂物无投影。",
    enPrompt:
      "Preserve the character outfit, hairstyle, anatomy and anime illustration style of the input image, performing the exact dance motion from the driving video smoothly. Locked static front tripod camera, no camera movement or zoom, keep head and feet fully inside frame at all times, solid flat uniform {bgHex} background, clean edges, no ground shadow.",
  },
  {
    id: "idle-loop",
    label: "轻快待机/左右摇摆循环舞（3~5秒）",
    description: "短片段可无限循环，最适合作为弹幕互动/暖场舞蹈",
    cnPrompt:
      "保持角色立绘形象与服装不变，做可爱轻快的左右摇摆与双手节拍舞动作，起始帧与结尾帧姿势自然衔接便于循环播放。固定正面机位不缩放，全身完整居中不裁边，纯色均匀{bgName}（{bgHex}）无影背景。",
    enPrompt:
      "Keep the exact anime character design and outfit, doing a cute rhythmic side-to-side sway and hand dance loop where end pose blends seamlessly back to start pose. Static locked front camera, full body centered with safe margins, solid uniform {bgHex} chroma key background, flat even lighting, no shadows.",
  },
];

function bgNameOf(bgColor: string): string {
  const hex = bgColor.toLowerCase();
  if (hex === "#00ff00") return "绿幕";
  if (hex === "#0000ff") return "蓝幕";
  if (hex === "#ffffff") return "纯白背景";
  return "纯色背景";
}

export function buildDancePrompt(presetId: string, bgColor: string): string {
  const preset =
    DANCE_PROMPT_PRESETS.find((item) => item.id === presetId) ?? DANCE_PROMPT_PRESETS[0];
  const hex = validHex(bgColor, "#00ff00").toUpperCase();
  const bgName = bgNameOf(hex);
  const en = preset.enPrompt.replace(/\{bgHex\}/g, hex).replace(/\{bgName\}/g, bgName);
  const cn = preset.cnPrompt.replace(/\{bgHex\}/g, hex).replace(/\{bgName\}/g, bgName);
  return `【英文主提示词（推荐直接粘贴）】\n${en}\n\n【中文参考提示词】\n${cn}`;
}
