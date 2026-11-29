// 动作编排公共播放链路回归：删除专用模板不能影响 AI 草稿和现有动作预览。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { filterBoundEditableParams } from "../src/avatar/motion-editor/core/params.ts";
import { parseExp3, serializeExp3 } from "../src/avatar/motion-editor/core/exp3.ts";
import { normalizeCustomEmotions } from "../src/avatar/link.ts";
import { CUBISM_INITIAL_MEMORY_BYTES, installLive2dFrameHooks, parseSingleInputPhysicsProxies } from "../src/avatar/live2d.ts";
import { AvatarPlayback } from "../src/avatar/playback.ts";

const source = readFileSync(new URL("../src/avatar/motion-editor/MotionEditor.vue", import.meta.url), "utf8");
const live2dSource = readFileSync(new URL("../src/avatar/live2d.ts", import.meta.url), "utf8");
const stagePreviewSource = readFileSync(new URL("../src/avatar/StagePreview.vue", import.meta.url), "utf8");
const avatarWindowSource = readFileSync(new URL("../src/avatar/AvatarWindow.vue", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
const actingPanelSource = readFileSync(new URL("../src/components/ActingSettingsPanel.vue", import.meta.url), "utf8");

test("手动预览帧必须绕过同频限帧，避免时间轴推进但人物不渲染", () => {
  const watcher = source.match(/watch\(\s*\[playhead,\s*curves[^\]]*\],[\s\S]*?\{ deep: true \},?\s*\);/)?.[0];
  assert.ok(watcher, "必须保留播放头与曲线的公共预览监听");
  assert.match(watcher, /renderPreviewNow\(\)/, "每个手动预览帧都要真正提交渲染");
  assert.doesNotMatch(watcher, /player\?\.update\(\)/, "30Hz 播放定时器不能再次经过 30fps 限帧");
});

test("AI 试播、现有动作和传输按钮继续共用公共播放状态", () => {
  assert.match(source, /function previewAiMotion\(\): void \{[\s\S]*?startPlaybackTimer\(\);[\s\S]*?\}/);
  assert.match(source, /function importMotion\(name: string\): Promise<void>[\s\S]*?playPresetFromStart\(\);/);
  assert.match(source, /function togglePlay\(\): void \{[\s\S]*?startPlaybackTimer\(\);[\s\S]*?\}/);
  assert.doesNotMatch(source, /actionTemplates|applyActionTemplate/, "已删除的专用模板不得重新混入公共播放逻辑");
});

test("filterBoundEditableParams 过滤没有 keyform 绑定的空参数并保留有效参数", () => {
  const candidates = [
    { id: "ParamAngleY", name: "抬头低头", group: "Body" },
    { id: "AngleYbs", name: "角度 Ybs", group: "Body" },
    { id: "PositionX", name: "位移 X", group: "Controller" },
    { id: "ParamBodyAngleX", name: "身体左右", group: "Body" },
  ];
  const filtered = filterBoundEditableParams(candidates, {
    ids: ["ParamAngleY", "AngleYbs", "PositionX", "ParamBodyAngleX"],
    keyCounts: [7, 0, 0, 3],
  });
  assert.deepEqual(filtered.map((item) => item.id), ["ParamAngleY", "ParamBodyAngleX"]);
  // 缺少 keyCounts 时安全回退原列表
  assert.deepEqual(filterBoundEditableParams(candidates, null), candidates);
});

test("parseSingleInputPhysicsProxies 与 installLive2dFrameHooks 保护激活动作不被 physics 覆写且把拟人注入放在 physics 之后", () => {
  const physicsJson = JSON.stringify({
    PhysicsSettings: [
      { Input: [{ Source: { Id: "AngleX" } }], Output: [{ Destination: { Id: "ParamAngleX" } }] },
      { Input: [{ Source: { Id: "PositionX" } }], Output: [{ Destination: { Id: "ParamBodyAngleX" } }] },
    ],
  });
  const physicsBuffer = new TextEncoder().encode(physicsJson).buffer;
  const proxies = parseSingleInputPhysicsProxies(physicsBuffer);
  assert.equal(proxies.get("ParamAngleX"), "AngleX");
  assert.equal(proxies.get("ParamBodyAngleX"), "PositionX");

  const order = [];
  const params = {
    ids: ["AngleX", "ParamAngleX", "PositionX", "ParamBodyAngleX"],
    defaultValues: [0, 0, 0, 0],
    values: [0, 22.5, 0, -14],
  };
  let observedAngleXInPhysics = 0;
  const mockModel = {
    buffers: { physicsBuffer },
    parameters: params,
    physics: {
      evaluate: () => {
        order.push("physics");
        observedAngleXInPhysics = params.values[0];
        // 模拟 VTube physics 从未修改前的 0 输入强行覆写输出参数
        params.values[1] = 0;
        params.values[3] = 0;
      },
    },
    model: {
      update: () => {
        order.push("model.update");
      },
    },
  };

  installLive2dFrameHooks(
    mockModel,
    () => new Set(["ParamAngleX", "ParamBodyAngleX"]),
    () => {
      order.push("acting");
    },
  );

  mockModel.physics.evaluate(mockModel.model, 1 / 30);
  mockModel.model.update();

  assert.equal(observedAngleXInPhysics, 22.5, "物理代理输入应同步到主控参数值以便头发物理跟随");
  assert.equal(params.values[1], 22.5, "physics 之后必须恢复被激活的 ParamAngleX 动作值");
  assert.equal(params.values[3], -14, "physics 之后必须恢复被激活的 ParamBodyAngleX 动作值");
  assert.deepEqual(order, ["physics", "acting", "model.update"]);
});

test("CUBISM_INITIAL_MEMORY_BYTES 预分配足够 WASM 堆且销毁模型时释放 _moc", () => {
  assert.ok(CUBISM_INITIAL_MEMORY_BYTES >= 128 * 1024 * 1024, "必须预分配 >=128MB WASM 内存避免多模型 memory.grow() 导致 TypedArray 视图失效");
  assert.match(live2dSource, /CubismFramework\.initialize\(CUBISM_INITIAL_MEMORY_BYTES\)/);
  assert.match(live2dSource, /CubismMoc\.delete\(internal\._moc\)/);
  assert.match(live2dSource, /upsertMotion\s*=\s*async/);
});

test("StagePreview 同模型刷新不整套重载且双端监听 avatar-motion-updated 热更新", () => {
  assert.match(source, /emit\("avatar-motion-updated"/);
  assert.match(stagePreviewSource, /nextKey === loadedModelKey[\s\S]*?upsertMotion/);
  assert.match(stagePreviewSource, /listen<[^>]*>\(\s*"avatar-motion-updated"/);
  assert.match(avatarWindowSource, /listen<[^>]*>\(\s*"avatar-motion-updated"/);
});

test("AvatarPlayback.invalidateMotion 清除旧动作元信息缓存以便读取覆盖后的时长", async () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (id) => clearTimeout(id),
  };
  try {
    const encoder = new TextEncoder();
    let activeCurves = ["ParamAngleX"];
    let motionDuration = 2.0;
    const makeMotionBuf = () =>
      encoder.encode(
        JSON.stringify({
          Version: 3,
          Meta: { Duration: motionDuration },
          Curves: activeCurves.map((id) => ({ Target: "Parameter", Id: id, Segments: [0, 0, 0, motionDuration, 10] })),
        }),
      ).buffer;

    const mockModel = {
      buffers: {
        motionGroups: [{ group: "测试动作", motionData: { motionBuffers: [makeMotionBuf()], wavBuffer: null } }],
      },
      motionManager: {
        stopAllMotions: () => {},
        isFinished: () => false,
      },
      startMotion: async () => 1,
    };

    const playback = new AvatarPlayback(() => mockModel);
    await playback.applyMotion("测试动作");
    assert.deepEqual([...playback.activeMotionParams()], ["ParamAngleX"]);

    motionDuration = 4.5;
    activeCurves = ["ParamBodyAngleY", "ShoulderY"];
    mockModel.buffers.motionGroups[0].motionData.motionBuffers = [makeMotionBuf()];
    // 未失效前仍读旧缓存
    await playback.applyMotion("测试动作");
    assert.deepEqual([...playback.activeMotionParams()], ["ParamAngleX"]);

    // 失效后重读新缓冲里的曲线
    playback.invalidateMotion("测试动作");
    await playback.applyMotion("测试动作");
    assert.deepEqual([...playback.activeMotionParams()], ["ParamBodyAngleY", "ShoulderY"]);
    playback.clear();
  } finally {
    globalThis.window = originalWindow;
  }
});

test("切换不相干动作自动清理旧动作残留参数，且 resetAll 一键恢复人物并重启待机", async () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (id) => clearTimeout(id),
  };
  try {
    const encoder = new TextEncoder();
    const buf = (curves) =>
      encoder.encode(
        JSON.stringify({
          Version: 3,
          Meta: { Duration: 1.0 },
          Curves: curves.map(([id, value]) => ({ Target: "Parameter", Id: id, Segments: [0, value, 0, 1.0, value] })),
        }),
      ).buffer;

    const params = {
      ids: ["Movement1", "Movement2", "Movement3", "key3", "key8"],
      defaultValues: [0, 0, 0, 1, 1],
      minimumValues: [0, 0, 0, 0, 0],
      values: [0, 0, 0, 0, 0],
      count: 5,
    };
    const started = [];
    let savedCount = 0;
    let resetParamsCount = 0;
    let resetPartsCount = 0;
    let exprStopped = 0;
    let exprCleared = 0;
    let fadeCleared = 0;
    let updatedCount = 0;

    const mockModel = {
      buffers: {
        motionGroups: [
          { group: "脱捕", motionData: { motionBuffers: [buf([["Movement1", 1], ["key3", 1], ["key8", 1]])], wavBuffer: null } },
          { group: "默认手切举手", motionData: { motionBuffers: [buf([["Movement2", 1]])], wavBuffer: null } },
          { group: "举手切默认手", motionData: { motionBuffers: [buf([["Movement2", 0]])], wavBuffer: null } },
          { group: "IDLE", motionData: { motionBuffers: [buf([])], wavBuffer: null } },
        ],
      },
      parameters: params,
      model: {
        setParameterValueByIndex: (index, value) => {
          params.values[index] = value;
        },
        saveParameters: () => {
          savedCount += 1;
        },
        update: () => {
          updatedCount += 1;
        },
      },
      setParameterRaw: (id, value) => {
        const idx = params.ids.indexOf(id);
        if (idx >= 0) params.values[idx] = value;
      },
      resetParameters: () => {
        resetParamsCount += 1;
        for (let i = 0; i < params.count; i += 1) params.values[i] = params.defaultValues[i];
      },
      resetPartOpacities: () => {
        resetPartsCount += 1;
      },
      motionManager: {
        stopAllMotions: () => {},
        isFinished: () => false,
      },
      expressionManager: {
        stopAllMotions: () => {
          exprStopped += 1;
        },
        _expressionParameterValues: {
          clear: () => {
            exprCleared += 1;
          },
        },
        _fadeWeights: {
          clear: () => {
            fadeCleared += 1;
          },
        },
      },
      startMotion: async (group) => {
        started.push(group);
        if (group === "脱捕") {
          params.values[0] = 1;
          params.values[3] = 1;
          params.values[4] = 1;
        } else if (group === "默认手切举手") {
          params.values[1] = 1;
        }
        return 1;
      },
    };

    const playback = new AvatarPlayback(() => mockModel);
    await playback.applyMotion("脱捕");
    assert.deepEqual(params.values, [1, 0, 0, 1, 1]);

    // 切换到不相干的 举手：Movement1 与 key3/key8 必须自动回到干净基线（0），不得残留重叠
    await playback.applyMotion("默认手切举手");
    assert.equal(params.values[0], 0, "Movement1 应回默认");
    assert.equal(params.values[3], 0, "key3 应回到 minimumValue 0");
    assert.equal(params.values[4], 0, "key8 应回到 minimumValue 0");
    assert.equal(params.values[1], 1, "默认手切举手 的 Movement2 应保留");

    // 切换到成对动作 举手切默认手：共享曲线 Movement2 不应在 startMotion 前被提前硬重置
    await playback.applyMotion("举手切默认手");
    assert.equal(params.values[1], 1, "共享参数 Movement2 保持切换前状态由过渡曲线接管");

    // 一键初始化人物
    await playback.resetAll("IDLE");
    assert.equal(resetParamsCount, 1);
    assert.equal(resetPartsCount, 1);
    assert.equal(exprStopped, 1);
    assert.equal(exprCleared, 1);
    assert.equal(fadeCleared, 1);
    assert.ok(savedCount >= 2);
    assert.ok(updatedCount >= 1);
    assert.deepEqual(params.values, [0, 0, 0, 0, 0], "初始化后所有普通与 key* 热键参数全部干净复位");
    assert.equal(started.at(-1), "IDLE", "初始化后应重启 IDLE 待机动作");
  } finally {
    globalThis.window = originalWindow;
  }
});

