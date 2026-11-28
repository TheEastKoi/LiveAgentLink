<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessage } from "element-plus";

import { api } from "../api";
import SvcEnginePanel from "../live-assistant/SvcEnginePanel.vue";
import type { AppSettings, BreezeVoiceInfo } from "../types";
import { VOICES as voices } from "../voices";

const props = defineProps<{
  settings: AppSettings;
  speaking: boolean;
  pendingSpeech: number;
  testText: string;
}>();

const emit = defineEmits<{
  "update:testText": [value: string];
  persist: [showMessage?: boolean];
  "test-speech": [];
  "stop-speech": [];
}>();

const rvc = ref({ pitch: 0, chunk: 160, lowLatency: true, monitor: false });
const breezeRefFileInput = ref<HTMLInputElement>();
const breezeVoices = ref<BreezeVoiceInfo[]>([]);
const breezeVoicesLoading = ref(false);

const breezeRefAudioName = computed(() => {
  const path = props.settings.breezeRefAudio;
  if (!path) return "";
  const segments = path.split(/[\\/]/);
  return segments[segments.length - 1] || path;
});

const breezeUrlPlaceholder = computed(() =>
  props.settings.breezeHosted ? "https://api.breeze.blue" : "http://127.0.0.1:7860",
);

const currentVoiceLabel = computed(() => {
  if (props.settings.ttsProvider === "breeze") {
    if (props.settings.breezeHosted) {
      const picked = breezeVoices.value.find(
        (voice) => voice.voiceId === props.settings.breezeVoiceId,
      );
      return `Breeze · ${picked?.name ?? (props.settings.breezeVoiceId || "未选音色")}`;
    }
    const modeLabel =
      props.settings.breezeMode === "clone"
        ? "声音克隆"
        : props.settings.breezeMode === "direction"
          ? "克隆 + 指令"
          : "描述生成";
    return `Breeze · ${modeLabel}`;
  }
  return voices.find((voice) => voice.value === props.settings.voice)?.label ?? props.settings.voice;
});

const voiceSubtitle = computed(() => {
  if (props.settings.ttsProvider === "breeze") {
    const base = props.settings.breezeBaseUrl.trim() || breezeUrlPlaceholder.value;
    const modeOrVoice = props.settings.breezeHosted
      ? props.settings.breezeVoiceId || "托管音色"
      : props.settings.breezeMode;
    return `${modeOrVoice} · ${base}`;
  }
  return props.settings.voice;
});

const breezeMissingFields = computed(() => {
  if (props.settings.ttsProvider !== "breeze") return [] as string[];
  const missing: string[] = [];
  if (!props.settings.breezeBaseUrl.trim()) missing.push("接口地址");
  if (props.settings.breezeHosted) {
    if (!props.settings.breezeApiKey.trim()) missing.push("API Key");
  } else {
    if (props.settings.breezeMode !== "clone" && !props.settings.breezeInstruction.trim()) {
      missing.push("音色描述");
    }
    if (props.settings.breezeMode !== "design") {
      if (!props.settings.breezeRefAudio.trim()) missing.push("参考音频");
      if (!props.settings.breezeRefText.trim()) missing.push("参考文字稿");
    }
  }
  return missing;
});

function persistIfReady(): void {
  if (props.settings.ttsProvider === "breeze" && breezeMissingFields.value.length > 0) {
    return;
  }
  emit("persist");
}

async function onBreezeRefFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    props.settings.breezeRefAudio = await api.saveBreezeRefAudio(bytes);
    persistIfReady();
    ElMessage.success("参考音频已保存");
  } catch (error) {
    ElMessage.error(`参考音频保存失败：${String(error)}`);
  }
}

async function refreshBreezeVoices(): Promise<void> {
  breezeVoicesLoading.value = true;
  try {
    const nextSettings = { ...props.settings };
    await api.updateSettings(nextSettings);
    window.dispatchEvent(new CustomEvent("app-settings-changed", { detail: nextSettings }));
    breezeVoices.value = await api.listBreezeVoices();
    if (
      breezeVoices.value.length &&
      !breezeVoices.value.some((voice) => voice.voiceId === props.settings.breezeVoiceId)
    ) {
      props.settings.breezeVoiceId = breezeVoices.value[0].voiceId;
      emit("persist");
    }
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    breezeVoicesLoading.value = false;
  }
}

function onBreezeHostedChange(): void {
  persistIfReady();
  if (props.settings.breezeHosted && props.settings.breezeApiKey.trim()) {
    void refreshBreezeVoices();
  }
}

function clearBreezeRefAudio(): void {
  props.settings.breezeRefAudio = "";
  persistIfReady();
}
</script>

