<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { emit as emitTauri, type UnlistenFn } from "@tauri-apps/api/event";
import type { AnimationAction, AnimationClip, AnimationMixer, Object3D, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { VRM } from "@pixiv/three-vrm";

import type { Live3dModelInfo, Live3dUiState } from "../../types";
import type { MouthFrame } from "../../speech";
import type { ActingCueKind, ActingImpulseInput, ActingPlan, ActingSettings } from "../acting/types";
import { CameraFxController, type CameraFxFrame, type CameraFxPayload } from "../camera/fx";
import { live3dAssetUrl, live3dModelUrl } from "./link";
import { Live3DActingBridge } from "./core/acting";
import {
  cameraPosition,
  cameraStateToKey,
  defaultCameraKey,
  normalizeLive3dPerformance,
  sampleCamera,
  type Live3dCameraKey,
  type Live3dPerformance,
} from "./core/performance";

const props = withDefaults(defineProps<{
  state: Live3dUiState | null;
  model: Live3dModelInfo | null;
  active?: boolean;
  chrome?: boolean;
  interactive?: boolean;
  liveMode?: boolean;
  performanceDocument?: Live3dPerformance | null;
  playhead?: number;
}>(), {
  active: true,
  chrome: true,
  interactive: false,
  liveMode: false,
  performanceDocument: null,
  playhead: 0,
});

const emit = defineEmits<{
  status: [status: "idle" | "loading" | "ready" | "error", message?: string];
  clips: [names: string[]];
  ended: [];
  time: [seconds: number];
}>();

const host = ref<HTMLDivElement>();
const canvas = ref<HTMLCanvasElement>();
const loading = ref(false);
const errorMessage = ref("");

let three: typeof import("three") | null = null;
let vrmModule: typeof import("@pixiv/three-vrm") | null = null;
let renderer: WebGLRenderer | null = null;
let scene: Scene | null = null;
let camera: PerspectiveCamera | null = null;
let loader: GLTFLoader | null = null;
let controls: OrbitControls | null = null;
let controlsDirty = false;
let lookTargetObject: Object3D | null = null;
let vrm: VRM | null = null;
let mixer: AnimationMixer | null = null;
let activeAction: AnimationAction | null = null;
const actingBridge = new Live3DActingBridge();
let resizeObserver: ResizeObserver | null = null;
let raf = 0;
let lastFrame = 0;
let lastTimeEmit = 0;
let loadToken = 0;
let playToken = 0;
let engineReady = false;
let disposed = false;
let loadedModelKey = "";
let currentDocument: Live3dPerformance | null = null;
let currentTime = 0;
let playing = false;
let unlistenEvents: UnlistenFn[] = [];
const clips = new Map<string, AnimationClip>();
const externalClips = new Map<string, Promise<AnimationClip>>();
const cameraFxController = new CameraFxController();

function triggerCameraFx(payload: CameraFxPayload): void {
  cameraFxController.trigger(payload, performance.now());
}

function applyCameraFxToPerspective(frame: CameraFxFrame): void {
  if (!camera || !frame.active) return;
  if (Math.abs(frame.zoomOffset) > 0.001) {
    camera.fov = Math.max(18, Math.min(75, camera.fov / (1 + frame.zoomOffset * 0.85)));
  }
  if (Math.abs(frame.shakeX) > 0.05 || Math.abs(frame.shakeY) > 0.05) {
    camera.position.x += frame.shakeX * 0.0022;
    camera.position.y += frame.shakeY * 0.0022;
  }
  if (Math.abs(frame.rollDeg) > 0.02) {
    camera.rotateZ((frame.rollDeg * Math.PI) / 180);
  }
  camera.updateProjectionMatrix();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resize(): void {
  if (!renderer || !camera || !host.value || !three) return;
  const width = Math.max(1, host.value.clientWidth);
  const height = Math.max(1, host.value.clientHeight);
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function applyCamera(key: Live3dCameraKey): void {
  if (!camera || !three) return;
  const position = cameraPosition(key);
  camera.position.set(...position);
  camera.up.set(0, 1, 0);
  camera.fov = key.fov;
  if (controls) {
    controls.target.set(...key.target);
    controls.update();
  }
  camera.lookAt(new three.Vector3(...key.target));
  camera.rotateZ(key.roll * Math.PI / 180);
  camera.updateProjectionMatrix();
  controlsDirty = false;
}

function resetCamera(): void {
  applyCamera(defaultCameraKey());
}

function captureCameraKey(time: number, label = "交互采样"): Live3dCameraKey {
  if (!camera) return defaultCameraKey(time);
  const target: [number, number, number] = controls
    ? [controls.target.x, controls.target.y, controls.target.z]
    : [0, 1, 0];
  return cameraStateToKey(
    [camera.position.x, camera.position.y, camera.position.z],
    target,
    camera.fov,
    time,
    label,
  );
}

function availableMotions(): string[] {
  const names = [...clips.keys(), ...(props.model?.motions ?? [])];
  return [...new Set(names)];
}

function stopActions(): void {
  activeAction = null;
  mixer?.stopAllAction();
}

function fadeToAction(nextAction: AnimationAction, loop: boolean, duration = 0.35): void {
  if (!three) return;
  nextAction.reset();
  nextAction.setLoop(loop ? three.LoopRepeat : three.LoopOnce, loop ? Infinity : 1);
  nextAction.clampWhenFinished = true;
  if (activeAction && activeAction !== nextAction) {
    nextAction.play();
    activeAction.crossFadeTo(nextAction, duration, true);
  } else {
    nextAction.play();
  }
  activeAction = nextAction;
}

async function startIdle(): Promise<void> {
  if (!mixer || !three) return;
  const token = loadToken;
  const embeddedIdle = [...clips.entries()].find(([name]) => /idle|待机|stand/i.test(name))?.[1];
  if (embeddedIdle) {
    fadeToAction(mixer.clipAction(embeddedIdle), true, 0.35);
    return;
  }
  const externalIdleName = props.model?.motions.find((name) => /idle|待机|stand/i.test(name));
  if (externalIdleName) {
    try {
      const clip = await loadExternalClip(externalIdleName, token);
      if (token !== loadToken || !mixer || playing) return;
      fadeToAction(mixer.clipAction(clip), true, 0.35);
      return;
    } catch {
      // 外部待机动作加载失败时回退默认姿态
    }
  }
  stopActions();
  vrm?.humanoid?.resetNormalizedPose();
}

async function loadExternalClip(relative: string, token: number): Promise<AnimationClip> {
  const existing = externalClips.get(relative);
  if (existing) return existing;
  const pending = (async () => {
    if (!loader || !vrm || !props.state || !props.model) throw new Error("三维模型尚未就绪");
    if (relative.toLowerCase().endsWith(".vrma")) {
      const animationModule = await import("@pixiv/three-vrm-animation");
      const gltf = await loader.loadAsync(live3dAssetUrl(props.state, props.model, relative));
      if (token !== loadToken || !vrm) throw new Error("模型已切换，动作加载已取消");
      const animations = gltf.userData.vrmAnimations as unknown[] | undefined;
      const source = animations?.[0];
      if (!source) throw new Error(`VRMA 中没有可用动画：${relative}`);
      const clip = animationModule.createVRMAnimationClip(source as never, vrm);
      clip.name = relative;
      return clip;
    }
    const gltf = await loader.loadAsync(live3dAssetUrl(props.state, props.model, relative));
    if (token !== loadToken) throw new Error("模型已切换，动作加载已取消");
    const clip = gltf.animations[0];
    if (!clip) throw new Error(`GLB 中没有动画：${relative}`);
    clip.name = relative;
    return clip;
  })();
  externalClips.set(relative, pending);
  try {
    return await pending;
  } catch (error) {
    externalClips.delete(relative);
    throw error;
  }
}

async function resolveClip(name: string, token: number): Promise<AnimationClip | null> {
  if (!name) return null;
  const embedded = clips.get(name);
  if (embedded) return embedded;
  if (props.model?.motions.includes(name)) return loadExternalClip(name, token);
  throw new Error(`当前模型没有动作「${name}」`);
}

async function setMotion(name: string, loop: boolean, modelToken: number): Promise<void> {
  if (!mixer || !three) return;
  const playbackToken = playToken;
  const clip = await resolveClip(name, modelToken);
  if (playbackToken !== playToken || modelToken !== loadToken || !mixer) return;
  if (!clip) {
    await startIdle();
    return;
  }
  fadeToAction(mixer.clipAction(clip), loop, 0.35);
}

function shouldRun(): boolean {
  return props.active && !document.hidden && engineReady && !!renderer;
}

function startLoop(): void {
  if (raf || !shouldRun()) return;
  lastFrame = performance.now();
  raf = requestAnimationFrame(tick);
}

function stopLoop(): void {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
}

function finishPlayback(): void {
  playing = false;
  currentDocument = null;
  currentTime = 0;
  playToken += 1;
  void startIdle();
  resetCamera();
  emit("ended");
}

function tick(now: number): void {
  raf = 0;
  if (!shouldRun()) return;
  raf = requestAnimationFrame(tick);
  if (now - lastFrame < 1000 / 30 - 1) return;
  const delta = Math.min(0.1, Math.max(0.001, (now - lastFrame) / 1000));
  lastFrame = now;
  if (!three || !renderer || !scene || !camera) return;

  mixer?.update(delta);
  actingBridge.applyFrame(vrm, camera, lookTargetObject, delta, now);
  vrm?.update(delta);

  if (controls) {
    controls.enabled = props.interactive && !playing;
    if (controls.enabled) controls.update();
  }

  const documentValue = playing ? currentDocument : props.performanceDocument;
  if (documentValue) {
    if (playing) {
      currentTime += delta;
      if (currentDocument && !currentDocument.loop && currentTime >= currentDocument.duration) {
        currentTime = currentDocument.duration;
        applyCamera(sampleCamera(currentDocument, currentTime));
        renderer.render(scene, camera);
        emit("time", currentTime);
        finishPlayback();
        return;
      }
      if (currentDocument?.loop) currentTime %= currentDocument.duration;
    }
    if (playing || (!controlsDirty && !props.interactive)) {
      const time = playing ? currentTime : props.playhead;
      applyCamera(sampleCamera(documentValue, time));
    }
    if (playing && now - lastTimeEmit > 80) {
      lastTimeEmit = now;
      emit("time", currentTime);
    }
  } else if (!controlsDirty && !props.interactive) {
    resetCamera();
  }
  const fxFrame = cameraFxController.sample(now);
  if (fxFrame.active) {
    applyCameraFxToPerspective(fxFrame);
  }
  renderer.render(scene, camera);
}

async function play(value: Live3dPerformance): Promise<void> {
  if (!vrm || !mixer) throw new Error("请先等待 Live3D 模型加载完成");
  const documentValue = normalizeLive3dPerformance(value);
  const token = ++playToken;
  try {
    await setMotion(documentValue.motion, documentValue.loop, loadToken);
    if (token !== playToken) return;
    currentDocument = documentValue;
    currentTime = 0;
    playing = true;
    emit("time", 0);
    applyCamera(sampleCamera(documentValue, 0));
    startLoop();
  } catch (error) {
    if (token === playToken) {
      playing = false;
      currentDocument = null;
      void startIdle();
      throw error;
    }
  }
}

function stop(): void {
  playToken += 1;
  playing = false;
  currentDocument = null;
  currentTime = 0;
  void startIdle();
  resetCamera();
  emit("time", 0);
}

function disposeObject(root: import("three").Object3D): void {
  root.traverse((object) => {
    const mesh = object as import("three").Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    if (!mesh.material) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value && typeof value === "object" && "isTexture" in value) {
          (value as import("three").Texture).dispose();
        }
      }
      material.dispose();
    }
  });
}

