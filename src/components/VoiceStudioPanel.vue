<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";

import { api } from "../api";
import SvcEnginePanel from "../live-assistant/SvcEnginePanel.vue";
import type { AppSettings, BreezeLocalStatus, BreezeVoiceInfo } from "../types";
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

const breezeStatus = ref<BreezeLocalStatus | null>(null);
const breezeChecking = ref(false);
const breezeActionBusy = ref(false);
const breezeBackendMissing = ref(false);
const breezeGuideManual = ref<boolean | null>(null);
let breezePollTimer: ReturnType<typeof setInterval> | null = null;

const BREEZE_DOWNLOAD_LINKS = [
  {
    label: "推理代码仓库（GitHub）",
    url: "https://github.com/breezeblue-ai/breeze-tts",
  },
  {
    label: "模型权重下载（Hugging Face）",
    url: "https://huggingface.co/BreezeBlue/breeze-tts-2",
  },
  {
    label: "模型权重国内镜像（HF-Mirror）",
    url: "https://hf-mirror.com/BreezeBlue/breeze-tts-2",
  },
] as const;

const BREEZE_INSTALL_COMMANDS = [
  "# 1. 克隆推理代码并创建 Python 虚拟环境",
  "git clone https://github.com/breezeblue-ai/breeze-tts.git",
  "cd breeze-tts",
  "python -m venv .venv",
  ".\\.venv\\Scripts\\pip install -r requirements.txt",
  "# 2. 下载 Breeze TTS 2 模型权重到本地目录（如 E:\\models\\breeze-tts-2）",
  "# 确保目录内包含 config.json 与 *.safetensors 权重文件",
].join("\n");

const breezeFastModeEnabled = computed({
  get: () => props.settings.breezeFastMode === true,
  set: (value: boolean) => {
    props.settings.breezeFastMode = value;
  },
});

const isLocalBreezeMode = computed(
  () => props.settings.ttsProvider === "breeze" && !props.settings.breezeHosted,
);

const breezeGuideExpanded = computed(() => {
  if (breezeGuideManual.value !== null) {
    return breezeGuideManual.value;
  }
  return !(breezeStatus.value?.readyToStart ?? false);
});

const breezeStatusBadge = computed(() => {
  const status = breezeStatus.value;
  if (!status) {
    return { text: "待检测", tone: "neutral" as const };
  }
  if (status.healthy) {
    return {
      text: status.managedByApp ? "已运行 (200)" : "已运行（外部启动）",
      tone: "success" as const,
    };
  }
  if (status.starting) {
    return { text: "模型预热启动中…", tone: "info" as const };
  }
  if (status.readyToStart) {
    return { text: "已就绪 · 未启动", tone: "warning" as const };
  }
  return { text: "未检测到本地模型", tone: "neutral" as const };
});

const breezeTailLogs = computed(() => (breezeStatus.value?.lastLogs ?? []).slice(-4));

function stopBreezePolling(): void {
  if (breezePollTimer) {
    clearInterval(breezePollTimer);
    breezePollTimer = null;
  }
}

function ensureBreezePolling(): void {
  if (breezePollTimer) return;
  breezePollTimer = setInterval(() => {
    void refreshBreezeLocalStatus({ silent: true, fromPoll: true });
  }, 2000);
}

function isCommandNotFoundError(err: unknown): boolean {
  const text = String(err).toLowerCase();
  return text.includes("not found") || text.includes("unknown command");
}

