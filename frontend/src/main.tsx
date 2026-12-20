import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { tellServerLanguage } from "./lib/i18n";
import App from "./App.tsx";
import { startBridge } from "./lib/mcpBridge";
import { applyTheme, savedTheme } from "./lib/theme";

import { unlockAudio } from "./lib/sfx";

window.addEventListener("pointerdown", unlockAudio, { capture: true });
window.addEventListener("keydown", unlockAudio, { capture: true });
applyTheme(savedTheme());
tellServerLanguage();
startBridge();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
