<script setup lang="ts">
import { ref } from "vue";

import { stemOf, type Live2dLinkage } from "../avatar/link";
import {
  encodeGestureAction,
  encodeMotionAction,
  type AiAllowDraft,
} from "../avatar/acting/allowlist";
import type { ActingChannel } from "../avatar/acting/types";
import type { Live2dModelInfo } from "../types";

export type EditorAssetMode = "expression" | "emotion" | "motion" | "dance";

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
  { channel: "earL", label: "左耳" },
  { channel: "earR", label: "右耳" },
  { channel: "breath", label: "呼吸" },
];

defineProps<{
  linkageDraft: Live2dLinkage;
  aiAllowDraft: AiAllowDraft;
  currentModel: Live2dModelInfo | null;
  expressionOptions: string[];
  motionOptions: string[];
  danceOptions: { id: string; name: string }[];
  dancePlaying: boolean;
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
  "preview-expression": [name: string];
  "preview-motion": [rel: string];
  "preview-dance": [danceId: string];
  "stop-dance": [];
  "reset-expression": [];
  "reset-avatar": [];
  "open-editor": [mode: EditorAssetMode];
}>();

const bindingsOpen = ref(false);
</script>

<template>
  <section class="panel acting-panel">
    <div class="panel-header">
      <div>
        <h2 class="panel-title">AI 拟人驱动</h2>
        <p class="panel-subtitle">
          {{ currentModel ? `当前皮肤：${currentModel.name}` : "先在上方选择一个皮肤" }}
        </p>
      </div>
      <div class="panel-head-switches acting-head-actions">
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
        <el-button
          size="small"
          text
          :disabled="!currentModel"
          @click="emit('reset-expression')"
          >重置表情</el-button
        >
        <el-button
          size="small"
          plain
          :disabled="!currentModel"
          @click="emit('reset-avatar')"
          >初始化人物</el-button
        >
      </div>
    </div>
    <div class="panel-body">
      <template v-if="currentModel">
        <label class="form-label">表情（{{ currentModel.expressions.length }}）</label>
        <div class="chip-group">
          <button
            v-for="rel in currentModel.expressions"
            :key="rel"
            type="button"
            class="action-chip"
            @click="emit('preview-expression', stemOf(rel))"
          >
            {{ stemOf(rel) }}
          </button>
          <span v-if="!currentModel.expressions.length" class="field-help"
            >该皮肤没有表情文件（.exp3.json）</span
          >
          <button
            type="button"
            class="action-chip add-chip"
            title="跳转到动作编排新建或编辑表情"
            @click="emit('open-editor', 'expression')"
          >
            ＋
          </button>
        </div>
        <label class="form-label chip-gap">情绪（{{ emotionOptions.length }}）</label>
        <div class="chip-group">
          <button
            v-for="emo in emotionOptions"
            :key="emo.value"
            type="button"
            class="action-chip acting-demo"
            @click="emit('trigger-demo', emo.value, 'none')"
          >
            {{ emo.label }}
          </button>
          <button
            type="button"
            class="action-chip add-chip"
            title="跳转到动作编排新建或编辑情绪"
            @click="emit('open-editor', 'emotion')"
          >
            ＋
          </button>
        </div>
        <label class="form-label chip-gap"
          >动作（{{ currentModel.motions.length + gestureOptions.length }}）</label
        >
        <div class="chip-group">
          <button
            v-for="rel in currentModel.motions"
            :key="rel"
            type="button"
            class="action-chip motion"
            @click="emit('preview-motion', rel)"
          >
            {{ stemOf(rel) }}
          </button>
          <button
            v-for="gest in gestureOptions"
            :key="gest.value"
            type="button"
            class="action-chip motion acting-demo"
            @click="emit('trigger-demo', 'neutral', gest.value)"
          >
            {{ gest.label }}
          </button>
          <button
            type="button"
            class="action-chip motion add-chip"
            title="跳转到动作编排新建或编辑动作"
            @click="emit('open-editor', 'motion')"
          >
            ＋
          </button>
        </div>
        <label class="form-label chip-gap">舞蹈（{{ danceOptions.length }}）</label>
        <div class="chip-group">
          <button
            v-for="dance in danceOptions"
            :key="dance.id"
            type="button"
            class="action-chip dance-chip"
            title="点击立即同步播放视频舞蹈"
            @click="emit('preview-dance', dance.id)"
          >
            <i>舞</i>{{ dance.name }}
          </button>
          <button
            v-if="dancePlaying"
            type="button"
            class="action-chip stop-dance-chip"
            title="停止当前舞蹈并恢复 Live2D 站姿"
            @click="emit('stop-dance')"
          >
            ■ 停止舞蹈
          </button>
          <span v-if="!danceOptions.length" class="field-help"
            >暂无视频舞蹈，点右侧 ＋ 前往编排导入</span
          >
          <button
            type="button"
            class="action-chip dance-chip add-chip"
            title="跳转到动作编排 → 舞蹈工作台制作或导入视频舞蹈"
            @click="emit('open-editor', 'dance')"
          >
            ＋
          </button>
        </div>
      </template>
      <div v-else class="empty-state compact">
        <strong>未选择皮肤</strong>
        <p>选择皮肤后即可在这里点按预览表情、情绪与动作</p>
      </div>
      <div class="acting-config-block">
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
            <span>情绪</span>
            <el-select
              v-model="aiAllowDraft.emotions"
              multiple
              collapse-tags
              class="linkage-select"
              placeholder="允许的情绪"
              :disabled="!currentModel"
              @change="emit('save-ai-allow')"
            >
              <el-option
                v-for="emo in emotionOptions"
                :key="emo.value"
                :value="emo.value"
                :label="emo.label"
              />
            </el-select>
          </label>
          <label class="ai-allow-field">
            <span>动作</span>
            <el-select
              v-model="aiAllowDraft.actions"
              multiple
              collapse-tags
              class="linkage-select"
              placeholder="允许的动作"
              :disabled="!currentModel"
              @change="emit('save-ai-allow')"
            >
              <el-option-group v-if="motionOptions.length" label="皮肤动作">
                <el-option
                  v-for="name in motionOptions"
                  :key="encodeMotionAction(name)"
                  :value="encodeMotionAction(name)"
                  :label="name"
                />
              </el-option-group>
              <el-option-group label="内置动作">
                <el-option
                  v-for="gest in gestureOptions"
                  :key="encodeGestureAction(gest.value)"
                  :value="encodeGestureAction(gest.value)"
                  :label="gest.label"
                />
              </el-option-group>
            </el-select>
          </label>
          <label class="ai-allow-field">
            <span>舞蹈</span>
            <el-select
              v-model="aiAllowDraft.dances"
              multiple
              collapse-tags
              class="linkage-select"
              placeholder="允许的舞蹈"
              :disabled="!currentModel"
              @change="emit('save-ai-allow')"
            >
              <el-option
                v-for="dance in danceOptions"
                :key="dance.name"
                :value="dance.name"
                :label="dance.name"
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
          <el-checkbox v-model="linkageDraft.acting.channels.ears" @change="emit('save-linkage')"
            >耳朵</el-checkbox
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
      </div>
    </div>
  </section>
</template>