async function refreshBreezeLocalStatus(options?: {
  silent?: boolean;
  fromPoll?: boolean;
}): Promise<void> {
  if (!isLocalBreezeMode.value) {
    stopBreezePolling();
    return;
  }
  const prevHealthy = breezeStatus.value?.healthy ?? false;
  const prevStarting = breezeStatus.value?.starting ?? false;
  if (!options?.silent) {
    breezeChecking.value = true;
  }
  try {
    const next = await api.breezeLocalStatus({
      repoDir: props.settings.breezeRepoDir ?? "",
      modelDir: props.settings.breezeModelDir ?? "",
      baseUrl: props.settings.breezeBaseUrl,
    });
    breezeBackendMissing.value = false;
    breezeStatus.value = next;

    let pathFilled = false;
    if (!(props.settings.breezeRepoDir ?? "").trim() && next.repoDir) {
      props.settings.breezeRepoDir = next.repoDir;
      pathFilled = true;
    }
    if (!(props.settings.breezeModelDir ?? "").trim() && next.modelDir) {
      props.settings.breezeModelDir = next.modelDir;
      pathFilled = true;
    }
    if (pathFilled) {
      persistIfReady();
    }

    if (next.starting) {
      ensureBreezePolling();
    } else {
      stopBreezePolling();
      if (options?.fromPoll && prevStarting) {
        if (next.healthy && !prevHealthy) {
          ElMessage.success("Breeze TTS 2 本地服务已启动就绪");
        } else if (!next.healthy && next.error) {
          ElMessage.error(next.error);
        }
      }
    }
  } catch (err) {
    stopBreezePolling();
    if (isCommandNotFoundError(err)) {
      breezeBackendMissing.value = true;
    } else if (!options?.silent) {
      ElMessage.error(`检测本地 Breeze 状态失败：${String(err)}`);
    }
  } finally {
    if (!options?.silent) {
      breezeChecking.value = false;
    }
  }
}

async function startBreezeLocal(): Promise<void> {
  breezeActionBusy.value = true;
  try {
    const next = await api.breezeLocalStart({
      repoDir: props.settings.breezeRepoDir ?? "",
      modelDir: props.settings.breezeModelDir ?? "",
      baseUrl: props.settings.breezeBaseUrl,
      fastMode: breezeFastModeEnabled.value,
    });
    breezeBackendMissing.value = false;
    breezeStatus.value = next;
    persistIfReady();
    if (next.healthy) {
      stopBreezePolling();
      ElMessage.success("Breeze TTS 2 本地服务已运行");
    } else if (next.starting) {
      ensureBreezePolling();
      ElMessage.info("正在加载模型与 CUDA 预热，请稍候…");
    }
  } catch (err) {
    if (isCommandNotFoundError(err)) {
      breezeBackendMissing.value = true;
    } else {
      ElMessage.error(String(err));
    }
  } finally {
    breezeActionBusy.value = false;
  }
}

async function stopBreezeLocal(): Promise<void> {
  breezeActionBusy.value = true;
  stopBreezePolling();
  try {
    breezeStatus.value = await api.breezeLocalStop();
    ElMessage.success("已停止本地 Breeze 服务");
  } catch (err) {
    ElMessage.error(`停止服务失败：${String(err)}`);
  } finally {
    breezeActionBusy.value = false;
  }
}

async function browseBreezeDir(target: "repo" | "model"): Promise<void> {
  const title =
    target === "repo"
      ? "选择 Breeze 推理代码目录（breeze-tts）"
      : "选择 Breeze TTS 2 模型权重目录（breeze-tts-2）";
  try {
    const picked = await api.pickLocalFolder(title);
    if (!picked) return;
    if (target === "repo") {
      props.settings.breezeRepoDir = picked;
    } else {
      props.settings.breezeModelDir = picked;
    }
    persistIfReady();
    await refreshBreezeLocalStatus();
  } catch (err) {
    if (isCommandNotFoundError(err)) {
      breezeBackendMissing.value = true;
    } else {
      ElMessage.error(String(err));
    }
  }
}

async function openDownloadUrl(url: string): Promise<void> {
  try {
    await api.openExternalUrl(url);
  } catch {
    await copyText(url, "链接已复制，请粘贴到浏览器打开");
  }
}

async function copyText(text: string, message = "已复制到剪贴板"): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success(message);
  } catch {
    ElMessage.warning("当前环境不支持一键复制，请手动复制");
  }
}

function toggleBreezeGuide(): void {
  breezeGuideManual.value = !breezeGuideExpanded.value;
}

watch(
  isLocalBreezeMode,
  (active) => {
    if (active) {
      void refreshBreezeLocalStatus({ silent: true });
    } else {
      stopBreezePolling();
    }
  },
  { immediate: true },
);

onMounted(() => {
  if (isLocalBreezeMode.value) {
    void refreshBreezeLocalStatus({ silent: true });
  }
});

