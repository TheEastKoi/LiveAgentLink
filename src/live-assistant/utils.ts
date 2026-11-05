import type { AssistantRule } from "./types";

export function fmtClock(ts: number): string {
  return new Date(ts || Date.now()).toLocaleTimeString("zh-CN", { hour12: false });
}

export function fmtNumber(value: number): string {
  const n = Number(value) || 0;
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)}亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
}

export function splitLines(text: string): string[] {
  return String(text || "").split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
}

export function downloadText(filename: string, text: string, mime = "text/plain;charset=utf-8"): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function escapeCsv(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv<T>(rows: T[], columns: { label: string; get: (row: T) => unknown }[]): string {
  return [
    columns.map((column) => escapeCsv(column.label)).join(","),
    ...rows.map((row) => columns.map((column) => escapeCsv(column.get(row))).join(",")),
  ].join("\r\n");
}

export function uid(prefix = "id"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeRoomUrl(raw: string): string {
  const text = String(raw || "").trim();
  if (/^\d{5,}$/.test(text)) return `https://live.douyin.com/${text}`;
  const match = text.match(/^https:\/\/live\.douyin\.com\/(\d{5,})(?:[/?#]|$)/);
  return match ? `https://live.douyin.com/${match[1]}` : "";
}

export function defaultRule(): AssistantRule {
  return {
    id: uid("rule"),
    name: "新规则",
    enabled: true,
    scope: "chat",
    matchMode: "contains",
    ignoreCase: true,
    patterns: [],
    replies: [],
    replyMode: "random",
    cooldownSec: 8,
    perUserOnce: false,
    maxPerMin: 6,
    giftNames: [],
    minGiftCount: 0,
    minLikeCount: 1,
    note: "",
  };
}
