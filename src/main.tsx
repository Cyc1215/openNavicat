import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { applySettings, loadSettings } from "./settings";

applySettings(loadSettings());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

let windowShown = false;
const startedAt = performance.now();
const MIN_SPLASH_MS = 600;
const runAfterMinSplash = () =>
  setTimeout(showWindow, Math.max(0, MIN_SPLASH_MS - (performance.now() - startedAt)));
const showWindow = () => {
  if (windowShown) return;
  windowShown = true;
  void invoke("show_main_window").catch(() => {});
};
requestAnimationFrame(() => requestAnimationFrame(runAfterMinSplash));
setTimeout(runAfterMinSplash, 1500);