onBeforeUnmount(() => {
  stopBreezePolling();
});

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
          <div v-if="!settings.breezeHosted" class="breeze-local-card">
            <div class="breeze-local-head">
              <div class="breeze-local-title-row">
                <span class="breeze-local-title">本地模型检测与一键启动</span>
                <span class="breeze-status-pill" :class="`tone-${breezeStatusBadge.tone}`">
                  {{ breezeStatusBadge.text }}
                </span>
              </div>
              <div class="breeze-local-actions">
                <el-button size="small" :loading="breezeChecking" @click="refreshBreezeLocalStatus()">
                  重新检测
                </el-button>
                <el-button
                  v-if="breezeStatus?.managedByApp && (breezeStatus.running || breezeStatus.starting)"
                  size="small"
                  type="danger"
                  :loading="breezeActionBusy"
                  @click="stopBreezeLocal()"
                >
                  停止服务
                </el-button>
                <el-button
                  v-else-if="breezeStatus?.healthy && !breezeStatus.managedByApp"
                  size="small"
                  type="success"
                  disabled
                >
                  服务运行中
                </el-button>
                <el-button
                  v-else
                  size="small"
                  type="primary"
                  :disabled="!breezeStatus?.readyToStart || breezeActionBusy"
                  :loading="breezeActionBusy || Boolean(breezeStatus?.starting)"
                  @click="startBreezeLocal()"
                >
                  一键启动
                </el-button>
              </div>
            </div>

            <p v-if="breezeBackendMissing" class="breeze-warn-text">
              检测到当前桌面端尚未包含本地模型托管命令，请关闭窗口重新编译 Debug 客户端后启用检测与一键启动。
            </p>

            <div class="breeze-check-list">
              <div class="breeze-check-item">
                <div class="breeze-check-meta">
                  <span class="breeze-check-name">推理代码与 Python 环境（breeze-tts）</span>
                  <span
                    class="breeze-check-tag"
                    :class="{
                      ok: Boolean(breezeStatus?.repoFound && breezeStatus?.pythonFound),
                    }"
                  >
                    {{
                      breezeStatus?.repoFound && breezeStatus?.pythonFound
                        ? "✓ 已就绪"
                        : breezeStatus?.repoFound
                          ? "✗ 缺少 .venv"
                          : "✗ 未找到"
                    }}
                  </span>
                </div>
                <div class="room-input">
                  <el-input
                    v-model="settings.breezeRepoDir"
                    size="small"
                    placeholder="自动检测，例如 E:\models\breeze-tts"
                    @change="
                      persistIfReady();
                      refreshBreezeLocalStatus();
                    "
                  />
                  <el-button size="small" @click="browseBreezeDir('repo')">选择目录</el-button>
                </div>
              </div>

              <div class="breeze-check-item">
                <div class="breeze-check-meta">
                  <span class="breeze-check-name">模型权重目录（breeze-tts-2）</span>
                  <span class="breeze-check-tag" :class="{ ok: Boolean(breezeStatus?.modelFound) }">
                    {{ breezeStatus?.modelFound ? "✓ 已就绪" : "✗ 未找到" }}
                  </span>
                </div>
                <div class="room-input">
                  <el-input
                    v-model="settings.breezeModelDir"
                    size="small"
                    placeholder="自动检测，例如 E:\models\breeze-tts-2"
                    @change="
                      persistIfReady();
                      refreshBreezeLocalStatus();
                    "
                  />
                  <el-button size="small" @click="browseBreezeDir('model')">选择目录</el-button>
                </div>
              </div>
            </div>

            <div class="breeze-fast-row">
              <el-checkbox v-model="breezeFastModeEnabled" @change="persistIfReady()">
                加速预热 (--fast，推理更快但首启需 1~2 分钟且约占 24GB 显存；12GB 显存请取消勾选)
              </el-checkbox>
            </div>

            <p v-if="breezeStatus?.error" class="breeze-error-text">
              {{ breezeStatus.error }}
            </p>

            <div v-if="breezeTailLogs.length" class="breeze-log-box">
              <div v-for="(line, idx) in breezeTailLogs" :key="idx" class="breeze-log-line">
                {{ line }}
              </div>
            </div>

            <div class="breeze-guide-toggle-row">
              <el-button link type="primary" size="small" @click="toggleBreezeGuide()">
                {{ breezeGuideExpanded ? "收起模型下载与安装说明" : "模型下载与安装说明" }}
              </el-button>
            </div>

            <div v-if="breezeGuideExpanded" class="breeze-guide-box">
              <p class="breeze-guide-tip">
                其他电脑未安装本地模型时，请先下载以下两部分文件（需 NVIDIA CUDA 显卡），安装完成后选择对应目录并点击「重新检测」，两项检测通过后即可点击「一键启动」。
              </p>
              <div class="breeze-link-list">
                <div v-for="link in BREEZE_DOWNLOAD_LINKS" :key="link.url" class="breeze-link-row">
                  <span class="breeze-link-label">{{ link.label }}</span>
                  <div class="breeze-link-actions">
                    <el-button link type="primary" size="small" @click="openDownloadUrl(link.url)">
                      打开链接
                    </el-button>
                    <el-button link size="small" @click="copyText(link.url)">复制</el-button>
                  </div>
                </div>
              </div>
              <pre class="breeze-cmd-block">{{ BREEZE_INSTALL_COMMANDS }}</pre>
              <div class="breeze-cmd-actions">
                <el-button size="small" @click="copyText(BREEZE_INSTALL_COMMANDS, '安装命令已复制')">
                  复制安装命令
                </el-button>
              </div>
            </div>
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
                : "本地模式支持音色描述生成、声音克隆与指令控制；文本里的 [笑] [叹气] 等会被演绎。可直接在上方检测环境并一键启动本地 breeze_infer 服务。"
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

