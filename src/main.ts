import { createApp } from "vue";
import ElementPlus from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import "element-plus/dist/index.css";
import App from "./App.vue";
import AvatarWindow from "./avatar/AvatarWindow.vue";
import "./style.css";
import "./avatar/avatar.css";
import "./live-assistant/live-assistant.css";

const isAvatarWindow =
  new URLSearchParams(window.location.search).get("view") === "avatar";
if (isAvatarWindow) {
  document.documentElement.classList.add("avatar-mode");
  document.body.classList.add("avatar-mode");
}

createApp(isAvatarWindow ? AvatarWindow : App)
  .use(ElementPlus, { locale: zhCn })
  .mount("#app");
