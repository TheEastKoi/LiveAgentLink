export type PropSlot = "eyes" | "crown" | "mouth" | "halo" | "bubble";

export type PropPresetId =
  | "sunglasses"
  | "crown"
  | "cat_ears"
  | "mustache"
  | "dizzy_stars"
  | "anger"
  | "heart"
  | "question"
  | "sweat"
  | "sleepy"
  | "sparkle"
  | "hungry"
  | "cozy"
  | "proud"
  | "focused";

export interface PropPresetDef {
  id: PropPresetId;
  label: string;
  emoji: string;
  slot: PropSlot;
  defaultDurationMs: number;
}

export const PROP_PRESETS: PropPresetDef[] = [
  { id: "sunglasses", label: "酷炫墨镜", emoji: "🕶️", slot: "eyes", defaultDurationMs: 10_000 },
  { id: "crown", label: "尊贵皇冠", emoji: "👑", slot: "crown", defaultDurationMs: 15_000 },
  { id: "cat_ears", label: "软萌猫耳", emoji: "🐱", slot: "crown", defaultDurationMs: 15_000 },
  { id: "mustache", label: "绅士胡子", emoji: "🥸", slot: "mouth", defaultDurationMs: 12_000 },
  { id: "dizzy_stars", label: "晕眩星星圈", emoji: "💫", slot: "halo", defaultDurationMs: 8_000 },
  { id: "anger", label: "气鼓鼓气泡", emoji: "💢", slot: "bubble", defaultDurationMs: 3_600 },
  { id: "heart", label: "冒爱心气泡", emoji: "💕", slot: "bubble", defaultDurationMs: 3_600 },
  { id: "question", label: "疑惑问号", emoji: "❓", slot: "bubble", defaultDurationMs: 3_600 },
  { id: "sweat", label: "尴尬流汗", emoji: "💧", slot: "bubble", defaultDurationMs: 3_600 },
  { id: "sleepy", label: "困倦打瞌睡", emoji: "💤", slot: "bubble", defaultDurationMs: 5_000 },
  { id: "sparkle", label: "闪亮兴奋", emoji: "✨", slot: "bubble", defaultDurationMs: 3_600 },
  { id: "hungry", label: "馋嘴想吃", emoji: "🍰", slot: "bubble", defaultDurationMs: 4_500 },
  { id: "cozy", label: "慵懒治愈", emoji: "☕", slot: "bubble", defaultDurationMs: 5_000 },
  { id: "proud", label: "得意洋洋", emoji: "😎", slot: "eyes", defaultDurationMs: 5_000 },
  { id: "focused", label: "专注倾听", emoji: "🎧", slot: "crown", defaultDurationMs: 5_000 },
];

export const PROP_PRESET_IDS: ReadonlySet<string> = new Set(PROP_PRESETS.map((p) => p.id));

export interface PropActivatePayload {
  propId: PropPresetId;
  durationMs?: number;
  toggle?: boolean;
}

export function normalizePropPresetId(raw: unknown): PropPresetId {
  return typeof raw === "string" && PROP_PRESET_IDS.has(raw) ? (raw as PropPresetId) : "crown";
}

export function resolvePropPreset(id: PropPresetId): PropPresetDef {
  return PROP_PRESETS.find((item) => item.id === id) ?? PROP_PRESETS[1];
}

export function emotionToBubble(emotion: string): PropPresetId | null {
  switch (emotion) {
    case "pout":
      return "anger";
    case "happy":
    case "moved":
      return "heart";
    case "curious":
      return "question";
    case "apologetic":
    case "shy":
      return "sweat";
    case "excited":
    case "surprised":
      return "sparkle";
    default:
      return null;
  }
}
