// 极简 path 垫片：仅覆盖 live2d-renderer 用到的 extname/dirname/join
export function extname(p: string): string {
  const base = p.split(/[\\/]/).pop() ?? "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i) : "";
}

export function dirname(p: string): string {
  const parts = p.split(/[\\/]/).filter((s) => s.length > 0);
  parts.pop();
  return parts.length ? parts.join("/") : ".";
}

export function join(...parts: string[]): string {
  const out: string[] = [];
  for (const part of parts) {
    for (const seg of part.split(/[\\/]/)) {
      if (!seg || seg === ".") continue;
      if (seg === "..") out.pop();
      else out.push(seg);
    }
  }
  return out.join("/");
}

export function basename(p: string): string {
  return (p.split(/[\\/]/).pop() ?? "") as string;
}

export default { extname, dirname, join, basename };
