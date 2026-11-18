import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeRoomUrl, splitLines, toCsv, defaultRule } from '../src/live-assistant/utils.ts';
import { createDefaultAssistantConfig } from '../src/live-assistant/types.ts';

test('直播间输入只接受数字房间号或抖音直播地址', () => {
  assert.equal(normalizeRoomUrl('12345'), 'https://live.douyin.com/12345');
  assert.equal(normalizeRoomUrl('https://live.douyin.com/12345?from=web'), 'https://live.douyin.com/12345');
  assert.equal(normalizeRoomUrl('https://example.com/12345'), '');
});

test('设置列表按行拆分并忽略空行', () => {
  assert.deepEqual(splitLines('第一行\n\n 第二行 \r\n'), ['第一行', '第二行']);
});

test('CSV 正确转义逗号、引号与换行', () => {
  const csv = toCsv([{ nickname: '小,明', content: '说"你好"\n欢迎' }], [
    { label: '昵称', get: (row) => row.nickname },
    { label: '内容', get: (row) => row.content },
  ]);
  assert.equal(csv, '昵称,内容\r\n"小,明","说""你好""\n欢迎"');
});

test('默认助手配置保持演练所需的安全边界', () => {
  const config = createDefaultAssistantConfig();
  assert.equal(config.autoReply, false);
  assert.equal(config.replyCooldownMs, 3000);
  assert.equal(config.maxRepliesPerMin, 12);
  // AI 回复不再有总开关：API 配置好后默认允许（AI 配置面板只留语音播报开关）
  assert.equal(config.aiTtsEnabled, true);
});

test('新规则默认包含安全限流参数', () => {
  const rule = defaultRule();
  assert.equal(rule.scope, 'chat');
  assert.equal(rule.cooldownSec, 8);
  assert.equal(rule.maxPerMin, 6);
});

test('场景默认 AI 生成要求与优先级形状', () => {
  const rule = defaultRule();
  assert.equal(rule.aiPrompt, '');
  assert.equal(rule.priority, null);
  assert.equal('replies' in rule, false, '机械话术字段已删除');
  assert.equal('replyMode' in rule, false);
});

test('AI 回复默认不发公屏，语音不受影响', () => {
  const config = createDefaultAssistantConfig();
  assert.equal(config.aiPublicScreenEnabled, false, '公屏输出默认关闭');
  assert.equal(config.aiTtsEnabled, true, '语音不受公屏开关影响');
});

test('默认助手配置为迁移后形状：主动暖场与人格设定', () => {
  const config = createDefaultAssistantConfig();
  assert.equal(config.warmupEnabled, false);
  assert.equal(config.warmupTtsEnabled, false);
  assert.equal(config.liveScenario, '');
  assert.equal(config.companionStyle, 'balanced');
  assert.equal(config.aiPerformanceEnabled, false);
  assert.equal(config.configVersion, 4);
  assert.equal('warmupAiPrompt' in config, false, '暖场提示词已删除，暖场与 AI 回复统一走人格设定');
  assert.equal('warmupScenario' in config, false, '场景描述并入人格设定（liveScenario）');
  assert.equal('warmupMechanicalEnabled' in config, false, '旧机械暖场字段已删除');
  assert.equal('warmupPresets' in config, false, '固定暖场话术池已删除');
  assert.equal('mechanicalEnabled' in config, false);
});

test('默认配置包含统一主题列表（阶段四）', () => {
  const config = createDefaultAssistantConfig();
  assert.equal(config.newsCollector.autoCollect, false);
  assert.equal(config.newsCollector.intervalMin, 30);
  assert.equal(config.newsCollector.entryTtlHours, 12);
  assert.equal(config.newsCollector.maxEntriesPerTopic, 10);
  assert.equal('modelOverride' in config.newsCollector, false, '收集统一使用 AI 配置的模型');
  assert.equal('topics' in config, false, '旧话题预设字段已删除，统一为主题列表');
  // 7 个预置 AI 资讯主题（含历史、情感）
  const topics = config.newsCollector.topics;
  assert.equal(topics.length, 7);
  assert.ok(topics.every((topic) => topic.kind === 'news'), '全部为 AI 收集主题');
  for (const topic of topics) {
    assert.ok(topic.id);
    assert.ok(topic.name);
    assert.ok(topic.keywords.length > 0);
    assert.equal(topic.enabled, true);
    assert.ok(topic.weight > 0);
  }
  const ids = topics.map((topic) => topic.id);
  assert.deepEqual(ids, ['esports', 'gaming', 'ent', 'tech', 'sports', 'history', 'emotion']);
});