<template>
  <div class="voice-layout">
    <section class="panel voice-settings-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">TTS 播报设置</h2>
          <p class="panel-subtitle">修改后自动保存，并应用于后续播报</p>
        </div>
        <span class="soft-badge">已可用</span>
      </div>
      <div class="panel-body">
        <div class="form-block">
          <label class="form-label">TTS 供应商</label>
          <el-radio-group v-model="settings.ttsProvider" @change="persistIfReady()">
            <el-radio-button value="edge">Edge-TTS（免费·联网）</el-radio-button>
            <el-radio-button value="breeze">Breeze TTS 2</el-radio-button>
          </el-radio-group>
        </div>
        <template v-if="settings.ttsProvider === 'breeze'">
          <div class="form-block">
            <label class="form-label">部署方式</label>
            <el-radio-group v-model="settings.breezeHosted" @change="onBreezeHostedChange()">
              <el-radio-button :value="false">本地服务</el-radio-button>
              <el-radio-button :value="true">托管 API（官方音色库）</el-radio-button>
            </el-radio-group>
          </div>
          <div class="form-block">
            <label class="form-label">Breeze 接口地址</label>
            <el-input
              v-model="settings.breezeBaseUrl"
              :placeholder="breezeUrlPlaceholder"
              @change="persistIfReady()"
            />
          </div>
          <div class="form-block">
            <label class="form-label">API Key（托管 API 需要，本地留空）</label>
            <el-input
              v-model="settings.breezeApiKey"
              type="password"
              show-password
              @change="persistIfReady()"
            />
          </div>
          <template v-if="settings.breezeHosted">
            <div class="form-block">
              <label class="form-label">音色库（官方预设音色）</label>
              <div class="room-input">
                <el-select
                  v-model="settings.breezeVoiceId"
                  placeholder="点右侧「刷新音色库」拉取"
                  clearable
                  filterable
                  style="flex: 1"
                  @change="persistIfReady()"
                >
                  <el-option
                    v-for="voice in breezeVoices"
                    :key="voice.voiceId"
                    :value="voice.voiceId"
                    :label="voice.name"
                  />
                </el-select>
                <el-button :loading="breezeVoicesLoading" @click="refreshBreezeVoices()"
                  >刷新音色库</el-button
                >
              </div>
            </div>
            <div class="form-block">
              <label class="form-label">语气指令（可选，控制情绪/语速/演绎）</label>
              <el-input
                v-model="settings.breezeInstruction"
                type="textarea"
                :rows="2"
                placeholder="留空直接用预设音色；填写则每次按指令演绎（人设页可分风格覆盖）"
                @change="persistIfReady()"
              />
            </div>
            <div v-if="settings.breezeInstruction.trim()" class="form-block">
              <label class="form-label">指令强度 cfg（1-10）</label>
              <el-input-number
                v-model="settings.breezeCfgScale"
                :min="1"
                :max="10"
                :step="0.5"
                style="width: 100%"
                @change="persistIfReady()"
              />
            </div>
          </template>
          <template v-else>
            <div class="form-block">
              <label class="form-label">音色模式</label>
              <el-radio-group v-model="settings.breezeMode" @change="persistIfReady()">
                <el-radio-button value="design">描述生成</el-radio-button>
                <el-radio-button value="clone">声音克隆</el-radio-button>
                <el-radio-button value="direction">克隆+指令</el-radio-button>
              </el-radio-group>
            </div>
            <div v-if="settings.breezeMode !== 'clone'" class="form-block">
              <label class="form-label">音色描述（自然语言；人设页可分风格覆盖）</label>
              <el-input
                v-model="settings.breezeInstruction"
                type="textarea"
                :rows="3"
                placeholder="例如：一位温柔自信的年轻女性，声音清晰，语气亲切，表达轻快而富有感染力"
                @change="persistIfReady()"
              />
            </div>
            <template v-if="settings.breezeMode !== 'design'">
              <div class="form-block">
                <label class="form-label">参考音频（干净人声、无背景音、无循环）</label>
                <div class="room-input">
                  <el-input :model-value="breezeRefAudioName" readonly placeholder="未选择" />
                  <el-button @click="breezeRefFileInput?.click()">选择</el-button>
                  <el-button
                    v-if="settings.breezeRefAudio"
                    text
                    type="danger"
                    @click="clearBreezeRefAudio()"
                    >清除</el-button
                  >
                </div>
                <input
                  ref="breezeRefFileInput"
                  type="file"
                  accept="audio/*"
                  hidden
                  @change="onBreezeRefFileChange"
                />
              </div>
              <div class="form-block">
                <label class="form-label">参考音频文字稿（逐字准确，含重复）</label>
                <el-input
                  v-model="settings.breezeRefText"
                  type="textarea"
                  :rows="3"
                  placeholder="参考音频里说的每一句话，逐字写出"
                  @change="persistIfReady()"
                />
              </div>
            </template>
            <div class="form-block">
              <label class="form-label">指令强度 cfg（1-10，越大越贴合描述）</label>
              <el-input-number
                v-model="settings.breezeCfgScale"
                :min="1"
                :max="10"
                :step="0.5"
                style="width: 100%"
                @change="persistIfReady()"
              />
            </div>
            <div class="form-block slider-block">
              <div class="slider-label">
                <label class="form-label">播报语速</label>
                <span>{{ settings.rate > 0 ? "+" : "" }}{{ settings.rate }}%</span>
              </div>
              <el-slider v-model="settings.rate" :min="-50" :max="50" @change="persistIfReady()" />
              <div class="slider-range"><span>舒缓</span><span>默认</span><span>快速</span></div>
              <p class="field-help">实际播放倍率为 0.5×～1.5×；较大幅度变速可能影响音高。</p>
            </div>
          </template>
          <p v-if="breezeMissingFields.length" class="field-help">
            请补充 {{ breezeMissingFields.join("、") }} 后自动保存并生效。
          </p>
        </template>
        <template v-else>
          <div class="form-block">
            <label class="form-label">默认音色</label>
            <el-select v-model="settings.voice" class="full-width" @change="emit('persist')">
              <el-option
                v-for="voice in voices"
                :key="voice.value"
                :value="voice.value"
                :label="voice.label"
              />
            </el-select>
          </div>
          <div class="form-block slider-block">
            <div class="slider-label">
              <label class="form-label">播报语速</label>
              <span>{{ settings.rate > 0 ? "+" : "" }}{{ settings.rate }}%</span>
            </div>
            <el-slider v-model="settings.rate" :min="-50" :max="50" @change="emit('persist')" />
            <div class="slider-range"><span>舒缓</span><span>默认</span><span>快速</span></div>
          </div>
          <div class="form-block slider-block">
            <div class="slider-label">
              <label class="form-label">合成音量</label>
              <span>{{ settings.volume > 0 ? "+" : "" }}{{ settings.volume }}%</span>
            </div>
            <el-slider v-model="settings.volume" :min="-50" :max="50" @change="emit('persist')" />
            <div class="slider-range"><span>轻声</span><span>默认</span><span>响亮</span></div>
          </div>
        </template>
        <div class="settings-note">
          {{
            settings.ttsProvider === "breeze"
              ? settings.breezeHosted
                ? "托管 API 使用官方音色库；也可填语气指令逐条演绎，文本里的 [笑] [叹气] 等会被演绎。"
                : "本地模式支持音色描述生成、声音克隆与指令控制；文本里的 [笑] [叹气] 等会被演绎。需另起 breeze_infer 服务。"
              : "Edge-TTS 需要网络连接，合成后在本地顺序播放。"
          }}
        </div>
      </div>
    </section>
    <section class="voice-preview" :class="{ playing: speaking }">
      <div class="preview-top">
        <span class="preview-badge">VOICE STUDIO</span
        ><span class="preview-state"><span />{{ speaking ? "正在播放" : "准备就绪" }}</span>
      </div>
      <div class="voice-identity">
        <div class="voice-avatar">TTS</div>
        <div>
          <h2>{{ currentVoiceLabel }}</h2>
          <p>{{ voiceSubtitle }}</p>
        </div>
      </div>
      <div class="sound-wave">
        <span v-for="index in 28" :key="index" />
      </div>
      <div class="preview-text">
        <label>试听文本</label>
        <el-input
          :model-value="testText"
          type="textarea"
          :rows="3"
          maxlength="500"
          show-word-limit
          resize="none"
          @update:model-value="emit('update:testText', String($event))"
        />
      </div>
      <div class="preview-actions">
        <el-button type="primary" class="action-button" @click="emit('test-speech')"
          >试听播报</el-button
        ><el-button
          class="stop-button"
          :disabled="!speaking && pendingSpeech === 0"
          @click="emit('stop-speech')"
          >停止</el-button
        >
      </div>
      <p class="preview-foot">队列中有 {{ pendingSpeech }} 条语音 · 默认设备播放</p>
    </section>
  </div>
  <SvcEnginePanel />
  <section class="panel rvc-panel">
    <div class="panel-header">
      <div>
        <h2 class="panel-title">RVC 实时变声</h2>
        <p class="panel-subtitle">独立音频进程 · 麦克风输入 → AI 变声 → 虚拟声卡</p>
      </div>
      <span class="development-badge">引擎待接入</span>
    </div>
    <div class="rvc-grid">
      <div>
        <label class="form-label">麦克风输入</label>
        <el-select class="full-width" disabled placeholder="设备枚举待接入" />
      </div>
      <div>
        <label class="form-label">虚拟声卡输出</label>
        <el-select class="full-width" disabled placeholder="设备枚举待接入" />
      </div>
      <div>
        <label class="form-label">音调偏移</label>
        <div class="rvc-slider">
          <el-slider v-model="rvc.pitch" :min="-24" :max="24" /><span>{{ rvc.pitch }} st</span>
        </div>
      </div>
      <div>
        <label class="form-label">推理分块</label>
        <el-select v-model="rvc.chunk" class="full-width">
          <el-option :value="80" label="80 ms · 极低延迟" />
          <el-option :value="160" label="160 ms · 平衡" />
          <el-option :value="240" label="240 ms · 稳定" />
        </el-select>
      </div>
    </div>
    <div class="rvc-footer">
      <span>参数预览不会启动音频引擎</span>
      <div>
        <el-checkbox v-model="rvc.lowLatency">低延迟模式</el-checkbox>
        <el-checkbox v-model="rvc.monitor">旁路监听</el-checkbox>
        <el-button disabled>加载 RVC 模型</el-button>
      </div>
    </div>
  </section>
</template>
