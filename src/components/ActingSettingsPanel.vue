<script setup lang="ts">
import { ref } from "vue";

import type { ActingChannel } from "../avatar/acting/types";
import type { Live2dLinkage } from "../avatar/link";
import type { Live2dModelInfo } from "../types";

const ACTING_CHANNEL_LABELS: { channel: ActingChannel; label: string }[] = [
  { channel: "mouthForm", label: "嘴形" },
  { channel: "gazeX", label: "视线 X" },
  { channel: "gazeY", label: "视线 Y" },
  { channel: "eyeOpenL", label: "左眼开合" },
  { channel: "eyeOpenR", label: "右眼开合" },
  { channel: "browY_L", label: "左眉高" },
  { channel: "browY_R", label: "右眉高" },
  { channel: "browAngle_L", label: "左眉角" },
  { channel: "browAngle_R", label: "右眉角" },
  { channel: "browForm_L", label: "左眉形" },
  { channel: "browForm_R", label: "右眉形" },
  { channel: "headYaw", label: "头部左右" },
  { channel: "headPitch", label: "头部俯仰" },
  { channel: "headRoll", label: "头部倾斜" },
  { channel: "bodyYaw", label: "身体左右" },
  { channel: "bodyRoll", label: "身体倾斜" },
  { channel: "breath", label: "呼吸" },
];

defineProps<{
  linkageDraft: Live2dLinkage;
  aiAllowDraft: { expressions: string[]; motions: string[] };
  currentModel: Live2dModelInfo | null;
  expressionOptions: string[];
  motionOptions: string[];
  actingCatalog: string[];
  actingBindings: Record<string, string>;
  emotionOptions: { value: string; label: string }[];
  gestureOptions: { value: string; label: string }[];
}>();

const emit = defineEmits<{
  "save-linkage": [];
  "save-ai-allow": [];
  "save-acting-bindings": [];
  "trigger-demo": [emotion: string, gesture: string];
}>();

const bindingsOpen = ref(false);
</script>

<template>
  <section class="panel">
    <div class="panel-header">
      <div>
        <h2 class="panel-title">AI 拟人驱动</h2>
      </div>
      <div class="panel-head-switches">
        <label class="head-switch"
          >预设表情AI调度<el-switch
            v-model="linkageDraft.presetAiDispatch"
            size="small"
            @change="emit('save-linkage')"
        /></label>
        <label class="head-switch"
          >启用 AI 拟人<el-switch
            v-model="linkageDraft.acting.enabled"
            size="small"
            @change="emit('save-linkage')"
        /></label>
        <label class="head-switch"
          >待机生命感<el-switch
            v-model="linkageDraft.acting.idleLifeEnabled"
            size="small"
            @change="emit('save-linkage')"
        /></label>
      </div>
    </div>
    <div class="panel-body">
      <div class="linkage-row">
        <div>
          <strong>AI 表演允许清单</strong>
        </div>
        <div class="ai-allow-selects">
          <label class="ai-allow-field">
            <span>表情</span>
            <el-select
              v-model="aiAllowDraft.expressions"
              multiple
              collapse-tags
              class="linkage-select"
              placeholder="允许的表情"
              :disabled="!currentModel"
              @change="emit('save-ai-allow')"
            >
              <el-option
                v-for="name in expressionOptions"
                :key="name"
                :value="name"
                :label="name"
              />
            </el-select>
          </label>
          <label class="ai-allow-field">
            <span>行为</span>
            <el-select
              v-model="aiAllowDraft.motions"
              multiple
              collapse-tags
              class="linkage-select"
              placeholder="允许的动作"
              :disabled="!currentModel"
              @change="emit('save-ai-allow')"
            >
              <el-option
                v-for="name in motionOptions"
                :key="name"
                :value="name"
                :label="name"
              />
            </el-select>
          </label>
        </div>
      </div>
      <div class="linkage-row">
        <div>
          <strong>总强度</strong>
        </div>
        <div class="strength-control">
          <el-slider
            v-model="linkageDraft.acting.intensity"
            :min="0"
            :max="1"
            :step="0.05"
            @change="emit('save-linkage')"
          />
          <span class="strength-value">{{ Math.round(linkageDraft.acting.intensity * 100) }}%</span>
        </div>
      </div>
      <div class="linkage-row">
        <div>
          <strong>通道开关</strong>
        </div>
        <div class="channel-toggles">
          <el-checkbox v-model="linkageDraft.acting.channels.blink" @change="emit('save-linkage')"
            >眨眼</el-checkbox
          >
          <el-checkbox v-model="linkageDraft.acting.channels.gaze" @change="emit('save-linkage')"
            >视线</el-checkbox
          >
          <el-checkbox v-model="linkageDraft.acting.channels.brows" @change="emit('save-linkage')"
            >眉毛</el-checkbox
          >
          <el-checkbox
            v-model="linkageDraft.acting.channels.mouthForm"
            @change="emit('save-linkage')"
            >嘴形</el-checkbox
          >
          <el-checkbox v-model="linkageDraft.acting.channels.head" @change="emit('save-linkage')"
            >头部</el-checkbox
          >
          <el-checkbox v-model="linkageDraft.acting.channels.body" @change="emit('save-linkage')"
            >身体</el-checkbox
          >
          <el-checkbox v-model="linkageDraft.acting.channels.breath" @change="emit('save-linkage')"
            >呼吸</el-checkbox
          >
        </div>
      </div>
      <div class="linkage-row">
        <div>
          <strong>参数绑定</strong>
        </div>
        <div class="binding-head">
          <span class="binding-hint">默认按标准参数名自动匹配，皮肤命名不同时才需手动指定</span>
          <el-button size="small" plain @click="bindingsOpen = !bindingsOpen">
            {{ bindingsOpen ? "收起" : "手动绑定" }}
          </el-button>
        </div>
      </div>
      <div v-if="bindingsOpen" class="binding-list">
        <label v-for="entry in ACTING_CHANNEL_LABELS" :key="entry.channel" class="binding-row">
          <span>{{ entry.label }}</span>
          <el-select
            v-model="actingBindings[entry.channel]"
            size="small"
            clearable
            filterable
            placeholder="自动"
            :disabled="!actingCatalog.length"
            @change="emit('save-acting-bindings')"
          >
            <el-option v-for="id in actingCatalog" :key="id" :value="id" :label="id" />
          </el-select>
        </label>
      </div>
      <div class="linkage-row">
        <div>
          <strong>情绪演示</strong>
        </div>
        <div class="demo-chips">
          <button
            v-for="emo in emotionOptions"
            :key="emo.value"
            type="button"
            class="action-chip"
            :disabled="!currentModel"
            @click="emit('trigger-demo', emo.value, 'none')"
          >
            {{ emo.label }}
          </button>
        </div>
      </div>
      <div class="linkage-row">
        <div>
          <strong>动作演示</strong>
        </div>
        <div class="demo-chips">
          <button
            v-for="gest in gestureOptions"
            :key="gest.value"
            type="button"
            class="action-chip motion"
            :disabled="!currentModel"
            @click="emit('trigger-demo', 'neutral', gest.value)"
          >
            {{ gest.label }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
