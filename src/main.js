import { createApp } from "vue";
import { getCurrentWindow } from '@tauri-apps/api/window';
import App from "./App.vue";
import router from "./router";
import { NATIVE_WINDOW_TITLE } from './config/deployTarget';

document.title = NATIVE_WINDOW_TITLE;
if (window.__TAURI_INTERNALS__) {
  void getCurrentWindow().setTitle(NATIVE_WINDOW_TITLE).catch((error) => {
    console.warn('[window] failed to apply deployment title:', error);
  });
}

createApp(App).use(router).mount("#app");
