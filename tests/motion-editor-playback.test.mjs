// 动作编排公共播放链路回归：删除专用模板不能影响 AI 草稿和现有动作预览。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/avatar/motion-editor/MotionEditor.vue", import.meta.url), "utf8");

test("手动预览帧必须绕过同频限帧，避免时间轴推进但人物不渲染", () => {
  const watcher = source.match(/watch\(\s*\[playhead, curves\],[\s\S]*?\{ deep: true \},?\s*\);/)?.[0];
  assert.ok(watcher, "必须保留播放头与曲线的公共预览监听");
  assert.match(watcher, /renderPreviewNow\(\)/, "每个手动预览帧都要真正提交渲染");
  assert.doesNotMatch(watcher, /player\?\.update\(\)/, "30Hz 播放定时器不能再次经过 30fps 限帧");
});

test("AI 试播、现有动作和传输按钮继续共用公共播放状态", () => {
  assert.match(source, /function previewAiMotion\(\): void \{[\s\S]*?startPlaybackTimer\(\);[\s\S]*?\}/);
  assert.match(source, /function importMotion\(name: string\): Promise<void>/);
  assert.match(source, /function togglePlay\(\): void \{[\s\S]*?startPlaybackTimer\(\);[\s\S]*?\}/);
  assert.doesNotMatch(source, /actionTemplates|applyActionTemplate/, "已删除的专用模板不得重新混入公共播放逻辑");
});
