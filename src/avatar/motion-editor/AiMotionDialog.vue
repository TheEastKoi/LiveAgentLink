<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { ElMessage } from "element-plus";

import type { AiMotionChatMessage, AiMotionGeneratePayload } from "./core/ai-motion";

interface VisualAttachment {
  id: string;
  kind: "image" | "video";
  name: string;
  preview: string;
  images: string[];
}

const props = defineProps<{
  modelValue: boolean;
  busy: boolean;
  messages: AiMotionChatMessage[];
  draftReady: boolean;
  hasMotion: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  generate: [payload: AiMotionGeneratePayload];
  preview: [];
}>();

const prompt = ref("");
const mode = ref<"create" | "modify">("create");
const attachments = ref<VisualAttachment[]>([]);
const processing = ref(false);
const fileInput = ref<HTMLInputElement>();
const messageList = ref<HTMLDivElement>();
const examples = [
  { text: "8 秒循环，左右挥臂，配合轻微摆胯和点头", mode: "create" as const },
  { text: "创建一组元气打招呼动作，先挥手再双手展开", mode: "create" as const },
  { text: "让当前动作幅度小一点，速度放慢一些", mode: "modify" as const },
];

const canSend = computed(() =>
  !props.busy && !processing.value && (Boolean(prompt.value.trim()) || attachments.value.length > 0),
);
const visualCount = computed(() => attachments.value.reduce((total, item) => total + item.images.length, 0));

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) mode.value = props.hasMotion ? "modify" : "create";
  },
);

watch(
  () => [props.messages.length, props.busy, props.modelValue],
  async () => {
    if (!props.modelValue) return;
    await nextTick();
    if (messageList.value) messageList.value.scrollTop = messageList.value.scrollHeight;
  },
);

function canvasJpeg(source: CanvasImageSource, width: number, height: number, maxSide: number): string {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前客户端无法处理图片");
  context.fillStyle = "#f7f8fc";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.82);
}

async function imageAttachment(file: File): Promise<VisualAttachment> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const jpeg = canvasJpeg(image, image.naturalWidth, image.naturalHeight, 960);
    return { id: crypto.randomUUID(), kind: "image", name: file.name, preview: jpeg, images: [jpeg] };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function waitFor(target: HTMLMediaElement, event: "loadedmetadata" | "seeked"): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error("视频读取超时")), 15000);
    const finish = (error?: Error) => {
      window.clearTimeout(timeout);
      target.removeEventListener(event, success);
      target.removeEventListener("error", failure);
      if (error) reject(error);
      else resolve();
    };
    const success = () => finish();
    const failure = () => finish(new Error("视频解码失败，请换常见 MP4 格式"));
    target.addEventListener(event, success, { once: true });
    target.addEventListener("error", failure, { once: true });
  });
}

/** 首版只让视觉模型看时间有序的 4 帧，不宣称是逐帧骨骼动捕。 */
async function videoAttachment(file: File): Promise<VisualAttachment> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.src = url;
    await waitFor(video, "loadedmetadata");
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth) {
      throw new Error("无法读取视频时长或画面");
    }
    const images: string[] = [];
    for (const ratio of [0.06, 0.35, 0.65, 0.92]) {
      const seek = waitFor(video, "seeked");
      video.currentTime = Math.min(Math.max(0, video.duration - 0.05), video.duration * ratio);
      await seek;
      images.push(canvasJpeg(video, video.videoWidth, video.videoHeight, 768));
    }
    video.removeAttribute("src");
    video.load();
    return { id: crypto.randomUUID(), kind: "video", name: file.name, preview: images[0], images };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function onFilesPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = "";
  if (!files.length || processing.value) return;
  processing.value = true;
  try {
    for (const file of files) {
      const isImage = file.type.startsWith("image/");
      const isVideo = file.type.startsWith("video/");
      if (!isImage && !isVideo) {
        ElMessage.warning(`${file.name} 不是支持的图片或视频`);
        continue;
      }
      if (file.size > (isImage ? 12 : 100) * 1024 * 1024) {
        ElMessage.warning(`${file.name} 超过大小限制（图片 12 MB，视频 100 MB）`);
        continue;
      }
      const needed = isVideo ? 4 : 1;
      if (visualCount.value + needed > 8) {
        ElMessage.warning("每次最多保留 8 张视觉参考，请先移除部分附件");
        break;
      }
      try {
        attachments.value.push(isVideo ? await videoAttachment(file) : await imageAttachment(file));
      } catch (error) {
        ElMessage.error(`${file.name} 处理失败：${String(error)}`);
      }
    }
  } finally {
    processing.value = false;
  }
}