function disposeSceneRoot(root: import("three").Object3D): void {
  if (vrmModule?.VRMUtils?.deepDispose) {
    vrmModule.VRMUtils.deepDispose(root);
    return;
  }
  disposeObject(root);
}

function clearModel(): void {
  playToken += 1;
  playing = false;
  currentDocument = null;
  currentTime = 0;
  loadedModelKey = "";
  stopActions();
  if (vrm && scene) {
    mixer?.uncacheRoot(vrm.scene);
    scene.remove(vrm.scene);
    disposeSceneRoot(vrm.scene);
  }
  vrm = null;
  mixer = null;
  activeAction = null;
  clips.clear();
  externalClips.clear();
  actingBridge.reset();
}

async function loadModel(force = false): Promise<void> {
  if (!engineReady || !loader || !scene || !three) return;
  const state = props.state;
  const model = props.model;
  const key = state && model ? `${state.bridgeBase}|${model.id}|${model.modelFile}` : "";
  if (!force && key && key === loadedModelKey && vrm) return;
  const token = ++loadToken;
  clearModel();
  emit("clips", []);
  if (!state || !model) {
    loading.value = false;
    errorMessage.value = "";
    emit("status", "idle");
    return;
  }
  loading.value = true;
  errorMessage.value = "";
  emit("status", "loading");
  try {
    const gltf = await loader.loadAsync(live3dModelUrl(state, model));
    if (token !== loadToken) {
      disposeSceneRoot(gltf.scene);
      return;
    }
    const nextVrm = gltf.userData.vrm as VRM | undefined;
    if (!nextVrm) throw new Error("文件已读取，但没有有效的 VRM 人形数据");
    vrmModule?.VRMUtils.rotateVRM0(nextVrm);
    vrm = nextVrm;
    loadedModelKey = key;
    // 统一到约 1.7 米高、脚底落地和画面中心，镜头预设不随模型原始尺度失控。
    const bounds = new three.Box3().setFromObject(vrm.scene);
    const size = bounds.getSize(new three.Vector3());
    const center = bounds.getCenter(new three.Vector3());
    const scale = size.y > 0.01 ? 1.7 / size.y : 1;
    vrm.scene.scale.multiplyScalar(scale);
    vrm.scene.position.x -= center.x * scale;
    vrm.scene.position.z -= center.z * scale;
    vrm.scene.position.y -= bounds.min.y * scale;
    vrm.scene.updateMatrixWorld(true);
    vrm.springBoneManager?.reset();
    scene.add(vrm.scene);
    mixer = new three.AnimationMixer(vrm.scene);
    gltf.animations.forEach((clip, index) => {
      if (!clip.name) clip.name = `Clip ${index + 1}`;
      clips.set(clip.name, clip);
    });
    loading.value = false;
    emit("status", "ready");
    emit("clips", availableMotions());
    await startIdle();
    resetCamera();
    startLoop();
  } catch (error) {
    if (token !== loadToken) return;
    loading.value = false;
    errorMessage.value = errorText(error);
    emit("status", "error", errorMessage.value);
  }
}

