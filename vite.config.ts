import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

// fileURLToPath 需要 @types/node；这里用 URL.pathname 等价实现，
// 并把 Windows 盘符前的斜杠去掉（/D:/... → D:/...）
const shimPath = decodeURIComponent(
  new URL("./src/avatar/path-shim.ts", import.meta.url).pathname,
).replace(/^\/([A-Za-z]:)/, "$1");

export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  resolve: {
    alias: {
      // live2d-renderer 内部 require("path") 拼相对路径，浏览器端用极简垫片替代
      // 注意：必须用绝对文件路径，rolldown 依赖预打包无法加载以 / 开头的 URL 形式别名
      path: shimPath,
    },
  },
  server: {
    host: "0.0.0.0",
    port: 1420,
    strictPort: true,
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "chrome105",
    sourcemap: false,
  },
});
