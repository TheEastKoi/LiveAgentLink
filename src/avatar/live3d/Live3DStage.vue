<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { AnimationClip, AnimationMixer, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { VRM } from "@pixiv/three-vrm";

import type { Live3dModelInfo, Live3dUiState } from "../../types";
import { live3dAssetUrl, live3dModelUrl } from "./link";
import {
  cameraPosition,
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
  performanceDocument?: Live3dPerformance | null;
  playhead?: number;
}>(), {
  active: true,
  chrome: true,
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
let renderer: WebGLRenderer | null = null;
let scene: Scene | null = null;
let camera: PerspectiveCamera | null = null;
let loader: GLTFLoader | null = null;
let vrm: VRM | null = null;
let mixer: AnimationMixer | null = null;
let resizeObserver: ResizeObserver | null = null;
let raf = 0;
let lastFrame = 0;
let lastTimeEmit = 0;
let loadToken = 0;
let playToken = 0;
let engineReady = false;
let currentDocument: Live3dPerformance | null = null;
let currentTime = 0;
let playing = false;
let mouthTarget = 0;
let mouthValue = 0;
let mouthAt = 0;
let unlistenMouth: UnlistenFn | null = null;
const clips = new Map<string, AnimationClip>();
const externalClips = new Map<string, Promise<AnimationClip>>();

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
  camera.lookAt(new three.Vector3(...key.target));
  camera.rotateZ(key.roll * Math.PI / 180);
  camera.updateProjectionMatrix();
}

function resetCamera(): void {
  applyCamera(defaultCameraKey());
}

function availableMotions(): string[] {
  const names = [...clips.keys(), ...(props.model?.motions ?? [])];
  return [...new Set(names)];
}

function stopActions(): void {
  mixer?.stopAllAction();
}

function startIdle(): void {
  if (!mixer || !three) return;
  stopActions();
  const idle = [...clips.entries()].find(([name]) => /idle|待机/i.test(name))?.[1];
  if (!idle) return;
  mixer.clipAction(idle).reset().setLoop(three.LoopRepeat, Infinity).play();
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
  stopActions();
  if (!clip) {
    startIdle();
    return;
  }
  const action = mixer.clipAction(clip);
  action.reset();
  action.setLoop(loop ? three.LoopRepeat : three.LoopOnce, loop ? Infinity : 1);
  action.clampWhenFinished = true;
  action.play();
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
  startIdle();
  resetCamera();
  emit("ended");
}

function tick(now: number): void {
  raf = 0;
  if (!shouldRun()) return;
  raf = requestAnimationFrame(tick);
  if (now - lastFrame < 1000 / 30 - 1) return;
  const delta = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;
  if (!three || !renderer || !scene || !camera) return;

  mixer?.update(delta);
  if (vrm?.expressionManager) {
    if (now - mouthAt > 250) mouthTarget = 0;
    mouthValue += (mouthTarget - mouthValue) * (mouthTarget > mouthValue ? 0.5 : 0.2);
    if (mouthValue < 0.005) mouthValue = 0;
    vrm.expressionManager.setValue("aa", mouthValue);
  }
  vrm?.update(delta);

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
    const time = playing ? currentTime : props.playhead;
    applyCamera(sampleCamera(documentValue, time));
    if (playing && now - lastTimeEmit > 80) {
      lastTimeEmit = now;
      emit("time", currentTime);
    }
  } else {
    resetCamera();
  }
  renderer.render(scene, camera);
}

async function play(value: Live3dPerformance): Promise<void> {
  if (!vrm || !mixer) throw new Error("请先等待 Live3D 模型加载完成");
  const documentValue = normalizeLive3dPerformance(value);
  currentDocument = documentValue;
  currentTime = 0;
  playing = true;
  const token = ++playToken;
  emit("time", 0);
  try {
    await setMotion(documentValue.motion, documentValue.loop, loadToken);
    if (token !== playToken) return;
    applyCamera(sampleCamera(documentValue, 0));
    startLoop();
  } catch (error) {
    if (token === playToken) {
      playing = false;
      currentDocument = null;
      startIdle();
      throw error;
    }
  }
}