async function createEngine(): Promise<void> {
  if (!canvas.value || !host.value) return;
  try {
    const [threeModule, loaderModule, controlsModule, loadedVrmModule, animationModule] = await Promise.all([
      import("three"),
      import("three/examples/jsm/loaders/GLTFLoader.js"),
      import("three/examples/jsm/controls/OrbitControls.js"),
      import("@pixiv/three-vrm"),
      import("@pixiv/three-vrm-animation"),
    ]);
    // 动态导入期间用户可能已经离开 Tab；不要在已卸载组件上创建 WebGL 上下文。
    if (disposed || !canvas.value || !host.value) return;
    three = threeModule;
    vrmModule = loadedVrmModule;
    renderer = new three.WebGLRenderer({
      canvas: canvas.value,
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = three.SRGBColorSpace;
    scene = new three.Scene();
    camera = new three.PerspectiveCamera(35, 1, 0.05, 100);
    lookTargetObject = new three.Object3D();
    scene.add(lookTargetObject);
    controls = new controlsModule.OrbitControls(camera, canvas.value);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.6;
    controls.maxDistance = 12;
    controls.enabled = props.interactive && !playing;
    controls.addEventListener("start", () => {
      controlsDirty = true;
    });
    scene.add(new three.HemisphereLight(0xffffff, 0x46516c, 2.1));
    const keyLight = new three.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(2.5, 4, 4);
    scene.add(keyLight);
    const fillLight = new three.DirectionalLight(0x8fb8ff, 0.8);
    fillLight.position.set(-3, 1, 2);
    scene.add(fillLight);
    loader = new loaderModule.GLTFLoader();
    loader.register((parser) => new loadedVrmModule.VRMLoaderPlugin(parser));
    loader.register((parser) => new animationModule.VRMAnimationLoaderPlugin(parser));
    engineReady = true;
    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host.value);
    resize();
    resetCamera();
    await loadModel(true);
  } catch (error) {
    errorMessage.value = errorText(error);
    loading.value = false;
    emit("status", "error", errorMessage.value);
  }
}

function onVisibilityChange(): void {
  if (document.hidden) stopLoop();
  else startLoop();
}

watch(
  () => [props.state?.bridgeBase, props.model?.id, props.model?.modelFile] as const,
  () => void loadModel(),
  { flush: "post" },
);

watch(
  () => props.active,
  (active) => {
    if (active) startLoop();
    else stopLoop();
  },
);

watch(
  () => [props.performanceDocument, props.playhead] as const,
  () => {
    controlsDirty = false;
    if (!playing && props.performanceDocument) {
      applyCamera(sampleCamera(props.performanceDocument, props.playhead));
    }
  },
  { deep: true },
);

onMounted(async () => {
  document.addEventListener("visibilitychange", onVisibilityChange);
  if ("__TAURI_INTERNALS__" in window) {
    const { listen } = await import("@tauri-apps/api/event");
    if (disposed) return;
    const onMouthEvent = (event: { payload: number | MouthFrame }) => {
      if (typeof event.payload === "number") {
        if (!Number.isFinite(event.payload)) return;
        actingBridge.setMouth(event.payload, 0, performance.now());
        return;
      }
      if (event.payload && Number.isFinite(event.payload.open)) {
        actingBridge.setMouth(event.payload.open, event.payload.form ?? 0, performance.now());
      }
    };
    const fns = await Promise.all([
      listen<number | MouthFrame>("avatar-tts-mouth", onMouthEvent),
      listen<number>("avatar-sing-mouth", onMouthEvent),
      listen<{ taskId?: string; acting?: ActingPlan; emotion?: string; intensity?: number }>(
        "avatar-acting-plan",
        (event) => {
          const { acting, emotion, intensity } = event.payload ?? {};
          actingBridge.applyPlan(
            acting ?? null,
            emotion || "neutral",
            intensity ?? 0.6,
            4500,
            performance.now(),
          );
        },
      ),
      listen<{ kind: ActingCueKind }>("avatar-acting-cue", (event) => {
        if (event.payload?.kind) actingBridge.applyCue(event.payload.kind, 2400, performance.now());
      }),
      listen<{ energy: number; valence?: number }>("avatar-mood-boost", (event) => {
        if (event.payload && Number.isFinite(event.payload.energy)) {
          actingBridge.boostMood(event.payload.energy, event.payload.valence ?? 0, performance.now());
        }
      }),
      listen<ActingSettings>("avatar-acting-settings", (event) => {
        if (event.payload) actingBridge.updateSettings(event.payload);
      }),
      listen<{ name: string; autoRevert?: boolean; taskId?: string }>(
        "avatar-expression",
        (event) => {
          const payload = event.payload;
          if (!payload) return;
          const mappedEmotion = payload.name ? "happy" : "neutral";
          actingBridge.applyPlan(null, mappedEmotion, payload.name ? 0.7 : 0, 3500, performance.now());
          if (props.liveMode && payload.taskId) {
            window.setTimeout(() => {
              void emitTauri("avatar-performance-finished", {
                taskId: payload.taskId,
                part: "expression",
              });
            }, 600);
          }
        },
      ),
      listen<{ group?: string; taskId?: string } | string>("avatar-motion", async (event) => {
        const payload = event.payload;
        const group = typeof payload === "string" ? payload : payload?.group;
        const taskId = typeof payload === "string" ? undefined : payload?.taskId;
        if (group && availableMotions().includes(group)) {
          try {
            await setMotion(group, false, loadToken);
          } catch {
            // 动作不存在时静默回退
          }
        }
        if (props.liveMode && taskId) {
          window.setTimeout(() => {
            void emitTauri("avatar-performance-finished", {
              taskId,
              part: "motion",
            });
          }, 800);
        }
      }),
      listen<CameraFxPayload>("avatar-camera-fx", (event) => {
        if (props.liveMode && event.payload?.action) {
          triggerCameraFx(event.payload);
        }
      }),
      listen<ActingImpulseInput>("avatar-acting-impulse", (event) => {
        if (props.liveMode && event.payload) {
          actingBridge.applyImpulse(event.payload, performance.now());
        }
      }),
      listen<{ beatLevel: number }>("avatar-beat-frame", (event) => {
        if (props.liveMode && event.payload && Number.isFinite(event.payload.beatLevel)) {
          actingBridge.setBeatLevel(event.payload.beatLevel);
        }
      }),
      listen<{ sleepyFactor: number }>("avatar-vitality-state", (event) => {
        if (props.liveMode && event.payload && Number.isFinite(event.payload.sleepyFactor)) {
          actingBridge.setSleepyFactor(event.payload.sleepyFactor);
        }
      }),
    ]);
    if (disposed) {
      fns.forEach((unlisten) => unlisten());
      return;
    }
    unlistenEvents = fns;
  }
  await createEngine();
});

onBeforeUnmount(() => {
  disposed = true;
  loadToken += 1;
  stopLoop();
  document.removeEventListener("visibilitychange", onVisibilityChange);
  resizeObserver?.disconnect();
  resizeObserver = null;
  controls?.dispose();
  controls = null;
  unlistenEvents.forEach((unlisten) => unlisten());
  unlistenEvents = [];
  clearModel();
  vrmModule = null;
  scene?.clear();
  if (renderer) {
    renderer.dispose();
    try {
      renderer.forceContextLoss();
    } catch {
      // WebView 已销毁上下文时无需再次处理。
    }
  }
  renderer = null;
  scene = null;
  camera = null;
  lookTargetObject = null;
  loader = null;
  engineReady = false;
});

function applyImpulse(impulse: ActingImpulseInput): void {
  actingBridge.applyImpulse(impulse, performance.now());
}

defineExpose({ play, stop, resetCamera, captureCameraKey, availableMotions, triggerCameraFx, applyImpulse });
</script>

<template>
  <div ref="host" class="live3d-stage">
    <canvas ref="canvas" class="live3d-stage-canvas" />
    <template v-if="chrome">
      <div v-if="loading" class="live3d-stage-message">正在加载 Live3D 模型…</div>
      <div v-else-if="errorMessage" class="live3d-stage-message is-error">
        <strong>Live3D 加载失败</strong>
        <span>{{ errorMessage }}</span>
      </div>
      <div v-else-if="!model" class="live3d-stage-message">请选择 VRM 模型</div>
    </template>
  </div>
</template>

<style scoped>
.live3d-stage {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 320px;
  overflow: hidden;
}

.live3d-stage-canvas {
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
}

.live3d-stage-message {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  color: var(--text-secondary, #8f98aa);
  text-align: center;
  pointer-events: none;
}

.live3d-stage-message.is-error {
  color: #d45757;
}

.live3d-stage-message span {
  max-width: 520px;
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
</style>
