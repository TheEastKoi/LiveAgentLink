/** Edge TTS 音色清单（App.vue 全局设置与 AI 互动页分风格音色共用） */
export interface VoiceOption {
  value: string;
  label: string;
}

export const VOICES: VoiceOption[] = [
  { value: "zh-CN-XiaoxiaoNeural", label: "晓晓 · 温暖女声" },
  { value: "zh-CN-XiaoyiNeural", label: "晓伊 · 清甜女声" },
  { value: "zh-CN-YunjianNeural", label: "云健 · 沉稳男声" },
  { value: "zh-CN-YunxiNeural", label: "云希 · 阳光男声" },
  { value: "zh-CN-liaoning-XiaobeiNeural", label: "晓北 · 东北方言" },
  { value: "zh-CN-shaanxi-XiaoniNeural", label: "小妮 · 陕西方言" },
];

export function voiceLabel(value: string): string {
  return VOICES.find((voice) => voice.value === value)?.label ?? value;
}
