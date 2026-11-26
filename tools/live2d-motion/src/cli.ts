#!/usr/bin/env node
// Live2D 动作编排 CLI：与前端面板共用 src/avatar/motion-editor/core 的编解码逻辑。
// 用法（仓库根目录）：
//   npx tsx tools/live2d-motion/src/cli.ts probe --model "live2D/DeepSeek鲸鱼娘/DeepSeek"
//   npx tsx tools/live2d-motion/src/cli.ts roundtrip --motion "<某个>.motion3.json"
//   npx tsx tools/live2d-motion/src/cli.ts bake --model "<模型目录>" --spec spec.json --name 神之8秒
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  parseMotion3,
  serializeMotion3,
  keyframesToSegments,
  type Motion3Curve,
  type Motion3Document,
  type Motion3SegmentKind,
} from "../../../src/avatar/motion-editor/core/motion3.ts";
import { collectEditableParams } from "../../../src/avatar/motion-editor/core/params.ts";

interface BakeSpec {
  duration: number;
  fps?: number;
  loop?: boolean;
  interpolate?: Motion3SegmentKind;
  curves: Array<{ id: string; keys: Array<{ ms?: number; t?: number; value: number }> }>;
}

function usage(): never {
  console.log(
    [
      "用法:",
      "  probe     --model <模型目录>",
      "  roundtrip --motion <motion3.json>",
      "  bake      --model <模型目录> --spec <spec.json> --name <动作名> [--force]",
    ].join("\n"),
  );
  process.exit(1);
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function findOne(dir: string, suffix: string, depth = 0): string | undefined {
  if (depth > 3) {
    return undefined;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(suffix)) {
      return full;
    }
    if (entry.isDirectory()) {
      const found = findOne(full, suffix, depth + 1);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

function cmdProbe(): void {
  const modelDir = resolve(arg("model") ?? ".");
  if (!existsSync(modelDir)) {
    throw new Error(`模型目录不存在：${modelDir}`);
  }
  const model3 = findOne(modelDir, ".model3.json");
  const cdi3 = findOne(modelDir, ".cdi3.json");
  console.log(`模型目录 : ${modelDir}`);
  console.log(`model3   : ${model3 ? basename(model3) : "(缺失)"}`);
  console.log(`cdi3     : ${cdi3 ? basename(cdi3) : "(缺失)"}`);

  if (cdi3) {
    const cdi = JSON.parse(readFileSync(cdi3, "utf8"));
    const editable = collectEditableParams(cdi);
    console.log(`可编排参数: ${editable.length} 个`);
    for (const param of editable) {
      console.log(`  - ${param.id}${param.name !== param.id ? ` (${param.name})` : ""}`);
    }
  }

  const animationDir = join(modelDir, "Animation");
  if (existsSync(animationDir)) {
    const motions = readdirSync(animationDir).filter((name) => name.endsWith(".motion3.json"));
    console.log(`现有动作  : ${motions.length} 个`);
    for (const name of motions) {
      console.log(`  - ${name}`);
    }
  }
}

function cmdRoundtrip(): void {
  const motionPath = resolve(arg("motion") ?? "");
  if (!motionPath || !existsSync(motionPath)) {
    throw new Error("请用 --motion 指定存在的 motion3.json");
  }
  const raw = JSON.parse(readFileSync(motionPath, "utf8"));
  const doc = parseMotion3(raw);
  const out = serializeMotion3(doc);
  const reparsed = parseMotion3(out);
  const ok =
    reparsed.meta.curveCount === doc.meta.curveCount &&
    reparsed.meta.totalSegmentCount === doc.meta.totalSegmentCount &&
    reparsed.meta.totalPointCount === doc.meta.totalPointCount;
  console.log(`文件        : ${basename(motionPath)}`);
  console.log(`曲线/段/点  : ${doc.meta.curveCount} / ${doc.meta.totalSegmentCount} / ${doc.meta.totalPointCount}`);
  console.log(`再解析一致  : ${ok ? "OK" : "FAIL"}`);
  if (!ok) {
    process.exitCode = 1;
  }
}

function cmdBake(): void {
  const modelDir = resolve(arg("model") ?? "");
  const specPath = resolve(arg("spec") ?? "");
  const name = arg("name");
  if (!existsSync(modelDir) || !specPath || !existsSync(specPath) || !name) {
    throw new Error("bake 需要 --model、--spec、--name");
  }
  const spec = JSON.parse(readFileSync(specPath, "utf8")) as BakeSpec;
  if (!Array.isArray(spec.curves) || !(spec.duration > 0)) {
    throw new Error("spec 需要 duration(秒) 与 curves 数组");
  }
  const animationDir = join(modelDir, "Animation");
  const target = join(animationDir, `${name}.motion3.json`);
  if (existsSync(target) && !flag("force")) {
    throw new Error(`${target} 已存在，加 --force 覆盖`);
  }

  const kind = spec.interpolate ?? "linear";
  const curves: Motion3Curve[] = spec.curves.map((curve) => {
    const keyframes = curve.keys.map((key) => ({
      // 对外 spec 使用毫秒或归一化时间；motion3.json 内部统一使用秒。
      t: typeof key.ms === "number" ? key.ms / 1000 : (key.t ?? 0) * spec.duration,
      value: key.value,
    }));
    return { target: "Parameter", id: curve.id, segments: keyframesToSegments(keyframes, kind) };
  });
  const doc: Motion3Document = {
    version: 3,
    meta: {
      duration: spec.duration,
      fps: spec.fps ?? 60,
      loop: spec.loop === true,
      areBeziersRestricted: false,
      curveCount: curves.length,
      totalSegmentCount: 0,
      totalPointCount: 0,
      userDataCount: 0,
      totalUserDataSize: 0,
    },
    curves,
  };
  const out = serializeMotion3(doc);
  const meta = out.Meta as Record<string, number>;
  writeFileSync(target, `${JSON.stringify(out, null, 1)}\n`, "utf8");
  console.log(`已写入: ${target}`);
  console.log(`曲线/段/点: ${meta.CurveCount} / ${meta.TotalSegmentCount} / ${meta.TotalPointCount}`);
}

const command = process.argv[2];
if (command === "probe") {
  cmdProbe();
} else if (command === "roundtrip") {
  cmdRoundtrip();
} else if (command === "bake") {
  cmdBake();
} else {
  usage();
}