test("StagePreview 与 App 提供初始化人物与 avatar-reset 监听，且 AI 拟人驱动拆分为表情/情绪/动作并同步编排", () => {
  assert.match(stagePreviewSource, /listen\(\s*"avatar-reset"/);
  assert.match(stagePreviewSource, /listen<[^>]*>\(\s*"avatar-expression-updated"/);
  assert.match(stagePreviewSource, /listen<[^>]*>\(\s*"avatar-acting-emotions"/);
  assert.match(avatarWindowSource, /playback\.resetAll\(idleMotionGroup\)/);
  assert.match(avatarWindowSource, /listen<[^>]*>\(\s*"avatar-expression-updated"/);
  assert.match(avatarWindowSource, /listen<[^>]*>\(\s*"avatar-acting-emotions"/);
  assert.match(appSource, /resetAvatarPose/);
  assert.match(appSource, /openMotionEditor/);
  assert.doesNotMatch(appSource, /<h2 class="panel-title">动作与表情<\/h2>/, "原「动作与表情」卡片应已融合为「AI 拟人驱动」");
  assert.match(appSource, /v-show="live2dSection === 'skin'"[\s\S]*?<ActingSettingsPanel/);
  assert.match(actingPanelSource, /<h2 class="panel-title">AI 拟人驱动<\/h2>/);
  assert.doesNotMatch(actingPanelSource, /动作演示/, "动作演示应并入「动作」组，不再单独出现「动作演示」分组");
  assert.match(actingPanelSource, /emit\('open-editor', 'expression'\)/);
  assert.match(actingPanelSource, /emit\('open-editor', 'emotion'\)/);
  assert.match(actingPanelSource, /emit\('open-editor', 'motion'\)/);
  assert.match(actingPanelSource, /初始化人物/);
  assert.match(source, /switchEditorMode\('expression'\)/);
  assert.match(source, /switchEditorMode\('emotion'\)/);
  assert.match(source, /switchEditorMode\('motion'\)/);
  assert.match(source, /emit\("avatar-expression-updated"/);
  assert.match(source, /editorEmit\("save-custom-emotions"/);
});

test("exp3 编解码 round-trip 与 normalizeCustomEmotions 钳制合法范围", () => {
  const doc = parseExp3({
    Type: "Live2D Expression",
    Parameters: [
      { Id: "ParamMouthForm", Value: 0.75, Blend: "Add" },
      { Id: "key7", Value: 1, Blend: "Overwrite" },
    ],
  });
  const out = serializeExp3(doc);
  assert.equal(out.Type, "Live2D Expression");
  assert.deepEqual(parseExp3(out), doc);
  assert.throws(() => parseExp3({ Type: "Live2D Expression", Parameters: [{ Id: "X", Value: 1, Blend: "Invalid" }] }));
  assert.throws(() => serializeExp3({ type: "Live2D Expression", parameters: [] }));

  const normalized = normalizeCustomEmotions([
    { id: "c1", label: "害羞微醺", channels: { mouthForm: 2.5, browY_L: -3, unknownCh: 1 } },
    { id: "", label: "空ID" },
  ]);
  assert.equal(normalized.length, 1);
  assert.deepEqual(normalized[0].channels, { mouthForm: 1, browY_L: -1 });
});

test("动作清单注入显式关闭 FadeInTime/FadeOutTime 且动作结束后精确落定末帧参数", async () => {
  assert.match(live2dSource, /motions\[stemOf\(rel\)\]\s*=\s*\[\{\s*File:\s*rel,\s*FadeInTime:\s*0,\s*FadeOutTime:\s*0\s*\}\]/);
  assert.match(live2dSource, /motionsMap\[group\]\s*=\s*\[\{\s*File:\s*rel,\s*FadeInTime:\s*0,\s*FadeOutTime:\s*0\s*\}\]/);

  const originalWindow = globalThis.window;
  globalThis.window = {
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (id) => clearTimeout(id),
  };
  try {
    const encoder = new TextEncoder();
    const motionBuf = encoder.encode(
      JSON.stringify({
        Version: 3,
        Meta: { Duration: 1.017 },
        Curves: [
          { Target: "Parameter", Id: "Movement2", Segments: [0, 1, 1, 0.5, 1, 0.55, 0, 1.017, 0] },
          { Target: "Parameter", Id: "Param60", Segments: [0, 0.86, 0, 1.017, 0] },
          { Target: "PartOpacity", Id: "PartArm", Segments: [0, 1, 0, 1.017, 1] },
        ],
      }),
    ).buffer;

    const written = new Map([["Movement2", 0.3], ["Param60", 0.42]]);
    let savedCount = 0;
    let endCallback = null;
    const mockModel = {
      buffers: { motionGroups: [{ group: "举手切默认手", motionData: { motionBuffers: [motionBuf], wavBuffer: null } }] },
      model: {
        saveParameters: () => {
          savedCount += 1;
        },
      },
      setParameterRaw: (id, value) => {
        written.set(id, value);
      },
      motionManager: {
        stopAllMotions: () => {},
        isFinished: () => false,
      },
      startMotion: async (_group, _i, _priority, _onStart, onEnd) => {
        endCallback = onEnd;
        return 1;
      },
    };

    const playback = new AvatarPlayback(() => mockModel);
    await playback.applyMotion("举手切默认手");
    assert.ok(typeof endCallback === "function");
    endCallback();
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(written.get("Movement2"), 0, "动作结束后 Movement2 必须精确落定为 0，不能残留半透明重叠");
    assert.equal(written.get("Param60"), 0, "动作结束后 Param60 必须精确落定为 0");
    assert.equal(written.has("PartArm"), false, "PartOpacity 曲线不得误写入 Parameter");
    assert.ok(savedCount >= 1, "落定末帧后必须更新 saveParameters 快照");
    playback.clear();
  } finally {
    globalThis.window = originalWindow;
  }
});
