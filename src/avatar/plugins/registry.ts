import type { Component } from "vue";

/**
 * 功能插件注册中心：统一管理所有可用插件的元数据。
 * 每个插件 = 元数据（名称/图标/皮肤列表/默认配置/默认几何）+ 画布渲染组件。
 * 新增插件只需在本目录写一个组件并在 index.ts 里注册一行，面板与画布自动生效。
 */

/** 插件的可用皮肤（外观预设包：选皮肤 = 应用一揽子外观值，之后仍可逐项微调） */
export interface PluginSkin {
  id: string;
  label: string;
  /** 应用到外观上的覆盖值 */
  patch: Partial<PluginAppearance>;
}

/**
 * 插件外观：外框 / 背景 / 字体的完整可编辑外观。
 * 背景与边框各自支持：实色 / 渐变 / 透明（边框另有图片模式）。
 * 边框是独立的外扩层：调线宽只向外扩边框带，不压缩插件内容区。
 * 每个插件的 pluginConfig.appearance 存一份；皮肤预设只是初始覆盖。
 */
export interface PluginAppearance {
  /** 背景：填充类型（实色/渐变/透明）、两个颜色（渐变起终点）、角度、透明度 */
  bgType: "solid" | "gradient" | "none";
  bgColor: string;
  bgColor2: string;
  bgGradientAngle: number;
  bgOpacity: number;
  /** 背景图片（dataURL，空串=无）：铺满内容区，默认叠在填充色之上 */
  bgImage: string;
  /** 背景图图层：bottom=填充色之上（默认，不遮内容）；top=内容之上（可作内容遮罩，仍压在边框下） */
  bgImageLayer: "bottom" | "top";
  /** 边框：类型（无/实色/渐变/图片）、两个颜色（渐变）、角度、线宽、圆角、装饰图 */
  borderType: "none" | "solid" | "gradient" | "image";
  borderColor: string;
  borderColor2: string;
  borderGradientAngle: number;
  borderWidth: number;
  borderRadius: number;
  borderImage: string;
  /** 内边距 px */
  padding: number;
  /** 字体：族、颜色、字号倍率（跟随窗口高度）、加粗 */
  fontFamily: string;
  fontColor: string;
  fontSize: number;
  bold: boolean;
}

