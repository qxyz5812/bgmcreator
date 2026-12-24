import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { LanguageProvider } from "./i18n";
import { applyTheme, loadTheme } from "./theme";
import "./styles.css";

// Apply the saved theme before the first render so the shell never flashes the wrong palette.
applyTheme(loadTheme());

const container = document.getElementById("root");
if (!container) {
  throw new Error("root container missing");
}

createRoot(container).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>,
);
