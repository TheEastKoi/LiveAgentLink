import { reactive } from "vue";
import { api, type DouyinGiftCatalogItem } from "../../api";
import type { LivePlatform } from "./feed";

const hasTauriIpc = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const BUILTIN_TIKTOK_GIFTS: DouyinGiftCatalogItem[] = [
  {
    id: "6247",
    name: "Heart",
    diamondCount: 1,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/dd300fd35a757d751301fba862a258f1~tplv-obj.webp",
  },
  {
    id: "7934",
    name: "Heart Me",
    diamondCount: 1,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/d56945782445b0b8c8658ed44f894c7b~tplv-resize:258:258.webp",
  },
  {
    id: "5655",
    name: "Rose",
    diamondCount: 1,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/eba3a9bb85c33e017f3648eaf88d7189~tplv-obj.webp",
  },
  {
    id: "5487",
    name: "Finger Heart",
    diamondCount: 5,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/a4c4dc437fd3a6632aba149769491f49.png~tplv-obj.webp",
  },
  {
    id: "6064",
    name: "GG",
    diamondCount: 1,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/3f02fa9594bd1495ff4e8aa5ae265eef~tplv-obj.webp",
  },
  {
    id: "5827",
    name: "Ice Cream Cone",
    diamondCount: 1,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/968820bc85e274713c795a6aef3f7c67~tplv-obj.webp",
  },
  {
    id: "5269",
    name: "TikTok",
    diamondCount: 1,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/802a21ae29f9fae5abe3693de9f874bd~tplv-obj.webp",
  },
  {
    id: "5658",
    name: "Perfume",
    diamondCount: 20,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/20b8f61246c7b6032777bb81bf4ee055~tplv-obj.webp",
  },
  {
    id: "5879",
    name: "Doughnut",
    diamondCount: 30,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/4e7ad6bdf0a1d860c538f38026d4e812~tplv-obj.webp",
  },
  {
    id: "5660",
    name: "Hand Heart",
    diamondCount: 100,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/alisg/webcast-sg/resource/374dfe46d5b09ce1db19be06202d34f5.png~tplv-obj.webp",
  },
  {
    id: "5509",
    name: "Sunglasses",
    diamondCount: 199,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/alisg/webcast-sg/08af67ab13a8053269bf539fd27f3873.png~tplv-obj.webp",
  },
  {
    id: "6671",
    name: "Love You",
    diamondCount: 199,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/134e51c00f46e01976399883ca4e4798~tplv-obj.webp",
  },
  {
    id: "6267",
    name: "Corgi",
    diamondCount: 299,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/148eef0884fdb12058d1c6897d1e02b9~tplv-obj.webp",
  },
  {
    id: "11046",
    name: "Galaxy",
    diamondCount: 1000,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/resource/79a02148079526539f7599150da9fd28.png~tplv-obj.webp",
  },
  {
    id: "13061",
    name: "Sports Car",
    diamondCount: 4999,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/resource/201304005bf8f86b533b97ffa88f1abe.png~tplv-obj.webp",
  },
  {
    id: "6369",
    name: "Lion",
    diamondCount: 29999,
    iconUrl: "https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/4fb89af2082a290b37d704e20f4fe729~tplv-obj.webp",
  },
];

export const douyinGiftStore = reactive<{
  items: DouyinGiftCatalogItem[];
  loading: boolean;
  loaded: boolean;
  error: string;
}>({
  items: [],
  loading: false,
  loaded: false,
  error: "",
});

export const tiktokGiftStore = reactive<{
  items: DouyinGiftCatalogItem[];
  loading: boolean;
  loaded: boolean;
  error: string;
}>({
  items: [...BUILTIN_TIKTOK_GIFTS],
  loading: false,
  loaded: false,
  error: "",
});

let inflightDouyin: Promise<DouyinGiftCatalogItem[]> | null = null;
let inflightTiktok: Promise<DouyinGiftCatalogItem[]> | null = null;

/** 拉取并缓存抖音官方礼物列表（自带单飞去重；无 Tauri 宿主时直接返回空） */
export async function ensureDouyinGiftCatalog(forceRefresh = false): Promise<DouyinGiftCatalogItem[]> {
  if (!hasTauriIpc) return douyinGiftStore.items;
  if (!forceRefresh && douyinGiftStore.loaded && douyinGiftStore.items.length > 0) {
    return douyinGiftStore.items;
  }
  if (inflightDouyin && !forceRefresh) return inflightDouyin;

  douyinGiftStore.loading = true;
  douyinGiftStore.error = "";
  inflightDouyin = api
    .fetchDouyinGiftCatalog(forceRefresh)
    .then((list) => {
      douyinGiftStore.items = list;
      douyinGiftStore.loaded = true;
      return list;
    })
    .catch((err) => {
      douyinGiftStore.error = String(err);
      return douyinGiftStore.items;
    })
    .finally(() => {
      douyinGiftStore.loading = false;
      inflightDouyin = null;
    });
  return inflightDouyin;
}

