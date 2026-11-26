// 无窗口验证 Demo 是否通过项目实际使用的 GLTFLoader + VRMLoaderPlugin。
import { readFile } from "node:fs/promises";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin } from "@pixiv/three-vrm";

const data = await readFile("live3D/Demo/LiveAgentLinkDemo.vrm");
const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));
const gltf = await loader.parseAsync(buffer, "");
const vrm = gltf.userData.vrm;
if (!vrm) throw new Error("GLTFLoader 未生成 VRM 实例");
const clips = gltf.animations.map((clip) => clip.name);
if (clips.join(",") !== "Idle,Dance") throw new Error(`内嵌动作不完整：${clips.join(",")}`);
console.log(JSON.stringify({
  vrm: vrm.meta?.name,
  clips,
  humanoidBones: Object.keys(vrm.humanoid.humanBones).length,
  sceneChildren: vrm.scene.children.length,
}));
