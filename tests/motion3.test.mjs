// motion3.json 编解码与可编排参数白名单的纯逻辑回归
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  countSegments,
  parseMotion3,
  serializeMotion3,
  keyframesToSegments,
  segmentsToKeyframes,
  msToNormalized,
  sampleCurve,
} from "../src/avatar/motion-editor/core/motion3.ts";
import { collectEditableParams, findUneditableCurves } from "../src/avatar/motion-editor/core/params.ts";

const MODEL_DIR = "live2D/DeepSeek鲸鱼娘/DeepSeek";
const IDLE_MOTION = `${MODEL_DIR}/Animation/IDLE.motion3.json`;
const CDI = `${MODEL_DIR}/大肥鱼.cdi3.json`;

test("countSegments 区分线性段与贝塞尔段", () => {
  // 首帧 (0,0.0) + 一段线性 + 一段贝塞尔
  const linear = [0, 0, 0, 0.5, 1];
  assert.deepEqual(countSegments(linear), { segments: 1, points: 2 });

  const bezier = [0, 0, 1, 0.1, 0, 0.4, 1, 0.5, 1];
  assert.deepEqual(countSegments(bezier), { segments: 1, points: 4 });
});

test("countSegments 对残缺段报错", () => {
  assert.throws(() => countSegments([0, 0, 0, 0.5]), /截断/);
  assert.throws(() => countSegments([0, 0, 9, 0.5, 1]), /非法的段类型/);
});

test("解析现有 IDLE.motion3.json 得到一致的计数", () => {
  const raw = JSON.parse(readFileSync(IDLE_MOTION, "utf8"));
  const doc = parseMotion3(raw);
  assert.equal(doc.curves.length, 21);
  assert.equal(doc.meta.curveCount, 21);
  assert.equal(doc.meta.totalSegmentCount, 518);
  assert.equal(doc.meta.totalPointCount, 1473);
  assert.equal(doc.meta.fps, 60);
  assert.ok(doc.meta.duration > 5 && doc.meta.duration < 7);
});

test("IDLE 解析再序列化后计数与曲线保持一致", () => {
  const raw = JSON.parse(readFileSync(IDLE_MOTION, "utf8"));
  const doc = parseMotion3(raw);
  const out = serializeMotion3(doc);
  const meta = out.Meta;
  assert.equal(meta.CurveCount, doc.meta.curveCount);
  assert.equal(meta.TotalSegmentCount, doc.meta.totalSegmentCount);
  assert.equal(meta.TotalPointCount, doc.meta.totalPointCount);
  assert.deepEqual(
    out.Curves.map((curve) => curve.Id),
    doc.curves.map((curve) => curve.id),
  );
  // 重新解析不应抛错（说明计数与段内容自洽）
  assert.doesNotThrow(() => parseMotion3(out));
});

test("关键帧与线性段可互相还原", () => {
  const frames = [
    { t: 0, value: 0 },
    { t: 0.25, value: 0.8 },
    { t: 1, value: -0.3 },
  ];
  const segments = keyframesToSegments(frames, "linear");
  assert.deepEqual(countSegments(segments), { segments: 2, points: 3 });
  const back = segmentsToKeyframes(segments);
  assert.equal(back.length, 3);
  assert.ok(Math.abs(back[1].t - 0.25) < 1e-6);
  assert.ok(Math.abs(back[1].value - 0.8) < 1e-6);
});

test("贝塞尔编码的点数符合 3N+1 规则", () => {
  const segments = keyframesToSegments(
    [
      { t: 0, value: 0 },
      { t: 0.5, value: 1 },
      { t: 1, value: 0 },
    ],
    "bezier",
  );
  const counts = countSegments(segments);
  assert.equal(counts.segments, 2);
  assert.equal(counts.points, 1 + 3 * 2);
});

test("同一时间的关键帧被合并为零长度段", () => {
  const segments = keyframesToSegments(
    [
      { t: 0.5, value: 0 },
      { t: 0.5, value: 1 },
    ],
    "linear",
  );
  assert.deepEqual(countSegments(segments), { segments: 0, points: 1 });
});

test("毫秒转归一化时间会钳制到 0..1", () => {
  assert.equal(msToNormalized(-100, 1000), 0);
  assert.equal(msToNormalized(500, 1000), 0.5);
  assert.equal(msToNormalized(5000, 1000), 1);
});

test("可编排参数只保留控制器类，物理参数被排除", () => {
  const cdi = JSON.parse(readFileSync(CDI, "utf8"));
  const params = collectEditableParams(cdi);
  const ids = new Set(params.map((param) => param.id));
  assert.ok(ids.has("ParamAngleX"));
  assert.ok(ids.has("ParamBodyAngleX"));
  assert.ok(ids.has("ParamEyeBallX"));
  assert.ok(ids.has("Param41"), "右臂小臂编辑器输入应可编排");
  assert.ok(ids.has("Param60"), "左臂小臂编辑器输入应可编排");
  assert.ok(ids.has("HipAngleX"), "胯部控制器应可编排");
  assert.ok(!ids.has("RArm"), "手臂物理输出不应出现在可编排列表");
  assert.ok(!ids.has("LEGAngleZ2"), "腿部物理输出不应出现在可编排列表");
  assert.ok(!ids.has("Param33"), "辅助物理输出不应出现在可编排列表");
  assert.ok(!ids.has("FrontHairX1"), "头发物理参数不应出现在可编排列表");
  assert.ok(!ids.has("SkirtX1"), "裙子物理参数不应出现在可编排列表");
  assert.ok(ids.size >= 10 && ids.size <= 120, `可编排参数数量应在合理区间，实际 ${ids.size}`);
});

