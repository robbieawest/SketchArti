import { createApp } from "vue";
import App from "./ui/App.vue";
import "./style.css";

// Safari ignores user-scalable=no; cancelling its gesture events is what
// stops two-finger page zoom (the 3D views handle pinch themselves)
for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
  document.addEventListener(type, (event) => event.preventDefault(), { passive: false });
}

createApp(App).mount("#app");
