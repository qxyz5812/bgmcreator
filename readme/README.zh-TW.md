# Okameinko

[English](../README.md) | [简体中文](README.zh-CN.md) | 繁體中文 | [日本語](README.ja.md)

專為獨立遊戲開發者打造的 AI 輔助 BGM 製作桌面應用程式：用自然語言描述場景，讓 AI 產出可編輯的 **Music Project**，再由應用程式驗證、試聽與編輯，並匯出可直接給 Godot 4.3+ 使用的自適應音訊包（每軌一個 stem 分軌 + manifest）。

專案資料是唯一可信來源；音訊匯出皆由同一份專案產生。目前的音源是內建原型合成器，並非取樣級的真實樂器。

## 開發環境

- Node.js 22.12+（本儲存庫使用 npm）
- Rust stable（edition 2021）
- Tauri 2 的系統相依套件：
  - **Windows**：WebView2 Runtime、Visual Studio Build Tools（C++ 桌面開發）、Rust
  - **macOS**：Xcode Command Line Tools、Rust
  - **Linux（Debian/Ubuntu 系）**：`libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`build-essential`；以 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) 為準

```sh
npm install
```

## 執行

```sh
npm run dev        # 瀏覽器預覽：透過 file input 開啟、下載方式儲存/匯出，無法使用驗證
npm run tauri dev  # 桌面應用程式：原生開啟/儲存/選擇匯出資料夾 + Rust 驗證
```

## 建置與發佈

**最終使用者不需要 Node/npm/Rust**：只需要對應平台的安裝程式（Windows 可能還需要 WebView2 Runtime，Windows 10/11 通常已內建）。Node、Rust 與系統開發套件只需要在**建置機器**上安裝。

各平台建置指令相同：

```sh
npm ci
npm run tauri build   # 會先執行 npm run build（TypeScript 檢查 + Vite 打包）
```

產物位於儲存庫根目錄 `target/release/bundle/`（依平台分目錄），另有 `target/release/Okameinko`（Windows 為 `Okameinko.exe`）執行檔。

### CI 建置（推薦）

儲存庫內建 `.github/workflows/desktop-build.yml`，可在 GitHub Actions 上建置三個平台的安裝程式，不需要本機工具鏈：

1. 將儲存庫推上 GitHub。
2. 開啟儲存庫的 **Actions** → **Desktop Build** → **Run workflow**。
3. 建置完成後，在該次執行頁面底部下載 artifact：`okameinko-windows-latest`、`okameinko-macos-latest`、`okameinko-ubuntu-22.04`。Windows artifact 內也包含 `Okameinko.exe`，可直接執行，不需安裝。
4. 推送 `v*` 標籤（例如 `v0.1.0`）也會自動觸發同一建置。

artifact 預設保留 **3 天**（完整安裝程式）/ **1 天**（portable 快速建置），過期自動刪除；最終版本再延長。想提前清理可在 Actions 頁面手動刪除舊 artifact。

完整建置（Desktop Build）在打包前會先執行 `cargo fmt --check`、`cargo test -p music-core`、`npm run test:web`；測試失敗不會產出 artifact。

### 快速測試（Windows portable）

小改動不想每次都安裝 MSI 時，可使用輕量 workflow：

1. **Actions** → **Desktop Portable (Windows)** → **Run workflow**（僅支援手動觸發，push 不會自動執行）。
2. 下載 `okameinko-windows-portable` artifact，解壓縮得到 `Okameinko.exe`。
3. 直接雙擊執行；**不需要安裝**，但仍需要系統 WebView2（Win10/11 通常已內建）。

它只執行 `tauri build --no-bundle`，不產生 MSI/NSIS，比完整建置快很多；不做測試門檻，適合快速驗證 UI/功能。

### 快速測試（macOS app）

只產出 `.app`、不產生 DMG 的輕量 workflow，手動觸發：

1. **Actions** → **Desktop Portable (macOS)** → **Run workflow**（僅支援手動觸發）。
2. 下載 `okameinko-macos-app` artifact，解壓縮得到 `okameinko-macos-app.zip`，再解壓縮得到 `Okameinko.app`，拖進「應用程式」。
3. 通用包（arm64 + Intel）；未正式簽署/未公證（僅 ad-hoc），首次開啟請依下方分發限制處理。

它只執行 `tauri build --target universal-apple-darwin --bundles app`；不做測試門檻。

分發限制（如實說明）：

- **完整建置（Desktop Build）的 macOS artifact 僅 arm64**：`macos-latest` 是 Apple Silicon 機器，Intel Mac 無法執行該包；需要 Intel 請用上述 macOS portable workflow（universal 通用包，arm64 + Intel）。
- **macOS 未簽署、未公證**：設定使用 ad-hoc 簽署（`signingIdentity: "-"`），**仍可能被 Gatekeeper 阻擋**，無法保證雙擊直接執行。首次開啟需按右鍵 → 開啟，或到「系統設定 → 隱私權與安全性」允許；若提示應用程式「已損毀」，請執行 `xattr -cr "/Applications/Okameinko.app"`。要完全無提示需要 Apple Developer ID 簽署 + 公證，目前不做。
- **Windows 未簽署**：可能觸發 SmartScreen 提示，需選擇「更多資訊 → 仍要執行」。
- **AppImage 可能需要 `chmod +x`**：artifact 下載後可能遺失可執行權限，先 `chmod +x Okameinko*.AppImage` 再執行。

### Windows 本機建置

- 安裝 Node.js 22.12+、Rust stable、Visual Studio Build Tools（含「使用 C++ 的桌面開發」）、WebView2 Runtime。
- 在儲存庫根目錄執行 `npm ci`、`npm run tauri build`。
- 產物：`target/release/bundle/msi/*.msi`、`target/release/bundle/nsis/*.exe`（以實際輸出為準）；`target/release/Okameinko.exe` 是 portable 執行檔，但執行仍依賴系統 WebView2。

### macOS 本機建置

- 安裝 Xcode Command Line Tools、Rust stable。
- `npm ci`、`npm run tauri build`。
- 產物：`target/release/bundle/dmg/*.dmg`、`target/release/bundle/macos/*.app`。
- 建置機器是哪種架構（Apple Silicon / Intel）就產出哪種架構的包；cross-build 另一架構不在目前範圍。
- 未簽署/僅 ad-hoc 簽署時 Gatekeeper 會阻擋首次執行：按右鍵 → 開啟，或「系統設定 → 隱私權與安全性」允許；提示「已損毀」時執行 `xattr -cr "/Applications/Okameinko.app"`。無提示分發需要 Developer ID + 公證。

### Linux 本機建置

- 安裝 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`build-essential`（以 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) 為準）。
- `npm ci`、`npm run tauri build`。
- 產物：`target/release/bundle/appimage/*.AppImage`、`target/release/bundle/deb/*.deb`、`target/release/bundle/rpm/*.rpm`。
- AppImage 下載或複製後若遺失可執行權限，先 `chmod +x` 再執行。

### 不要在 WSL 裡建置 Windows 安裝程式

Tauri 建議在目標作業系統上建置安裝程式。在 WSL 裡只能安裝上述 Linux 開發套件後建置 Linux 套件；WSL 中產生的 `.exe` 不是可用的 Windows 安裝程式。

## 快速流程

1. **AI Create**：填寫風格/場景等 brief，複製產生的 prompt 給任意 LLM，再把回傳的 JSON 貼回來載入。
2. 在鋼琴捲簾中編輯音符與混音；`Validate` 會呼叫 Rust 驗證器檢查專案。
3. **Save JSON** 儲存專案；**Open JSON** 載入既有專案。
   - 桌面版儲存對話框若沒有輸入副檔名，會自動補上 `.json`；使用者明確輸入的其他副檔名不會被覆蓋。
4. **Export WAV** 匯出全曲 `<id>.wav` + `<id>.manifest.json`；**Export Stems** 匯出 `<id>.adaptive.json` + `<id>.stem.<track>.wav`。
   - 桌面版：先選擇匯出資料夾，檔案會直接寫入該目錄（對話框選取的目錄透過 Tauri fs runtime scope 授權，未放寬 `$HOME/**`）。**同名檔案會被直接覆蓋**，匯出到既有包目錄前請自行確認。
   - 瀏覽器版：自動下載，並為每個檔案保留手動下載按鈕。
5. Godot 4.3+：將 `godot/addons/bgm_adaptive/` 複製到專案並啟用外掛，或參考 `godot/` demo 場景，把 adaptive 包放進 `res://` 後用 `BgmAdaptive` 播放。詳見 `godot/README.md`。

匯出檔案的命名與內容由 `src/audio/export.ts` 決定，契約位於本機 `docs/contracts/`（預設不提交）。

## 測試

```sh
npm run test:web                  # Vitest 前端測試
npm run test:core                 # cargo test -p music-core
cargo check -p bgm-tools          # 需要 Tauri 系統相依套件
# 已安裝 Godot 4.3+ 時：
godot --headless --path godot --script res://tests/run_tests.gd
```

`cargo test -p music-core` 不依賴 webkit/gtk；`cargo check -p bgm-tools` 需要桌面系統開發套件。

## 已知限制

- 內建合成器是原型，音色/混音不是最終效果；`mixer.pan` 在 v1 不生效（匯出為 dual-mono）。
- 桌面執行（原生對話框、fs 寫入）尚未在真實桌面環境驗證；本儲存庫開發機器缺少 webkit2gtk/gtk 開發套件，只做了靜態檢查。
- Tauri 桌面執行環境需要使用者在自己的系統上首次驗證；建置需要的系統套件不在儲存庫內。
- Godot 端真實聽音、循環無縫性與 PCK 匯出未驗證；`godot/` 測試為 headless 斷言測試。
- WAV/stems 匯出受限於 10 分鐘單曲上限（單區塊離線渲染）。
- 一次匯出會在記憶體寫入整份 stem 副本；超大專案需先縮短長度或分塊，之後才考慮提高上限。