<style scoped>
.breeze-local-card {
  margin-bottom: 16px;
  padding: 12px 14px;
  border: 1px solid #e1e6f3;
  border-radius: 10px;
  background: #f8faff;
}
.breeze-local-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.breeze-local-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.breeze-local-title {
  font-size: 13px;
  font-weight: 600;
  color: #303a52;
}
.breeze-status-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}
.breeze-status-pill.tone-success {
  color: #16794f;
  background: #e6f7ef;
}
.breeze-status-pill.tone-info {
  color: #2c5cc5;
  background: #e9f0ff;
}
.breeze-status-pill.tone-warning {
  color: #9a5b00;
  background: #fff4df;
}
.breeze-status-pill.tone-neutral {
  color: #657189;
  background: #eceff6;
}
.breeze-local-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.breeze-check-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.breeze-check-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.breeze-check-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.breeze-check-name {
  color: #515e79;
}
.breeze-check-tag {
  font-size: 11px;
  font-weight: 600;
  color: #b45309;
}
.breeze-check-tag.ok {
  color: #16794f;
}
.breeze-fast-row {
  margin-top: 8px;
}
.breeze-fast-row :deep(.el-checkbox__label) {
  font-size: 11.5px;
  color: #5c6882;
  white-space: normal;
  line-height: 1.4;
}
.breeze-warn-text,
.breeze-error-text {
  margin: 8px 0 0;
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.45;
}
.breeze-warn-text {
  color: #8a5300;
  background: #fff7e6;
}
.breeze-error-text {
  color: #b91c1c;
  background: #fef2f2;
}
.breeze-log-box {
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 6px;
  background: #eef2f9;
  color: #3f4b66;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.45;
  max-height: 78px;
  overflow-y: auto;
}
.breeze-log-line {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.breeze-guide-toggle-row {
  margin-top: 6px;
}
.breeze-guide-box {
  margin-top: 8px;
  padding: 10px;
  border: 1px dashed #cfd7ea;
  border-radius: 8px;
  background: #ffffff;
}
.breeze-guide-tip {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.5;
  color: #515e79;
}
.breeze-link-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
.breeze-link-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.breeze-link-label {
  color: #36415c;
}
.breeze-link-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.breeze-cmd-block {
  margin: 0;
  padding: 8px;
  border-radius: 6px;
  background: #f4f6fb;
  color: #334155;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.45;
  overflow-x: auto;
  white-space: pre;
}
.breeze-cmd-actions {
  margin-top: 6px;
  display: flex;
  justify-content: flex-end;
}
</style>