export function defaultAppearance(): PluginAppearance {
  return {
    bgType: "solid",
    bgColor: "#141826",
    bgColor2: "#2b3550",
    bgGradientAngle: 160,
    bgOpacity: 65,
    bgImage: "",
    bgImageLayer: "bottom",
    borderType: "none",
    borderColor: "#8a97e8",
    borderColor2: "#4a56b8",
    borderGradientAngle: 160,
    borderWidth: 0,
    borderRadius: 10,
    borderImage: "",
    padding: 8,
    fontFamily: "",
    fontColor: "#ffffff",
    fontSize: 1,
    bold: false,
  };
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** 从插件配置里读外观（缺项回退默认值，容忍旧数据与脏数据） */
export function appearanceOf(config: Record<string, unknown> | undefined): PluginAppearance {
  const base = defaultAppearance();
  if (!config || typeof config !== "object") return base;
  const raw = (config.appearance ?? {}) as Partial<PluginAppearance>;
  const color = (value: unknown, fallback: string): string =>
    typeof value === "string" && COLOR_RE.test(value) ? value : fallback;
  const num = (value: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const image = (value: unknown): string =>
    typeof value === "string" && value.startsWith("data:image/") ? value : "";
  // 旧数据迁移：无 borderType 字段时按 有图→image / 有色有线→solid / 其余→none 推断
  let borderType: PluginAppearance["borderType"];
  if (raw.borderType === "solid" || raw.borderType === "gradient" || raw.borderType === "image") {
    borderType = raw.borderType;
  } else if (image(raw.borderImage)) {
    borderType = "image";
  } else if (
    typeof raw.borderColor === "string" &&
    raw.borderColor.trim() &&
    num(raw.borderWidth, 0, 40, base.borderWidth) > 0
  ) {
    borderType = "solid";
  } else {
    borderType = "none";
  }
  return {
    bgType:
      raw.bgType === "solid" || raw.bgType === "gradient" || raw.bgType === "none"
        ? raw.bgType
        : "solid",
    bgColor: color(raw.bgColor, base.bgColor),
    bgColor2: color(raw.bgColor2, base.bgColor2),
    bgGradientAngle: num(raw.bgGradientAngle, 0, 360, base.bgGradientAngle),
    bgOpacity: num(raw.bgOpacity, 0, 100, base.bgOpacity),
    bgImage: image(raw.bgImage),
    bgImageLayer: raw.bgImageLayer === "top" ? "top" : "bottom",
    borderType,
    borderColor: color(raw.borderColor, base.borderColor),
    borderColor2: color(raw.borderColor2, base.borderColor2),
    borderGradientAngle: num(raw.borderGradientAngle, 0, 360, base.borderGradientAngle),
    borderWidth: num(raw.borderWidth, 0, 40, base.borderWidth),
    borderRadius: num(raw.borderRadius, 0, 60, base.borderRadius),
    borderImage: image(raw.borderImage),
    padding: num(raw.padding, 0, 40, base.padding),
    fontFamily:
      typeof raw.fontFamily === "string" && raw.fontFamily.length < 120
        ? raw.fontFamily
        : base.fontFamily,
    fontColor: color(raw.fontColor, base.fontColor),
    fontSize: num(raw.fontSize, 0.5, 3, base.fontSize),
    bold: raw.bold === true,
  };
}

/** 应用皮肤预设：默认值打底 + 皮肤覆盖（返回新对象，不修改原配置） */
export function applySkin(skin: PluginSkin): PluginAppearance {
  return { ...defaultAppearance(), ...skin.patch };
}

/**
 * 内容/背景层的实际圆角：图片边框的内边界永远是直角（border-image 不能画圆角内边），
 * 背景按 borderRadius 切圆角就会在四角露出一块三角缝隙、透出皮套窗口背景。
 * 所以图片边框时内容区按直角收边（外圈圆角由边框裁剪框负责），边框带与背景严丝合缝。
 */
export function innerRadius(appearance: PluginAppearance): number {
  const isImageBorder =
    appearance.borderType === "image" && appearance.borderWidth > 0 && !!appearance.borderImage;
  return isImageBorder ? 0 : appearance.borderRadius;
}

/** 背景层样式：实色/渐变/透明填充 + 可选背景图（叠在填充之上），圆角跟随外观 */
export function backdropStyle(appearance: PluginAppearance): Record<string, string | undefined> {
  const colorLayer =
    appearance.bgType === "solid"
      ? rgba(appearance.bgColor, appearance.bgOpacity)
      : appearance.bgType === "gradient"
        ? `linear-gradient(${appearance.bgGradientAngle}deg, ${rgba(appearance.bgColor, appearance.bgOpacity)}, ${rgba(appearance.bgColor2, appearance.bgOpacity)})`
        : "transparent";
  const style: Record<string, string | undefined> = {
    borderRadius: `${innerRadius(appearance)}px`,
  };
  if (appearance.bgImage && appearance.bgImageLayer !== "top") {
    // 背景图叠在填充色之上（「内容上」图层时移到内容层之上，见 bgImageTop）
    if (appearance.bgType === "solid") {
      style.backgroundColor = colorLayer;
      style.backgroundImage = `url("${appearance.bgImage}")`;
    } else {
      style.backgroundImage =
        colorLayer === "transparent"
          ? `url("${appearance.bgImage}")`
          : `url("${appearance.bgImage}"), ${colorLayer}`;
    }
    style.backgroundSize = "100% 100%";
    style.backgroundPosition = "center";
    style.backgroundRepeat = "no-repeat";
  } else {
    style.background = colorLayer;
  }
  return style;
}

/** 背景图「内容上」图层的素材：仅当 bgImageLayer === "top" 时返回 dataURL，否则 null（null = 不渲染该层） */
export function bgImageTop(appearance: PluginAppearance): string | null {
  if (!appearance.bgImage || appearance.bgImageLayer !== "top") return null;
  return appearance.bgImage;
}

/** 边框外扩裁剪框：包住边框层，向外扩充 borderWidth；圆角与插件同心，图片边框的圆角靠它裁剪 */
export function frameClipStyle(
  appearance: PluginAppearance,
): Record<string, string | undefined> | null {
  if (appearance.borderType === "none" || appearance.borderWidth <= 0) return null;
  const w = Math.round(appearance.borderWidth);
  return {
    top: `${-w}px`,
    right: `${-w}px`,
    bottom: `${-w}px`,
    left: `${-w}px`,
    borderRadius: `${appearance.borderRadius + w}px`,
  };
}

/**
 * 边框层样式（实色/渐变）：填满外扩裁剪框；调线宽只向外扩边框带，不压缩插件内容区。
 * 图片边框请用 frameImageStyle（整图等比例放大，不用本函数）。
 */
export function frameStyle(appearance: PluginAppearance): Record<string, string | undefined> | null {
  if (appearance.borderType === "none" || appearance.borderType === "image" || appearance.borderWidth <= 0) {
    return null;
  }
  const w = Math.round(appearance.borderWidth);
  const base: Record<string, string | undefined> = {
    borderRadius: `${appearance.borderRadius + w}px`,
  };
  if (appearance.borderType === "solid") {
    return { ...base, border: `${w}px solid ${appearance.borderColor}` };
  }
  // 渐变环：整盒铺渐变 + mask 挖出内容区（内圆角 = 圆角）
  return {
    ...base,
    border: `${w}px solid transparent`,
    background: `linear-gradient(${appearance.borderGradientAngle}deg, ${appearance.borderColor}, ${appearance.borderColor2}) border-box`,
    WebkitMask: "linear-gradient(#fff 0 0) padding-box, linear-gradient(#fff 0 0)",
    WebkitMaskComposite: "xor",
    mask: "linear-gradient(#fff 0 0) padding-box, linear-gradient(#fff 0 0)",
    maskComposite: "exclude",
  };
}

/**
 * 图片边框层：用 CSS border-image 九宫格绘制——图片四边对齐边框带四边，四角取图片四角，
 * 中心不填充（content 透明），插件内容照常显示；不依赖 mask，合成渲染路径稳定，
 * 主窗口预览/皮套窗口表现一致。边框带宽度 = borderWidth，随「边框区域」调节。
 * 返回 null = 无图片边框。
 */
export function frameImageStyle(
  appearance: PluginAppearance,
): Record<string, string | undefined> | null {
  if (appearance.borderType !== "image" || appearance.borderWidth <= 0 || !appearance.borderImage) {
    return null;
  }
  const w = Math.round(appearance.borderWidth);
  return {
    boxSizing: "border-box",
    border: `${w}px solid transparent`,
    borderImageSource: `url("${appearance.borderImage}")`,
    borderImageSlice: "25%",
    borderImageWidth: `${w}px`,
    borderImageRepeat: "stretch",
  };
}

/** 内容层样式：字体族/颜色/粗细 + 内边距 + 字号（窗口高度百分比 × 插件字号基准） */
export function contentStyle(
  appearance: PluginAppearance,
  fontScale: number,
): Record<string, string | undefined> {
  return {
    padding: `${appearance.padding}px`,
    borderRadius: `${innerRadius(appearance)}px`,
    color: appearance.fontColor,
    fontFamily: appearance.fontFamily || undefined,
    fontWeight: appearance.bold ? "700" : "400",
    fontSize: `${(appearance.fontSize * fontScale).toFixed(2)}cqh`,
  };
}

function hexRgb(hex: string): string {
  const value = hex.replace("#", "");
  return `${parseInt(value.slice(0, 2), 16)}, ${parseInt(value.slice(2, 4), 16)}, ${parseInt(value.slice(4, 6), 16)}`;
}

function rgba(hex: string, opacity: number): string {
  return `rgba(${hexRgb(hex)}, ${(Math.min(100, Math.max(0, opacity)) / 100).toFixed(2)})`;
}

/** 插件节点的画布渲染组件接收的统一 props */
export interface PluginStageProps {
  /** 插件专属配置（decoration.pluginConfig） */
  config: Record<string, unknown>;
  /** 当前使用的皮肤 id（decoration.skinId） */
  skinId: string;
  /** true=皮套窗口直播态（不响应编辑交互）；false=装扮台编辑态 */
  readonly: boolean;
}

/** 插件节点加入画布时的默认几何（占窗口百分比） */
export interface PluginGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
}

export interface AvatarPlugin {
  /** 插件唯一标识（decoration.pluginId） */
  id: string;
  /** 展示名 */
  label: string;
  /** 主题色（选中高亮、列表图标描边色） */
  color: string;
  /** 面板/列表用的镂空 SVG（inner markup，stroke/fill 用 currentColor） */
  icon: string;
  /** 可用皮肤列表（首个为默认） */
  skins: PluginSkin[];
  /** 默认皮肤 id（缺省取 skins[0]） */
  defaultSkinId?: string;
  /** 默认专属配置 */
  defaultConfig(): Record<string, unknown>;
  /** 加入画布时的默认几何与层级 */
  defaultGeometry(): PluginGeometry;
  /** 画布渲染组件（接收 PluginStageProps） */
  Stage: Component;
  /** 右侧属性面板里的插件专属配置编辑器（接收 PluginPanelProps，可选） */
  Panel?: Component;
}

/** 插件配置面板组件接收的统一 props */
export interface PluginPanelProps {
  /** 当前 pluginConfig */
  config: Record<string, unknown>;
  /** 当前模型的动作清单（动作编排类插件用） */
  motions: string[];
  /** 当前模型的表情清单（动作编排类插件用） */
  expressions: string[];
}

export interface PluginPanelEmits {
  /** 整体替换 pluginConfig（面板内部改完发回新对象） */
  (event: "update", config: Record<string, unknown>): void;
}

class PluginRegistry {
  private readonly plugins = new Map<string, AvatarPlugin>();

  private canonicalId(id: string): string {
    return id === "gift-menu" ? "gift" : id;
  }

  register(plugin: AvatarPlugin): void {
    if (!plugin.id) throw new Error("插件注册失败：id 不能为空");
    if (this.plugins.has(plugin.id)) {
      throw new Error(`插件注册失败：重复 id「${plugin.id}」`);
    }
    this.plugins.set(plugin.id, plugin);
  }

  has(id: string): boolean {
    return this.plugins.has(this.canonicalId(id));
  }

  get(id: string): AvatarPlugin | undefined {
    return this.plugins.get(this.canonicalId(id));
  }

  /** 全部已注册插件（按注册顺序） */
  list(): AvatarPlugin[] {
    return [...this.plugins.values()];
  }
}

/** 全局唯一注册表实例：App 初始化时通过 plugins/index.ts 完成注册 */
export const pluginRegistry = new PluginRegistry();

/** 取插件默认皮肤 id（未配置时回退第一个皮肤，无皮肤时返回空串） */
export function defaultSkinIdOf(plugin: AvatarPlugin): string {
  return plugin.defaultSkinId ?? plugin.skins[0]?.id ?? "";
}

/** 取插件的画布渲染组件；未注册时返回 null（调用方渲染占位提示） */
export function pluginStageComponent(id: string): Component | null {
  return pluginRegistry.get(id)?.Stage ?? null;
}
