#!/usr/bin/env python3
"""生成原创、可重复构建的 VRM 1.0 Demo；只使用 Python 标准库。

这个机器人仅用于验证 VRM 加载、内嵌动画和相机轨道，不是任何 Live2D 角色的复刻。
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import struct
from typing import Iterable


ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "live3D" / "Demo"
MODEL_PATH = OUT_DIR / "LiveAgentLinkDemo.vrm"


class Glb:
    def __init__(self) -> None:
        self.binary = bytearray()
        self.buffer_views: list[dict] = []
        self.accessors: list[dict] = []

    def view(self, data: bytes, target: int | None = None) -> int:
        while len(self.binary) % 4:
            self.binary.append(0)
        index = len(self.buffer_views)
        view = {"buffer": 0, "byteOffset": len(self.binary), "byteLength": len(data)}
        if target is not None:
            view["target"] = target
        self.buffer_views.append(view)
        self.binary.extend(data)
        return index

    def accessor(self, values: Iterable, kind: str, component: int, target: int | None = None) -> int:
        values = list(values)
        widths = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}
        formats = {5126: "f", 5125: "I", 5123: "H"}
        width = widths[kind]
        flat = [item for value in values for item in (value if width > 1 else [value])]
        data = struct.pack("<" + formats[component] * len(flat), *flat)
        result = {
            "bufferView": self.view(data, target),
            "componentType": component,
            "count": len(values),
            "type": kind,
        }
        if kind == "VEC3" and target == 34962:
            result["min"] = [min(value[i] for value in values) for i in range(3)]
            result["max"] = [max(value[i] for value in values) for i in range(3)]
        index = len(self.accessors)
        self.accessors.append(result)
        return index


def cube(glb: Glb, size: tuple[float, float, float]) -> dict:
    sx, sy, sz = (value / 2 for value in size)
    corners = [
        (-sx, -sy, -sz), (sx, -sy, -sz), (sx, sy, -sz), (-sx, sy, -sz),
        (-sx, -sy, sz), (sx, -sy, sz), (sx, sy, sz), (-sx, sy, sz),
    ]
    faces = [
        ((0, 0, -1), [0, 3, 2, 1]), ((0, 0, 1), [4, 5, 6, 7]),
        ((-1, 0, 0), [0, 4, 7, 3]), ((1, 0, 0), [1, 2, 6, 5]),
        ((0, -1, 0), [0, 1, 5, 4]), ((0, 1, 0), [3, 7, 6, 2]),
    ]
    positions, normals, indices = [], [], []
    for normal, face in faces:
        base = len(positions)
        positions.extend(corners[index] for index in face)
        normals.extend([normal] * 4)
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return {
        "primitives": [{
            "attributes": {
                "POSITION": glb.accessor(positions, "VEC3", 5126, 34962),
                "NORMAL": glb.accessor(normals, "VEC3", 5126, 34962),
            },
            "indices": glb.accessor(indices, "SCALAR", 5123, 34963),
        }]
    }


def quat(x: float = 0, y: float = 0, z: float = 0) -> tuple[float, float, float, float]:
    """XYZ 欧拉角转四元数，角度单位为度。"""
    x, y, z = (math.radians(value) / 2 for value in (x, y, z))
    cx, sx, cy, sy, cz, sz = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    return (
        sx * cy * cz - cx * sy * sz,
        cx * sy * cz + sx * cy * sz,
        cx * cy * sz - sx * sy * cz,
        cx * cy * cz + sx * sy * cz,
    )


def animation(glb: Glb, name: str, times: list[float], tracks: dict[int, list[tuple[float, float, float]]]) -> dict:
    time_accessor = glb.accessor(times, "SCALAR", 5126)
    channels, samplers = [], []
    for node, rotations in tracks.items():
        values = [quat(*rotation) for rotation in rotations]
        sampler = len(samplers)
        samplers.append({
            "input": time_accessor,
            "output": glb.accessor(values, "VEC4", 5126),
            "interpolation": "LINEAR",
        })
        channels.append({"sampler": sampler, "target": {"node": node, "path": "rotation"}})
    return {"name": name, "channels": channels, "samplers": samplers}


def build() -> bytes:
    glb = Glb()
    materials = [
        {"name": "深蓝", "pbrMetallicRoughness": {"baseColorFactor": [0.055, 0.12, 0.24, 1], "metallicFactor": 0.35, "roughnessFactor": 0.45}},
        {"name": "青蓝", "pbrMetallicRoughness": {"baseColorFactor": [0.12, 0.7, 0.9, 1], "metallicFactor": 0.15, "roughnessFactor": 0.35}},
        {"name": "浅色", "pbrMetallicRoughness": {"baseColorFactor": [0.82, 0.92, 1, 1], "metallicFactor": 0.1, "roughnessFactor": 0.5}},
        {"name": "珊瑚", "pbrMetallicRoughness": {"baseColorFactor": [1, 0.32, 0.32, 1], "metallicFactor": 0.05, "roughnessFactor": 0.5}},
    ]
    for material in materials:
        material["doubleSided"] = False

    nodes: list[dict] = []
    bones: dict[str, int] = {}

    def node(name: str, translation=(0.0, 0.0, 0.0), children=None, mesh=None) -> int:
        value = {"name": name, "translation": list(translation)}
        if children:
            value["children"] = children
        if mesh is not None:
            value["mesh"] = mesh
        index = len(nodes)
        nodes.append(value)
        return index

    meshes: list[dict] = []

    def visual(name: str, size: tuple[float, float, float], offset=(0.0, 0.0, 0.0), material=0) -> int:
        mesh = cube(glb, size)
        mesh["primitives"][0]["material"] = material
        mesh_index = len(meshes)
        meshes.append(mesh)
        return node(name, offset, mesh=mesh_index)

    # 所有必需 humanoid 骨骼均为真实节点；可见几何作为骨骼子节点。
    hips_visual = visual("HipsMesh", (0.38, 0.22, 0.24), material=0)
    hips = node("Hips", (0, 0.88, 0), [hips_visual])
    bones["hips"] = hips
    spine_visual = visual("SpineMesh", (0.4, 0.3, 0.24), (0, 0.13, 0), 0)
    spine = node("Spine", (0, 0.12, 0), [spine_visual])
    bones["spine"] = spine
    chest_visual = visual("ChestMesh", (0.48, 0.34, 0.27), (0, 0.15, 0), 1)
    chest = node("Chest", (0, 0.28, 0), [chest_visual])
    bones["chest"] = chest
    neck = node("Neck", (0, 0.34, 0))
    bones["neck"] = neck
    head_visual = visual("HeadMesh", (0.38, 0.38, 0.34), (0, 0.18, 0), 2)
    face_visual = visual("FacePanel", (0.28, 0.16, 0.025), (0, 0.17, 0.18), 0)
    eye_left = visual("EyeLeft", (0.055, 0.055, 0.02), (-0.075, 0.19, 0.2), 1)
    eye_right = visual("EyeRight", (0.055, 0.055, 0.02), (0.075, 0.19, 0.2), 1)
    head = node("Head", (0, 0.12, 0), [head_visual, face_visual, eye_left, eye_right])
    bones["head"] = head

    def arm(side: str, sign: int) -> None:
        shoulder_visual = visual(f"{side}ShoulderMesh", (0.18, 0.18, 0.22), material=1)
        shoulder = node(f"{side}Shoulder", (0.31 * sign, 0.24, 0), [shoulder_visual])
        bones[f"{side.lower()}Shoulder"] = shoulder
        upper_visual = visual(f"{side}UpperArmMesh", (0.15, 0.36, 0.16), (0, -0.17, 0), 0)
        upper = node(f"{side}UpperArm", (0.07 * sign, -0.03, 0), [upper_visual])
        bones[f"{side.lower()}UpperArm"] = upper
        lower_visual = visual(f"{side}LowerArmMesh", (0.13, 0.34, 0.14), (0, -0.16, 0), 2)
        lower = node(f"{side}LowerArm", (0, -0.35, 0), [lower_visual])
        bones[f"{side.lower()}LowerArm"] = lower
        hand_visual = visual(f"{side}HandMesh", (0.15, 0.16, 0.14), (0, -0.07, 0), 1)
        hand = node(f"{side}Hand", (0, -0.34, 0), [hand_visual])
        bones[f"{side.lower()}Hand"] = hand
        nodes[upper].setdefault("children", []).extend([lower])
        nodes[lower].setdefault("children", []).append(hand)
        nodes[shoulder].setdefault("children", []).append(upper)
        nodes[chest].setdefault("children", []).append(shoulder)

    def leg(side: str, sign: int) -> None:
        upper_visual = visual(f"{side}UpperLegMesh", (0.18, 0.4, 0.2), (0, -0.18, 0), 0)
        upper = node(f"{side}UpperLeg", (0.12 * sign, -0.1, 0), [upper_visual])
        bones[f"{side.lower()}UpperLeg"] = upper
        lower_visual = visual(f"{side}LowerLegMesh", (0.16, 0.38, 0.17), (0, -0.18, 0), 2)
        lower = node(f"{side}LowerLeg", (0, -0.39, 0), [lower_visual])
        bones[f"{side.lower()}LowerLeg"] = lower
        foot_visual = visual(f"{side}FootMesh", (0.19, 0.13, 0.32), (0, -0.055, 0.07), 3)
        foot = node(f"{side}Foot", (0, -0.38, 0), [foot_visual])
        bones[f"{side.lower()}Foot"] = foot
        nodes[upper].setdefault("children", []).append(lower)
        nodes[lower].setdefault("children", []).append(foot)
        nodes[hips].setdefault("children", []).append(upper)

    arm("Left", 1)
    arm("Right", -1)
    leg("Left", 1)
    leg("Right", -1)
    nodes[hips].setdefault("children", []).append(spine)
    nodes[spine].setdefault("children", []).append(chest)
    nodes[chest].setdefault("children", []).append(neck)
    nodes[neck].setdefault("children", []).append(head)

    idle_times = [0, 1, 2, 3, 4]
    idle = animation(glb, "Idle", idle_times, {
        bones["chest"]: [(1, 0, 0), (2, 0, 1), (1, 0, 0), (0, 0, -1), (1, 0, 0)],
        bones["leftUpperArm"]: [(0, 0, -5)] * 5,
        bones["rightUpperArm"]: [(0, 0, 5)] * 5,
        bones["head"]: [(0, -3, 0), (0, 0, 1), (0, 3, 0), (0, 0, -1), (0, -3, 0)],
    })
    dance_times = [index * 0.5 for index in range(17)]
    dance_tracks = {}
    for key, phase, amplitude, axis in [
        ("leftUpperArm", 0, 75, "z"), ("rightUpperArm", 180, 75, "z"),
        ("leftUpperLeg", 180, 30, "x"), ("rightUpperLeg", 0, 30, "x"),
        ("leftLowerArm", 0, 28, "x"), ("rightLowerArm", 180, 28, "x"),
        ("hips", 0, 12, "y"), ("head", 90, 14, "y"),
    ]:
        values = []
        for time in dance_times:
            wave = math.sin(time * math.pi + math.radians(phase))
            if key == "leftUpperArm":
                values.append((12 * wave, 0, -20 - amplitude * (0.5 + 0.5 * wave)))
            elif key == "rightUpperArm":
                values.append((-12 * wave, 0, 20 + amplitude * (0.5 + 0.5 * wave)))
            else:
                rotation = [0.0, 0.0, 0.0]
                rotation["xyz".index(axis)] = amplitude * wave
                values.append(tuple(rotation))
        dance_tracks[bones[key]] = values
    dance = animation(glb, "Dance", dance_times, dance_tracks)

    human_bones = {name: {"node": index} for name, index in bones.items()}
    document = {
        "asset": {"version": "2.0", "generator": "LiveAgentLink original VRM demo", "copyright": "LiveAgentLink"},
        "scene": 0,
        "scenes": [{"nodes": [hips]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "animations": [idle, dance],
        "buffers": [{"byteLength": len(glb.binary)}],
        "bufferViews": glb.buffer_views,
        "accessors": glb.accessors,
        "extensionsUsed": ["VRMC_vrm"],
        "extensionsRequired": ["VRMC_vrm"],
        "extensions": {
            "VRMC_vrm": {
                "specVersion": "1.0",
                "meta": {
                    "name": "LiveAgentLink Demo Robot",
                    "version": "1.0.0",
                    "authors": ["LiveAgentLink"],
                    "licenseUrl": "https://vrm.dev/licenses/1.0/",
                    "avatarPermission": "onlyAuthor",
                    "allowExcessivelyViolentUsage": False,
                    "allowExcessivelySexualUsage": False,
                    "commercialUsage": "personalNonProfit",
                    "allowPoliticalOrReligiousUsage": False,
                    "allowAntisocialOrHateUsage": False,
                    "creditNotation": "required",
                    "allowRedistribution": False,
                    "modification": "allowModification",
                },
                "humanoid": {"humanBones": human_bones},
                "expressions": {"preset": {"aa": {"isBinary": False, "binds": []}}},
            }
        },
    }
    # material 是 mesh primitive 的属性，不应误写到 node 上。
    for value in nodes:
        value.pop("material", None)
        value.pop("skin", None)
    json_data = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    json_data += b" " * ((-len(json_data)) % 4)
    binary = bytes(glb.binary) + b"\0" * ((-len(glb.binary)) % 4)
    total = 12 + 8 + len(json_data) + 8 + len(binary)
    return b"".join([
        struct.pack("<4sII", b"glTF", 2, total),
        struct.pack("<I4s", len(json_data), b"JSON"), json_data,
        struct.pack("<I4s", len(binary), b"BIN\0"), binary,
    ])


PERFORMANCE = {
    "version": 1,
    "name": "示例：推近与环绕",
    "summary": "内嵌 Dance 动作，正面开场，右前推近，侧面环绕，最后回正。",
    "duration": 8,
    "loop": False,
    "motion": "Dance",
    "camera": {"keys": [
        {"id": "demo-front", "time": 0, "label": "正面全身", "azimuth": 0, "elevation": 8, "distance": 3.4, "target": [0, 1, 0], "fov": 35, "roll": 0, "transition": "smooth"},
        {"id": "demo-right", "time": 2, "label": "右前向中心", "azimuth": 38, "elevation": 8, "distance": 3.2, "target": [0, 1, 0], "fov": 35, "roll": 0, "transition": "smooth"},
        {"id": "demo-half", "time": 4, "label": "半身推近", "azimuth": 20, "elevation": 8, "distance": 2.05, "target": [0, 1.25, 0], "fov": 32, "roll": 0, "transition": "smooth"},
        {"id": "demo-side", "time": 6, "label": "侧面", "azimuth": 90, "elevation": 6, "distance": 3.4, "target": [0, 1, 0], "fov": 35, "roll": 0, "transition": "smooth"},
        {"id": "demo-end", "time": 8, "label": "正面全身", "azimuth": 0, "elevation": 8, "distance": 3.4, "target": [0, 1, 0], "fov": 35, "roll": 0, "transition": "smooth"},
    ]},
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="覆盖此前生成的 Demo 文件")
    args = parser.parse_args()
    targets = [MODEL_PATH, OUT_DIR / "Performances" / "示例镜头.live3d.json"]
    if not args.force and any(path.exists() for path in targets):
        raise SystemExit("Demo 已存在；确认需要重新生成时使用 --force")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    targets[1].parent.mkdir(parents=True, exist_ok=True)
    MODEL_PATH.write_bytes(build())
    targets[1].write_text(json.dumps(PERFORMANCE, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Generated {MODEL_PATH} ({MODEL_PATH.stat().st_size} bytes)")
    print(f"Generated {targets[1]}")


if __name__ == "__main__":
    main()
