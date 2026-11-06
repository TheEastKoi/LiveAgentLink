import { createApp } from "vue";
import ElementPlus from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import "element-plus/dist/index.css";
import App from "./App.vue";
import AvatarWindow from "./avatar/AvatarWindow.vue";
import BoardWindow from "./board/BoardWindow.vue";
import "./style.css";
import "./board/board.css";
import "./avatar/avatar.css";
import "./live-assistant/live-assistant.css";

const view = new URLSearchParams(window.location.search).get("view");
const rootComponent = view === "avatar" ? AvatarWindow : view === "board" ? BoardWindow : App;
if (view === "avatar") {
  document.documentElement.classList.add("avatar-mode");
  document.body.classList.add("avatar-mode");
} else if (view === "board") {
  document.documentElement.classList.add("board-mode");
  document.body.classList.add("board-mode");
}

createApp(rootComponent)
  .use(ElementPlus, { locale: zhCn })
  .mount("#app");
