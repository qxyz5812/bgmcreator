# Okameinko

[English](../README.md) | [简体中文](README.zh-CN.md) | 繁體中文 | [日本語](README.ja.md)

Okameinko 是為獨立遊戲開發者打造的桌面工作台：用提示詞製作音樂與音效。用自然語言描述一個場景或一段聲音，讓 AI 把它變成可編輯的專案，再驗證、試聽、調整並匯出——WAV、附自適應清單的分軌（可直接給 Godot 4.3+ 使用）、MIDI，或 FMOD-ready 素材包。

專案資料是唯一可信來源：播放與所有匯出都來自同一份 Music Project。音效使用獨立的精簡配方格式，在本機驗證並合成。

## 專案特色

- **提示詞生成音樂**：填寫場景、風格等需求後，把產生的提示詞複製給任意 LLM，或直接連接 AI 供應商（OpenAI 相容、Anthropic、Gemini）以串流取得結果。回傳的 JSON 會經過驗證並載入為可編輯的 Music Project。
- **AI 輔助修改**：依軌道與小節範圍（或目前選取的音符）描述修改，應用程式套用產生的修補，並可復原。
- **音樂編輯**：鋼琴捲簾（繪製、移動、縮放、力度、多選、框選）、軌道音量/靜音/獨奏、樂器與音源選擇、主音移調、循環播放、增刪小節，以及本機版本歷史。
- **提示詞生成音效**：描述一個短促的遊戲內 UI 音效，或選擇快捷偏好；文字模型回傳受限的合成配方，應用程式在本機驗證、合成，支援唯讀波形、參數編輯、試聽與 WAV 匯出。
- **音源**：內建 8-bit 合成器預設；桌面端還可匯入自己的 SF2/SF3/SFZ/WAV 資料夾音源庫，支援預設選擇、試聽、標籤與授權中繼資料。
- **匯出**：全曲 WAV + 清單、分軌 + 自適應清單（stems、layers、segments、parameters、transitions 中繼資料）、MIDI，以及 FMOD-ready 素材包（自適應清單、分軌、MIDI、署名與授權清單、README，不產生 `.fspro`）。
- **Godot 4.3+ 整合**：隨附的輕量 GDScript 外掛可播放匯出的自適應包，支援分軌同步與逐軌音量；見 [`godot/README.md`](../godot/README.md)。
- **介面**：English、简体中文、繁體中文、日本語四種介面語言，深色/淺色主題；桌面應用程式提供原生對話框，也支援瀏覽器預覽模式。

## 定位

Okameinko 專注於第一步——把想法變成可編輯的音樂與音效。當作品需要更細緻的音色設計、混音或母帶處理時，可以匯出 MIDI 或分軌，在你慣用的 DAW 裡繼續打磨。音效生成只面向短促、風格化的遊戲內 UI one-shot。

## 技術堆疊

- **桌面殼層**：Tauri 2，Rust stable（edition 2021）
- **前端**：React 19、TypeScript 5、Vite 8；Web Audio API 負責試聽與算繪；Vitest 測試
- **領域層**：`crates/music-core`，純 Rust——Music Project 型別與驗證、編輯修補、音源清單與匯入、外部音源離線算繪（SF2/SF3 SoundFont、SFZ、WAV 資料夾）、內建合成器預覽、儲存/載入
- **Schema**：`schemas/` 下的 Music Project 與音源 JSON Schema
- **Godot 外掛**：GDScript，Godot 4.3+
- **建置**：npm + Cargo；GitHub Actions 提供 Windows、macOS、Linux 工作流程

## 專案結構

```text
src/                  React + TypeScript 前端
  ai/                 AI provider、提示詞、解析與流程輔助
  audio/              播放、排程、WAV / MIDI / 自適應包 / FMOD 匯出
  editor/             鋼琴捲簾、軌道、Inspector、編輯操作
src-tauri/            Tauri 2 殼層：IPC 命令、原生對話框、檔案系統與憑證存取
crates/music-core/    Rust 領域層：驗證、算繪、音源、儲存/載入
schemas/              Music Project 與音源 JSON Schema
godot/                Godot 4.3+ 外掛、示範場景與 headless 測試
readme/               README 多語言版本
.github/workflows/    CI 建置工作流程
```

## 建置與執行

### 開發環境

- Node.js 22.12+（使用 npm）
- Rust stable（edition 2021）
- Tauri 2 系統相依套件：
  - **Windows**：WebView2 Runtime、Visual Studio Build Tools（C++ 桌面開發）、Rust
  - **macOS**：Xcode Command Line Tools、Rust
  - **Linux（Debian/Ubuntu 系）**：`libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`libdbus-1-dev`、`build-essential`；詳見 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
npm install
```

### 執行

```sh
npm run dev        # 瀏覽器預覽：透過檔案選擇開啟、下載儲存/匯出，無法使用驗證
npm run tauri dev  # 桌面應用程式：原生開啟/儲存/匯出對話框 + Rust 驗證
```

### 建置

```sh
npm ci
npm run tauri build   # 會先執行 npm run build（TypeScript 檢查 + Vite 打包）
```

產物位於 `target/release/bundle/`（依平台分目錄），以及獨立執行檔 `target/release/Okameinko`（Windows 為 `Okameinko.exe`）。

#### CI 建置

`.github/workflows/desktop-build.yml` 在 GitHub Actions 上為三個平台建置安裝檔：

1. 把儲存庫推到 GitHub。
2. 開啟 **Actions** → **Desktop Build** → **Run workflow**；推送 `v*` 標籤也會自動觸發同一建置。
3. 在該次執行頁面底部下載產物：`okameinko-windows-latest`、`okameinko-macos-latest`、`okameinko-ubuntu-22.04`。

完整建置在打包前會執行 `cargo fmt --check`、`cargo test -p music-core` 與 `npm run test:web`。另有 **Desktop Portable (Windows)** 與 **Desktop Portable (macOS)** 兩個手動觸發的輕量工作流程，只產出免安裝的 `.exe` 或 `.app`，用於快速驗證。

#### 平台建置

- **Windows**：安裝 Node.js 22.12+、Rust stable、Visual Studio Build Tools（含「使用 C++ 的桌面開發」）與 WebView2 Runtime；執行 `npm ci`、`npm run tauri build`。產物：`target/release/bundle/msi/*.msi`、`target/release/bundle/nsis/*.exe`。
- **macOS**：安裝 Xcode Command Line Tools 與 Rust stable；執行 `npm ci`、`npm run tauri build`。產物：`target/release/bundle/dmg/*.dmg`、`target/release/bundle/macos/*.app`。建置目標為建置機自身架構。
- **Linux**：安裝上面列出的系統套件；執行 `npm ci`、`npm run tauri build`。產物：`target/release/bundle/appimage/*.AppImage`、`target/release/bundle/deb/*.deb`、`target/release/bundle/rpm/*.rpm`。

請在各平台本機建置對應安裝檔；WSL 內只能建置 Linux 套件。

## 測試

```sh
npm run test:web                  # Vitest 前端測試
npm run test:core                 # cargo test -p music-core
npm run build                     # tsc --noEmit + vite build
cargo check -p okameinko          # 需要 Tauri 系統相依套件
# 已安裝 Godot 4.3+ 時：
godot --headless --path godot --script res://tests/run_tests.gd
```

`cargo test -p music-core` 不依賴 webkit/gtk；`cargo check -p okameinko` 需要桌面系統開發套件。
