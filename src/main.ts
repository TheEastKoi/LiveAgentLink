import { createApp, defineAsyncComponent } from "vue";
import ElementPlus from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import "element-plus/dist/index.css";
import App from "./App.vue";
import "./style.css";
import "./avatar/avatar.css";
import "./live-assistant/live-assistant.css";

const view = new URLSearchParams(window.location.search).get("view");
// 皮套窗口依赖 live2d-renderer/Cubism 等大库，独立成 chunk 按需加载，避免拖垮主窗口
const AvatarWindow = defineAsyncComponent(() => import("./avatar/AvatarWindow.vue"));
const rootComponent = view === "avatar" ? AvatarWindow : App;
if (view === "avatar") {
  document.documentElement.classList.add("avatar-mode");
  document.body.classList.add("avatar-mode");
}

createApp(rootComponent)
  .use(ElementPlus, { locale: zhCn })
  .mount("#app");
