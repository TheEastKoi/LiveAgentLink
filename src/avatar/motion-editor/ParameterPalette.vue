<script setup lang="ts">
import { computed, ref } from "vue";
import {
  describeMotionParam,
  groupMotionParams,
  motionParamLabel,
  type EditableParam,
  type MotionParamCategory,
} from "./core/params";

const props = defineProps<{
  params: EditableParam[];
  activeIds: string[];
}>();

const emit = defineEmits<{
  select: [param: EditableParam];
}>();

const search = ref("");
const collapsed = ref<Set<MotionParamCategory>>(new Set(["face", "advanced"]));
const active = computed(() => new Set(props.activeIds));

const groups = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  return groupMotionParams(props.params).map((group) => ({
    ...group,
    params: keyword
      ? group.params.filter((param) =>
          [motionParamLabel(param), param.name, param.id, describeMotionParam(param)]
            .join(" ")
            .toLowerCase()
            .includes(keyword),
        )
      : group.params,
  })).filter((group) => group.params.length > 0);
});

function toggleGroup(id: MotionParamCategory): void {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsed.value = next;
}

function isCollapsed(id: MotionParamCategory): boolean {
  return !search.value.trim() && collapsed.value.has(id);
}
</script>

<template>
  <aside class="motion-params">
    <div class="motion-guide">
      <div class="motion-guide-title"><span>快速上手</span><span class="motion-guide-badge">不是骨架</span></div>
      <p>点击部位会自动加入一组轻动关键帧并试播。关键帧记录某时刻的参数值，两点之间会自动补间；也可以双击轨道自行添加。</p>
      <div class="motion-guide-steps"><span>1 选部位</span><i>→</i><span>2 自动试播</span><i>→</i><span>3 微调导出</span></div>
    </div>
    <el-input v-model="search" size="small" placeholder="搜索部位、作用或参数 ID" clearable />
    <div class="motion-param-list">
      <section v-for="group in groups" :key="group.id" class="motion-param-group">
        <button class="motion-param-group-head" type="button" @click="toggleGroup(group.id)">
          <span class="motion-part-icon">{{ group.icon }}</span>
          <span class="motion-part-heading">
            <strong>{{ group.label }}</strong>
            <small>{{ group.description }}</small>
          </span>
          <span class="motion-part-count">{{ group.params.length }}</span>
          <span class="motion-part-arrow" :class="{ collapsed: isCollapsed(group.id) }">⌄</span>
        </button>
        <div v-show="!isCollapsed(group.id)" class="motion-param-group-items">
          <button
            v-for="param in group.params"
            :key="param.id"
            class="motion-param"
            :class="{ active: active.has(param.id) }"
            :title="describeMotionParam(param)"
            @click="emit('select', param)"
          >
            <span class="motion-param-topline">
              <span class="motion-param-name">{{ motionParamLabel(param) }}</span>
              <span v-if="active.has(param.id)" class="motion-param-added">已添加</span>
              <span v-else class="motion-param-add">＋</span>
            </span>
            <span class="motion-param-id">
              <template v-if="motionParamLabel(param) !== param.name">{{ param.name }} · </template>{{ param.id }}
            </span>
            <span class="motion-param-description">{{ describeMotionParam(param) }}</span>
          </button>
        </div>
      </section>
      <p v-if="!groups.length" class="motion-empty">没有匹配的控制项，换个部位名称试试</p>
    </div>
  </aside>
</template>

<style scoped>
.motion-params {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.motion-guide {
  padding: 10px 11px;
  border: 1px solid #e2defc;
  border-radius: 10px;
  background: linear-gradient(135deg, #f8f6ff, #f3f7ff);
}
.motion-guide-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #5145a8;
  font-size: 12px;
  font-weight: 700;
}
.motion-guide-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: #e9e4ff;
  color: #7468b7;
  font-size: 10px;
  font-weight: 500;
}
.motion-guide p {
  margin: 6px 0 8px;
  color: #65708a;
  font-size: 11px;
  line-height: 1.55;
}
.motion-guide-steps {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 3px;
  color: #6257ad;
  font-size: 10px;
}
.motion-guide-steps i {
  color: #b0a8d5;
  font-style: normal;
}
.motion-param-list {
  overflow: auto;
  flex: 1;
  min-height: 0;
  border: 1px solid #eef1f7;
  border-radius: 10px;
  padding: 6px;
  background: #fff;
}
.motion-param-group + .motion-param-group {
  margin-top: 5px;
}
.motion-param-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 6px;
  border: 0;
  border-radius: 8px;
  background: #f7f8fc;
  text-align: left;
  cursor: pointer;
}
.motion-param-group-head:hover {
  background: #f2f0fc;
}
.motion-part-icon {
  display: grid;
  place-items: center;
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: #ebe7ff;
  color: #6759bd;
  font-size: 12px;
  font-weight: 700;
}
.motion-part-heading {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}
.motion-part-heading strong {
  color: #38425a;
  font-size: 12px;
}
.motion-part-heading small {
  overflow: hidden;
  color: #929bad;
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.motion-part-count {
  color: #9ba3b4;
  font-size: 10px;
}
.motion-part-arrow {
  color: #8c95a9;
  font-size: 14px;
  transition: transform 0.15s;
}
.motion-part-arrow.collapsed {
  transform: rotate(-90deg);
}
.motion-param-group-items {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px 0 2px;
}
.motion-param {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.motion-param:hover {
  background: #f6f7fb;
}
.motion-param.active {
  border-color: #ddd7ff;
  background: #f7f5ff;
}
.motion-param-topline {
  display: flex;
  align-items: center;
  gap: 5px;
}
.motion-param-name {
  flex: 1;
  color: #2b3345;
  font-size: 12px;
  font-weight: 600;
}
.motion-param-id {
  overflow: hidden;
  color: #98a2b5;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.motion-param-description {
  display: -webkit-box;
  overflow: hidden;
  color: #7c8699;
  font-size: 10px;
  line-height: 1.45;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.motion-param-added {
  color: #7567cf;
  font-size: 9px;
}
.motion-param-add {
  color: #a49abf;
  font-size: 13px;
}
.motion-empty {
  margin: 16px 4px;
  color: #98a2b5;
  font-size: 12px;
  text-align: center;
}
</style>