function stop(): void {
  playToken += 1;
  playing = false;
  currentDocument = null;
  currentTime = 0;
  startIdle();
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

function clearModel(): void {
  playToken += 1;
  playing = false;
  currentDocument = null;
  currentTime = 0;
  stopActions();
  if (vrm && scene) {
    scene.remove(vrm.scene);
    disposeObject(vrm.scene);
  }
  vrm = null;
  mixer = null;
  clips.clear();
  externalClips.clear();
  mouthValue = 0;
  mouthTarget = 0;
}

async function loadModel(): Promise<void> {
  if (!engineReady || !loader || !scene || !three) return;
  const token = ++loadToken;
  clearModel();
  emit("clips", []);
  const state = props.state;
  const model = props.model;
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
      disposeObject(gltf.scene);
      return;
    }
    const nextVrm = gltf.userData.vrm as VRM | undefined;
    if (!nextVrm) throw new Error("文件已读取，但没有有效的 VRM 人形数据");
    vrm = nextVrm;
    // 统一到约 1.7 米高、脚底落地和画面中心，镜头预设不随模型原始尺度失控。
    const bounds = new three.Box3().setFromObject(vrm.scene);
    const size = bounds.getSize(new three.Vector3());
    const center = bounds.getCenter(new three.Vector3());
    const scale = size.y > 0.01 ? 1.7 / size.y : 1;
    vrm.scene.scale.multiplyScalar(scale);
    vrm.scene.position.x -= center.x * scale;
    vrm.scene.position.z -= center.z * scale;
    vrm.scene.position.y -= bounds.min.y * scale;
    scene.add(vrm.scene);
    mixer = new three.AnimationMixer(vrm.scene);
    gltf.animations.forEach((clip, index) => {
      if (!clip.name) clip.name = `Clip ${index + 1}`;
      clips.set(clip.name, clip);
    });
    loading.value = false;
    emit("status", "ready");
    emit("clips", availableMotions());
    startIdle();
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
    const [threeModule, loaderModule, vrmModule, animationModule] = await Promise.all([
      import("three"),
      import("three/examples/jsm/loaders/GLTFLoader.js"),
      import("@pixiv/three-vrm"),
      import("@pixiv/three-vrm-animation"),
    ]);
    // 动态导入期间用户可能已经离开 Tab；不要在已卸载组件上创建 WebGL 上下文。
    if (!canvas.value || !host.value) return;
    three = threeModule;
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
    scene.add(new three.HemisphereLight(0xffffff, 0x46516c, 2.1));
    const keyLight = new three.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(2.5, 4, 4);
    scene.add(keyLight);
    const fillLight = new three.DirectionalLight(0x8fb8ff, 0.8);
    fillLight.position.set(-3, 1, 2);
    scene.add(fillLight);
    loader = new loaderModule.GLTFLoader();
    loader.register((parser) => new vrmModule.VRMLoaderPlugin(parser));
    loader.register((parser) => new animationModule.VRMAnimationLoaderPlugin(parser));
    engineReady = true;
    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host.value);
    resize();
    resetCamera();
    await loadModel();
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
  () => [props.state, props.model] as const,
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
    unlistenMouth = await listen<number>("avatar-tts-mouth", (event) => {
      mouthTarget = Math.min(1, Math.max(0, event.payload));
      mouthAt = performance.now();
    });
  }
  await createEngine();
});

onBeforeUnmount(() => {
  loadToken += 1;
  stopLoop();
  document.removeEventListener("visibilitychange", onVisibilityChange);
  resizeObserver?.disconnect();
  resizeObserver = null;
  unlistenMouth?.();
  unlistenMouth = null;
  clearModel();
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
  loader = null;
  engineReady = false;
});

defineExpose({ play, stop, resetCamera, availableMotions });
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
