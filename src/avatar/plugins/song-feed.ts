import { reactive } from "vue";

import { api } from "../../api";

/**
 * 点歌台数据源：定时向 Rust 的 SongManager 拉一次性快照（song_snapshot），
 * 主窗口预览与皮套窗口各自轮询同一命令，保证两边看到同一份队列。
 * 两次轮询之间用本地时钟把「已播放时长」平滑推进，进度条不会一跳一跳。
 */

export interface SongBrief {
  id: string;
  songmid: string;
  title: string;
  artist: string;
  requester: string;
  durationMs: number;
  /** QQ 音乐封面地址（可能为空） */
  cover: string;
}

export interface SongFeedState {
  current: SongBrief | null;
  queue: SongBrief[];
  /** 最近一次快照里后端上报的已播毫秒数 */
  elapsedMs: number;
  /** 收到该快照的本地时间戳，用于两次轮询之间的平滑插值 */
  syncedAt: number;
  /** 本地 1s 心跳，驱动进度文案与进度条重算 */
  now: number;
  /** 至少成功拉取过一次快照（用来区分「加载中」和「真的没歌」） */
  ready: boolean;
}

export const songFeed = reactive<SongFeedState>({
  current: null,
  queue: [],
  elapsedMs: 0,
  syncedAt: 0,
  now: Date.now(),
  ready: false,
});

export interface LyricLine {
  timeMs: number;
  text: string;
}

/** 当前曲目的歌词状态（一次只跟一首歌，切歌就重置） */
export const lyricState = reactive<{
  songmid: string;
  lines: LyricLine[];
  status: "idle" | "loading" | "ready" | "none";
}>({ songmid: "", lines: [], status: "idle" });

/** 封面主色调（hue，0..360）；取不到时回落到青绿色 */
export const coverTone = reactive({ hue: 168, ready: false });

export interface SongPalette {
  accent: string;
  bgA: string;
  bgB: string;
  ink: string;
  soft: string;
}

function hsl(hue: number, saturation: number, lightness: number): string {
  const safe = ((Math.round(hue) % 360) + 360) % 360;
  return `hsl(${safe} ${Math.round(saturation)}% ${Math.round(lightness)}%)`;
}

/** 由主色调生成一套配色：浅色模式是柔和粉彩卡，深色模式是低亮度同色系 */
export function buildPalette(hue: number, light: boolean): SongPalette {
  if (light) {
    return {
      accent: hsl(hue, 58, 42),
      bgA: hsl(hue, 70, 96),
      bgB: hsl(hue + 16, 58, 91),
      ink: hsl(hue, 24, 20),
      soft: hsl(hue, 16, 38),
    };
  }
  return {
    accent: hsl(hue, 62, 68),
    bgA: hsl(hue, 30, 13),
    bgB: hsl(hue + 14, 34, 19),
    ink: hsl(hue, 18, 95),
    soft: hsl(hue, 12, 72),
  };
}

const CACHE_CAP = 64;
const toneCache = new Map<string, number>();
let coverLoading = "";

function setCapped<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > CACHE_CAP) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

/** 从图片里挑一个「有彩色感」的主色相：按饱和度×中间明度加权做色相直方图 */
export async function hueFromImage(dataUrl: string): Promise<number | null> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const size = 24;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, size, size);
  const { data } = context.getImageData(0, 0, size, size);
  const buckets = new Array<number>(36).fill(0);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const lightness = (max + min) / 2;
    if (delta < 0.04 || lightness < 0.1 || lightness > 0.92) continue;
    const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    if (saturation < 0.12) continue;
    let hue: number;
    if (max === r) hue = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
    else if (max === g) hue = ((b - r) / delta + 2) / 6;
    else hue = ((r - g) / delta + 4) / 6;
    const weight = saturation * (1 - Math.abs(lightness - 0.55)) * (0.4 + saturation);
    buckets[Math.floor(hue * 36) % 36] += weight;
  }
  let best = -1;
  let bestWeight = 0;
  for (let i = 0; i < buckets.length; i += 1) {
    if (buckets[i] > bestWeight) {
      bestWeight = buckets[i];
      best = i;
    }
  }
  if (best < 0) return null;
  // 相邻分桶按「相对偏移」加权，红色这种跨 0 度的色相才不会被平均成青绿
  let sum = 0;
  let weight = 0;
  for (let offset = -2; offset <= 2; offset += 1) {
    const index = (best + offset + buckets.length) % buckets.length;
    sum += offset * buckets[index];
    weight += buckets[index];
  }
  const hue = best * 10 + 5 + (sum / weight) * 10;
  return ((hue % 360) + 360) % 360;
}

