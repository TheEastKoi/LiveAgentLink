// 绕过 Kimi 内置 node 运行时导致的 argv[0] 识别问题，直接调用 tauri CLI
const path = require("path");
const args = process.argv.slice(2);
process.argv = ["node", path.join(__dirname, "node_modules/@tauri-apps/cli/tauri.js"), ...args];
require("./node_modules/@tauri-apps/cli/tauri.js");
