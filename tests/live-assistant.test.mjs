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