async function applyCover(url: string): Promise<void> {
  coverLoading = url;
  if (!url) {
    coverTone.hue = 168;
    coverTone.ready = false;
    return;
  }
  const cached = toneCache.get(url);
  if (cached !== undefined) {
    coverTone.hue = cached;
    coverTone.ready = true;
    return;
  }
  try {
    const dataUrl = await api.songCover(url);
    const hue = await hueFromImage(dataUrl);
    if (coverLoading !== url) return;
    if (hue === null) throw new Error("no tone");
    setCapped(toneCache, url, hue);
    coverTone.hue = hue;
    coverTone.ready = true;
  } catch {
    if (coverLoading !== url) return;
    coverTone.hue = 168;
    coverTone.ready = false;
  }
}

const lyricCache = new Map<string, LyricLine[]>();

async function loadLyrics(songmid: string): Promise<void> {
  const cached = lyricCache.get(songmid);
  if (cached) {
    if (lyricState.songmid !== songmid) return;
    lyricState.lines = cached;
    lyricState.status = "ready";
    return;
  }
  try {
    const lines = (await api.songLyrics(songmid)) as LyricLine[];
    if (!Array.isArray(lines) || !lines.length) throw new Error("empty");
    setCapped(lyricCache, songmid, lines);
    if (lyricState.songmid !== songmid) return;
    lyricState.lines = lines;
    lyricState.status = "ready";
  } catch {
    if (lyricState.songmid !== songmid) return;
    lyricState.lines = [];
    lyricState.status = "none";
  }
}

const POLL_MS = 3000;
let users = 0;
let pollTimer = 0;
let tickTimer = 0;

function toBrief(raw: unknown): SongBrief | null {
  if (!raw || typeof raw !== "object") return null;
  const song = raw as Record<string, unknown>;
  const title = String(song.title ?? "").trim();
  if (!title) return null;
  const duration = Number(song.durationMs ?? song.duration_ms ?? 0);
  return {
    id: String(song.id ?? title),
    songmid: String(song.songmid ?? "").trim(),
    title,
    artist: String(song.artist ?? "").trim(),
    requester: String(song.requestedBy ?? song.requested_by ?? "").trim(),
    durationMs: Number.isFinite(duration) && duration > 0 ? duration : 0,
    cover: String(song.cover ?? "").trim(),
  };
}

async function refresh(): Promise<void> {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  try {
    const snapshot = (await api.songSnapshot()) as unknown as {
      current?: unknown;
      queue?: unknown[];
      elapsedMs?: number;
    };
    songFeed.current = toBrief(snapshot?.current);
    songFeed.queue = Array.isArray(snapshot?.queue)
      ? snapshot.queue.map(toBrief).filter((item): item is SongBrief => item !== null)
      : [];
    const elapsed = Number(snapshot?.elapsedMs ?? 0);
    songFeed.elapsedMs = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
    songFeed.syncedAt = Date.now();
    songFeed.ready = true;
    const cover = songFeed.current?.cover ?? "";
    if (cover !== coverLoading) void applyCover(cover);
    const songmid = songFeed.current?.songmid ?? "";
    if (songmid !== lyricState.songmid) {
      lyricState.songmid = songmid;
      lyricState.lines = [];
      lyricState.status = songmid ? "loading" : "idle";
      if (songmid) void loadLyrics(songmid);
    }
  } catch {
    /* 窗口销毁 / 命令暂不可用时保持上一帧，不打断画面 */
  }
}

/** 组件挂载时订阅，返回取消函数；同一窗口内多个点歌台共用一个轮询 */
export function acquireSongFeed(): () => void {
  users += 1;
  if (users === 1) {
    void refresh();
    pollTimer = window.setInterval(() => void refresh(), POLL_MS);
    tickTimer = window.setInterval(() => {
      songFeed.now = Date.now();
    }, 1000);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    users -= 1;
    if (users <= 0) {
      users = 0;
      window.clearInterval(pollTimer);
      window.clearInterval(tickTimer);
      pollTimer = 0;
      tickTimer = 0;
    }
  };
}

/** 当前曲目已播放毫秒（按本地时钟插值，最多到曲目时长） */
export function playedMs(): number {
  if (!songFeed.current) return 0;
  const drift = Math.max(0, songFeed.now - songFeed.syncedAt);
  const value = songFeed.elapsedMs + (songFeed.ready ? drift : 0);
  const duration = songFeed.current.durationMs;
  if (duration > 0) return Math.min(value, duration);
  return value;
}

/** 毫秒 → m:ss */
export function formatMs(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minute = Math.floor(total / 60);
  const second = total % 60;
  return `${minute}:${second.toString().padStart(2, "0")}`;
}