/** 按平台拉取并缓存官方礼物清单（TikTok 失败或未重编译后端时保留内置官方 CDN 图标库） */
export async function ensureGiftCatalog(
  platform: LivePlatform,
  forceRefresh = false,
): Promise<DouyinGiftCatalogItem[]> {
  if (platform !== "tiktok") {
    return ensureDouyinGiftCatalog(forceRefresh);
  }
  if (!hasTauriIpc) return tiktokGiftStore.items;
  if (!forceRefresh && tiktokGiftStore.loaded && tiktokGiftStore.items.length > BUILTIN_TIKTOK_GIFTS.length) {
    return tiktokGiftStore.items;
  }
  if (inflightTiktok && !forceRefresh) return inflightTiktok;

  tiktokGiftStore.loading = true;
  tiktokGiftStore.error = "";
  inflightTiktok = api
    .fetchPlatformGiftCatalog("tiktok", forceRefresh)
    .then((list) => {
      if (Array.isArray(list) && list.length > 0) {
        tiktokGiftStore.items = list;
      }
      tiktokGiftStore.loaded = true;
      return tiktokGiftStore.items;
    })
    .catch(() => {
      // 保留内置官方 TikTok 常用礼物 CDN 列表，确保前端热更新即时可用
      return tiktokGiftStore.items;
    })
    .finally(() => {
      tiktokGiftStore.loading = false;
      inflightTiktok = null;
    });
  return inflightTiktok;
}

export function getGiftCatalogItems(platform: LivePlatform = "douyin"): DouyinGiftCatalogItem[] {
  return platform === "tiktok" ? tiktokGiftStore.items : douyinGiftStore.items;
}

export function getGiftCatalogNameSet(platform: LivePlatform = "douyin"): Set<string> {
  return new Set(getGiftCatalogItems(platform).map((g) => g.name.toLowerCase()));
}

const DOUYIN_GIFT_ALIASES: Record<string, string[]> = {
  啤酒: ["大啤酒", "啤酒"],
  鲜花: ["鲜花", "玫瑰", "花束"],
  rose: ["玫瑰", "鲜花"],
  heart: ["小心心", "比心"],
  rocket: ["火箭", "超级火箭"],
  cake: ["蛋糕", "生日蛋糕"],
  carnival: ["嘉年华"],
  sunglasses: ["墨镜"],
  lollipop: ["棒棒糖"],
  "sports car": ["跑车"],
  galaxy: ["嘉年华"],
};

const TIKTOK_GIFT_ALIASES: Record<string, string[]> = {
  小心心: ["Heart", "Heart Me"],
  比心: ["Finger Heart", "Hand Heart"],
  玫瑰: ["Rose"],
  鲜花: ["Rose"],
  墨镜: ["Sunglasses"],
  跑车: ["Sports Car"],
  火箭: ["Galaxy"],
  嘉年华: ["Galaxy"],
  rocket: ["Galaxy"],
  蛋糕: ["Doughnut"],
};

function tokenizeGiftNames(rawNameOrMatch: string): string[] {
  return rawNameOrMatch
    .split(/[,，、/]+/)
    .map((s) => s.replace(/[×xX]\d+.*$/u, "").trim())
    .filter((s) => s && s !== "*");
}

/** 根据礼物名称或触发器匹配词查找对应直播平台的官方礼物图标 URL */
export function resolveGiftIconUrl(
  rawNameOrMatch: string,
  platform: LivePlatform = "douyin",
): string {
  const items = getGiftCatalogItems(platform);
  if (!items.length || !rawNameOrMatch) return "";
  const tokens = tokenizeGiftNames(rawNameOrMatch);
  if (!tokens.length) return "";

  if (platform === "tiktok") {
    // 1. 精确匹配（忽略大小写）
    for (const token of tokens) {
      const lower = token.toLowerCase();
      const exact = items.find((g) => g.name.toLowerCase() === lower);
      if (exact?.iconUrl) return exact.iconUrl;
    }
    // 2. 别名映射
    for (const token of tokens) {
      const aliases = TIKTOK_GIFT_ALIASES[token] ?? TIKTOK_GIFT_ALIASES[token.toLowerCase()] ?? [];
      for (const alias of aliases) {
        const aliasLower = alias.toLowerCase();
        const hit = items.find((g) => g.name.toLowerCase() === aliasLower);
        if (hit?.iconUrl) return hit.iconUrl;
      }
    }
    // 3. 长度 >= 3 的子串兜底匹配（绝不回落到抖音图标）
    for (const token of tokens) {
      const lower = token.toLowerCase();
      if (lower.length < 3) continue;
      const fuzzy = items.find((g) => {
        const gLower = g.name.toLowerCase();
        return gLower.includes(lower) || (gLower.length >= 3 && lower.includes(gLower));
      });
      if (fuzzy?.iconUrl) return fuzzy.iconUrl;
    }
    return "";
  }

  // 抖音及国内平台：先跨所有候选词做精确匹配，避免如 "火箭,嘉年华" 在存在精确 "嘉年华" 时被模糊命中
  for (const token of tokens) {
    const exact = items.find((g) => g.name === token);
    if (exact?.iconUrl) return exact.iconUrl;
  }
  for (const token of tokens) {
    const aliasCandidates = DOUYIN_GIFT_ALIASES[token.toLowerCase()] ?? [];
    for (const alias of aliasCandidates) {
      const hit = items.find((g) => g.name === alias);
      if (hit?.iconUrl) return hit.iconUrl;
    }
  }
  for (const token of tokens) {
    const fuzzy = items.find(
      (g) => g.name.includes(token) || (g.name.length >= 2 && token.includes(g.name)),
    );
    if (fuzzy?.iconUrl) return fuzzy.iconUrl;
  }
  return "";
}

/** 向后兼容别名：默认按抖音平台解析图标 URL */
export function resolveDouyinGiftIconUrl(rawNameOrMatch: string): string {
  return resolveGiftIconUrl(rawNameOrMatch, "douyin");
}