test("导出前能识别混入的不可编排曲线", () => {
  const bad = findUneditableCurves([
    { target: "Parameter", id: "ParamAngleX", segments: [0, 0] },
    { target: "Parameter", id: "FrontHairX1", segments: [0, 0] },
    { target: "Parameter", id: "SkirtX2", segments: [0, 0] },
  ]);
  assert.deepEqual(bad, ["FrontHairX1", "SkirtX2"]);
});


test("sampleCurve 按线性、贝塞尔、阶跃与反阶跃采样", () => {
  const linear = { target: "Parameter", id: "P", segments: [0, 0, 0, 1, 10] };
  assert.equal(sampleCurve(linear, -1), 0);
  assert.equal(sampleCurve(linear, 0.5), 5);
  assert.equal(sampleCurve(linear, 2), 10);

  const bezier = {
    target: "Parameter",
    id: "P",
    segments: [0, 0, 1, 1 / 3, 0, 2 / 3, 10, 1, 10],
  };
  assert.ok(Math.abs(sampleCurve(bezier, 0.5) - 5) < 1e-5);

  const stepped = { target: "Parameter", id: "P", segments: [0, 2, 2, 1, 8] };
  assert.equal(sampleCurve(stepped, 0.5), 2);
  assert.equal(sampleCurve(stepped, 1), 2);

  const inverse = { target: "Parameter", id: "P", segments: [0, 2, 3, 1, 8] };
  assert.equal(sampleCurve(inverse, 0.5), 2);
  assert.equal(sampleCurve(inverse, 1), 8);
});

test("parseMotion3 拒绝缺 Id、非数字、截断与错误计数", () => {
  assert.throws(() => parseMotion3({ Curves: [{ Segments: [0, 0] }] }), /缺少 Id/);
  assert.throws(
    () => parseMotion3({ Curves: [{ Id: "P", Segments: [0, Number.NaN] }] }),
    /非数字/,
  );
  assert.throws(
    () => parseMotion3({ Curves: [{ Id: "P", Segments: [0, 0, 1, 0.2, 0] }] }),
    /截断/,
  );
  assert.throws(
    () => parseMotion3({
      Meta: { TotalPointCount: 99 },
      Curves: [{ Id: "P", Segments: [0, 0, 0, 1, 1] }],
    }),
    /TotalPointCount 不一致/,
  );
});

test("serializeMotion3 拒绝无法形成动画段的单帧曲线", () => {
  assert.throws(
    () => serializeMotion3({
      version: 3,
      meta: {
        duration: 1,
        fps: 60,
        loop: false,
        areBeziersRestricted: false,
        curveCount: 1,
        totalSegmentCount: 0,
        totalPointCount: 1,
        userDataCount: 0,
        totalUserDataSize: 0,
      },
      curves: [{ target: "Parameter", id: "P", segments: [0, 0] }],
    }),
    /没有关键帧/,
  );
});

test("关键帧编码钳制负时间、保留秒时间并保留淡入淡出元数据", () => {
  const segments = keyframesToSegments([
    { t: -0.5, value: 1 },
    { t: 1.5, value: 2 },
  ]);
  assert.deepEqual(segments, [0, 1, 0, 1.5, 2]);
  const doc = parseMotion3({
    Meta: { Duration: 2 },
    Curves: [{ Id: "P", FadeInTime: 0.2, FadeOutTime: 0.3, Segments: segments }],
  });
  const out = serializeMotion3(doc);
  assert.equal(out.Curves[0].FadeInTime, 0.2);
  assert.equal(out.Curves[0].FadeOutTime, 0.3);
});

test("IDLE 秒时间与归一化时间轴互转不丢关键帧", () => {
  const raw = JSON.parse(readFileSync(IDLE_MOTION, "utf8"));
  const doc = parseMotion3(raw);
  const converted = doc.curves.map((curve) => {
    const timelineKeys = segmentsToKeyframes(curve.segments).map((key) => ({
      ...key,
      t: key.t / doc.meta.duration,
    }));
    assert.ok(timelineKeys.every((key) => key.t >= 0 && key.t <= 1.000001));
    return keyframesToSegments(
      timelineKeys.map((key) => ({ ...key, t: key.t * doc.meta.duration })),
      "linear",
    );
  });
  const counts = converted.reduce(
    (total, segments) => {
      const current = countSegments(segments);
      total.segments += current.segments;
      total.points += current.points;
      return total;
    },
    { segments: 0, points: 0 },
  );
  assert.deepEqual(counts, { segments: 518, points: 539 });
  assert.equal(converted[0].at(-2), doc.meta.duration);
});