function send(): void {
  if (!canSend.value) return;
  const text = prompt.value.trim() || "参考附件中的姿态与动作顺序，创建自然、可循环的动作";
  emit("generate", {
    prompt: text,
    images: attachments.value.flatMap((item) => item.images),
    attachmentNames: attachments.value.map((item) => item.name),
    mode: mode.value === "modify" && props.hasMotion ? "modify" : "create",
  });
  prompt.value = "";
}

function chooseExample(example: (typeof examples)[number]): void {
  prompt.value = example.text;
  if (example.mode === "modify" && props.hasMotion) mode.value = "modify";
}

function onEnter(event: KeyboardEvent): void {
  if (event.shiftKey || event.isComposing) return;
  event.preventDefault();
  send();
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="AI 创建动作"
    width="720px"
    class="ai-motion-dialog"
    :close-on-click-modal="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="ai-motion-intro">
      <strong>描述你想看的动作，AI 会生成可编辑的参数曲线。</strong>
      <span>请先选择新建或修改。生成只替换当前草稿，不会自动导出。</span>
    </div>
    <div class="ai-motion-mode">
      <el-radio-group v-model="mode" size="small" :disabled="busy">
        <el-radio-button value="create">新建动作</el-radio-button>
        <el-radio-button value="modify" :disabled="!hasMotion">修改当前</el-radio-button>
      </el-radio-group>
      <span>{{ mode === "create" ? "不读取当前时间轴，避免把上一动作带进来" : "携带当前时间轴，保留无关曲线并调整相关部位" }}</span>
    </div>

    <div ref="messageList" class="ai-motion-messages">
      <div v-if="!messages.length" class="ai-motion-welcome">
        <span class="ai-motion-spark">✦</span>
        <strong>从一句描述开始</strong>
        <p>我会只使用当前模型支持的部位参数。腿部是否能单独运动，取决于模型制作方式。</p>
      </div>
      <div
        v-for="message in messages"
        :key="message.id"
        class="ai-motion-message"
        :class="[message.role, { error: message.error }]"
      >
        <span class="ai-motion-avatar">{{ message.role === "assistant" ? "AI" : "我" }}</span>
        <p>{{ message.text }}</p>
      </div>
      <div v-if="busy" class="ai-motion-message assistant">
        <span class="ai-motion-avatar">AI</span>
        <p class="ai-motion-thinking"><i></i><i></i><i></i><span>正在设计动作并校验参数，可能需要一分钟</span></p>
      </div>
    </div>

    <div v-if="!messages.length" class="ai-motion-examples">
      <button v-for="example in examples" :key="example.text" type="button" @click="chooseExample(example)">{{ example.text }}</button>
    </div>

    <div v-if="attachments.length" class="ai-motion-attachments">
      <div v-for="item in attachments" :key="item.id" class="ai-motion-attachment">
        <img :src="item.preview" :alt="item.name" />
        <span :title="item.name">{{ item.name }}</span>
        <small>{{ item.kind === "video" ? "视频 · 4 帧" : "图片" }}</small>
        <button type="button" title="移除附件" :disabled="busy" @click="attachments = attachments.filter((other) => other.id !== item.id)">×</button>
      </div>
    </div>

    <div class="ai-motion-compose">
      <textarea
        v-model="prompt"
        :disabled="busy"
        rows="3"
        maxlength="2000"
        :placeholder="mode === 'create' ? '例如：新建一组 4 秒的双手欢迎动作……' : '例如：当前动作幅度小一点，速度放慢一些……'"
        @keydown.enter="onEnter"
      ></textarea>
      <div class="ai-motion-compose-bar">
        <div>
          <el-button size="small" :disabled="busy || processing" @click="fileInput?.click()">
            {{ processing ? "正在读取附件…" : "＋ 图片 / 视频" }}
          </el-button>
          <input
            ref="fileInput"
            type="file"
            accept="image/*,video/*"
            multiple
            class="ai-motion-file"
            @change="onFilesPicked"
          />
          <span class="ai-motion-limit">{{ visualCount }}/8 张参考</span>
        </div>
        <el-button v-if="draftReady && !busy" size="small" @click="emit('preview')">查看并试播</el-button>
        <el-button type="primary" size="small" :loading="busy" :disabled="!canSend" @click="send">
          {{ mode === "create" ? "生成新动作" : "生成修改" }}
        </el-button>
      </div>
    </div>
    <p class="ai-motion-note">
      视频附件仅抽取 4 个关键帧供 AI 理解动作顺序，不是完整视频动捕。带附件时需要当前 AI 服务支持视觉输入；若不支持，请换视觉模型或移除附件。Enter 发送，Shift + Enter 换行。
    </p>
  </el-dialog>
</template>

<style scoped>
.ai-motion-intro {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px 12px;
  border: 1px solid #e4defc;
  border-radius: 10px;
  background: #f8f6ff;
  color: #655a91;
  font-size: 12px;
  line-height: 1.55;
}
.ai-motion-intro strong {
  color: #514477;
}
.ai-motion-mode {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
}
.ai-motion-mode > span {
  color: #7b8496;
  font-size: 11px;
  line-height: 1.5;
}
.ai-motion-messages {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: min(38vh, 330px);
  min-height: 210px;
  margin: 14px 0 10px;
  padding: 4px 5px 4px 1px;
  overflow-y: auto;
}
.ai-motion-welcome {
  margin: auto;
  padding: 20px;
  color: #7b8496;
  text-align: center;
}
.ai-motion-welcome strong {
  display: block;
  margin: 5px 0;
  color: #424b61;
}
.ai-motion-welcome p {
  max-width: 390px;
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
}
.ai-motion-spark {
  color: #7969d5;
  font-size: 28px;
}
.ai-motion-message {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.ai-motion-message.user {
  flex-direction: row-reverse;
}
.ai-motion-message p {
  max-width: 82%;
  margin: 0;
  padding: 9px 12px;
  border-radius: 4px 12px 12px;
  background: #f3f5f9;
  color: #434c60;
  font-size: 12px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ai-motion-message.user p {
  border-radius: 12px 4px 12px 12px;
  background: #7567cf;
  color: #fff;
}
.ai-motion-message.error p {
  background: #fff1f0;
  color: #b34c4c;
}
.ai-motion-avatar {
  display: grid;
  place-items: center;
  flex: 0 0 27px;
  width: 27px;
  height: 27px;
  border-radius: 9px;
  background: #e9e4ff;
  color: #6a5bb9;
  font-size: 10px;
  font-weight: 700;
}
.ai-motion-message.user .ai-motion-avatar {
  background: #e9edf4;
  color: #6b7486;
}
.ai-motion-examples {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
  overflow-x: auto;
}
.ai-motion-examples button {
  flex: 0 0 auto;
  padding: 5px 9px;
  border: 1px solid #e5e2f1;
  border-radius: 999px;
  background: #fff;
  color: #766d8e;
  font-size: 10px;
  cursor: pointer;
}
.ai-motion-examples button:hover {
  border-color: #bdb2ea;
  background: #faf8ff;
}
.ai-motion-attachments {
  display: flex;
  gap: 8px;
  margin-bottom: 9px;
  overflow-x: auto;
}
.ai-motion-attachment {
  position: relative;
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  flex: 0 0 180px;
  gap: 1px 7px;
  padding: 6px 20px 6px 6px;
  border: 1px solid #e6e8f0;
  border-radius: 8px;
}
.ai-motion-attachment img {
  grid-row: 1 / 3;
  width: 42px;
  height: 42px;
  border-radius: 5px;
  object-fit: cover;
}
.ai-motion-attachment span {
  overflow: hidden;
  color: #525b6d;
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-motion-attachment small {
  color: #959dad;
  font-size: 9px;
}
.ai-motion-attachment button {
  position: absolute;
  top: 3px;
  right: 4px;
  border: 0;
  background: transparent;
  color: #9ba2b0;
  cursor: pointer;
}
.ai-motion-compose {
  overflow: hidden;
  border: 1px solid #dcdfea;
  border-radius: 12px;
  background: #fff;
}
.ai-motion-compose:focus-within {
  border-color: #a99bdf;
  box-shadow: 0 0 0 2px #f0ecff;
}
.ai-motion-compose textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 76px;
  padding: 11px 12px;
  resize: vertical;
  border: 0;
  outline: 0;
  color: #374055;
  font: inherit;
  font-size: 12px;
  line-height: 1.6;
}
.ai-motion-compose-bar,
.ai-motion-compose-bar > div {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ai-motion-compose-bar {
  justify-content: flex-end;
  padding: 7px 9px;
  background: #fafbfc;
}
.ai-motion-compose-bar > div {
  margin-right: auto;
}
.ai-motion-file {
  display: none;
}
.ai-motion-limit {
  color: #9aa2b2;
  font-size: 10px;
}
.ai-motion-note {
  margin: 8px 2px 0;
  color: #929aab;
  font-size: 10px;
  line-height: 1.55;
}
.ai-motion-thinking {
  display: flex;
  align-items: center;
  gap: 4px;
}
.ai-motion-thinking i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #9385d1;
  animation: ai-motion-pulse 1s infinite alternate;
}
.ai-motion-thinking i:nth-child(2) { animation-delay: 0.2s; }
.ai-motion-thinking i:nth-child(3) { animation-delay: 0.4s; }
.ai-motion-thinking span { margin-left: 5px; }
@keyframes ai-motion-pulse {
  to { opacity: 0.25; transform: translateY(-2px); }
}
@media (max-width: 760px) {
  .ai-motion-compose-bar { flex-wrap: wrap; }
  .ai-motion-compose-bar > div { width: 100%; }
}
</style>
