# Okameinko

[English](../README.md) | 简体中文 | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md)

面向独立游戏开发者的 AI 辅助 BGM 制作桌面应用：用自然语言描述场景，AI 产出可编辑的 **Music Project**，应用负责校验、试听、编辑，并导出可直接给 Godot 4.3+ 使用的自适应音频包（每轨 stem + manifest）。

工程数据是唯一可信源；音频导出来自同一份工程。当前音源是内置原型合成器，不是采样级真实乐器。

## 开发环境

- Node.js 22.12+（本仓库使用 npm）
- Rust stable（edition 2021）
- Tauri 2 的系统依赖：
  - **Windows**：WebView2 Runtime、Visual Studio Build Tools（C++ 桌面开发）、Rust
  - **macOS**：Xcode Command Line Tools、Rust
  - **Linux（Debian/Ubuntu 系）**：`libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`build-essential`；以 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) 为准

```sh
npm install
```

## 运行

```sh
npm run dev        # 浏览器预览：file input 打开、下载保存/导出，校验不可用
npm run tauri dev  # 桌面应用：原生打开/保存/导出目录 + Rust 校验
```

## 构建与分发

**最终用户不需要 Node/npm/Rust**：他们只需要对应平台的安装包（Windows 可能还需要 WebView2 Runtime，Windows 10/11 通常已自带）。Node、Rust 和系统开发库只在**构建机**上需要。

构建命令统一为：

```sh
npm ci
npm run tauri build   # 会先执行 npm run build（TypeScript 检查 + Vite 打包）
```

产物在仓库根目录 `target/release/bundle/`（按平台分子目录），另有 `target/release/Okameinko`（Windows 为 `Okameinko.exe`）可执行文件。

### CI 构建（推荐）

仓库内置 `.github/workflows/desktop-build.yml`，在 GitHub Actions 上构建三个平台的安装包，无需本地工具链：

1. 把仓库推到 GitHub。
2. 打开仓库的 **Actions** → **Desktop Build** → **Run workflow**。
3. 构建完成后在该次运行页面底部下载 artifact：`okameinko-windows-latest`、`okameinko-macos-latest`、`okameinko-ubuntu-22.04`。Windows artifact 里也包含 `Okameinko.exe`，可直接运行，不需要安装。
4. 推送 `v*` 标签（如 `v0.1.0`）也会自动触发同一构建。

artifact 默认保留 **3 天**（完整安装包）/ **1 天**（portable 快速构建），过期自动删除；最终版本再调长。想提前清理可在 Actions 页面手动删除旧 artifact。

完整构建（Desktop Build）在打包前会先跑 `cargo fmt --check`、`cargo test -p music-core`、`npm run test:web`；测试失败不会产出 artifact。

### 快速测试（Windows portable）

小改动不想每次装 MSI 时，用轻量 workflow：

1. **Actions** → **Desktop Portable (Windows)** → **Run workflow**（只支持手动触发，push 不会自动运行）。
2. 下载 `okameinko-windows-portable` artifact，解压得到 `Okameinko.exe`。
3. 直接双击运行；**不需要安装**，但仍需要系统 WebView2（Win10/11 通常自带）。

它只跑 `tauri build --no-bundle`，不生成 MSI/NSIS，比完整构建快很多；不做测试门禁，适合快速验证 UI/功能。

### 快速测试（macOS app）

只出 `.app`、不生成 DMG 的轻量 workflow，手动触发：

1. **Actions** → **Desktop Portable (macOS)** → **Run workflow**（只支持手动触发）。
2. 下载 `okameinko-macos-app` artifact，解压得到 `okameinko-macos-app.zip`，再解压得到 `Okameinko.app`，拖进“应用程序”。
3. 通用包（arm64 + Intel）；未正式签名/未公证（仅 ad-hoc），首次打开按下方分发限制处理。

它只跑 `tauri build --target universal-apple-darwin --bundles app`；不做测试门禁。

分发限制（如实说明）：

- **完整构建（Desktop Build）的 macOS artifact 仅 arm64**：`macos-latest` 是 Apple Silicon 机器，Intel Mac 无法运行该包；要 Intel 请用上面的 macOS portable workflow（universal 通用包，arm64 + Intel）。
- **macOS 未签名、未公证**：配置里用 ad-hoc 签名（`signingIdentity: "-"`），**仍可能被 Gatekeeper 拦**，不能保证双击直接运行。首次打开需要右键 → 打开，或到“系统设置 → 隐私与安全性”里允许；如果提示应用“已损坏”，执行 `xattr -cr "/Applications/Okameinko.app"`。真正无提示需要 Apple Developer ID 签名 + 公证，当前不做。
- **Windows 未签名**：可能触发 SmartScreen 提示，需选择“更多信息 → 仍要运行”。
- **AppImage 可能需要 `chmod +x`**：artifact 下载后可能丢失可执行权限，先 `chmod +x Okameinko*.AppImage` 再运行。

### Windows 本地构建

- 安装 Node.js 22.12+、Rust stable、Visual Studio Build Tools（含“使用 C++ 的桌面开发”）、WebView2 Runtime。
- 在仓库根目录执行 `npm ci`、`npm run tauri build`。
- 产物：`target/release/bundle/msi/*.msi`、`target/release/bundle/nsis/*.exe`（以实际输出为准）；`target/release/Okameinko.exe` 是 portable 可执行文件，但运行仍依赖系统 WebView2。

### macOS 本地构建

- 安装 Xcode Command Line Tools、Rust stable。
- `npm ci`、`npm run tauri build`。
- 产物：`target/release/bundle/dmg/*.dmg`、`target/release/bundle/macos/*.app`。
- 构建机是哪种架构（Apple Silicon / Intel）就产出哪种架构的包；cross-build 另一架构不在当前范围。
- 未签名/仅 ad-hoc 签名时 Gatekeeper 会拦首次运行：右键 → 打开，或“系统设置 → 隐私与安全性”允许；提示“已损坏”时 `xattr -cr "/Applications/Okameinko.app"`。无提示分发需要 Developer ID + 公证。

### Linux 本地构建

- 安装 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`build-essential`（以 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) 为准）。
- `npm ci`、`npm run tauri build`。
- 产物：`target/release/bundle/appimage/*.AppImage`、`target/release/bundle/deb/*.deb`、`target/release/bundle/rpm/*.rpm`。
- AppImage 下载或复制后若丢失可执行权限，先 `chmod +x` 再运行。

### 不要在 WSL 里构建 Windows 安装包

Tauri 建议在目标操作系统上构建安装包。WSL 里只能在装好上述 Linux 开发库后构建 Linux 包；WSL 中打出的 `.exe` 不是可用的 Windows 安装包。

## 快速流程

1. **AI Create**：填写风格/场景等 brief，复制生成的 prompt 给任意 LLM，把返回的 JSON 粘贴回来载入。
2. 在钢琴卷帘里编辑音符、混音；`Validate` 调用 Rust 校验器检查工程。
3. **Save JSON** 保存工程；**Open JSON** 载入已有工程。
   - 桌面版保存对话框若没有输入扩展名，会自动补 `.json`；用户明确输入的其它扩展名不会被覆盖。
4. **Export WAV** 导出全曲 `<id>.wav` + `<id>.manifest.json`；**Export Stems** 导出 `<id>.adaptive.json` + `<id>.stem.<track>.wav`。
   - 桌面版：先选导出目录，文件直接写入该目录（对话框选中的目录通过 Tauri fs runtime scope 授权，未放宽 `$HOME/**`）。**同名文件会被直接覆盖**，导出到已有包目录前请自行确认。
   - 浏览器版：自动下载，并为每个文件保留手动下载按钮。
5. Godot 4.3+：把 `godot/addons/bgm_adaptive/` 复制进项目并启用插件，或参考 `godot/` demo 场景，把 adaptive 包放进 `res://` 后用 `BgmAdaptive` 播放。详见 `godot/README.md`。

导出文件命名与内容由 `src/audio/export.ts` 决定，契约在本地 `docs/contracts/`（默认不提交）。

## 测试

```sh
npm run test:web                  # Vitest 前端测试
npm run test:core                 # cargo test -p music-core
cargo check -p bgm-tools          # 需要 Tauri 系统依赖
# 已安装 Godot 4.3+ 时：
godot --headless --path godot --script res://tests/run_tests.gd
```

`cargo test -p music-core` 不依赖 webkit/gtk；`cargo check -p bgm-tools` 需要桌面系统开发库。

## 已知限制

- 内置合成器是原型，音色/混音不是最终效果；`mixer.pan` 在 v1 不生效（导出为 dual-mono）。
- 桌面运行（原生对话框、fs 写盘）尚未在真实桌面环境验证；本仓库开发机缺少 webkit2gtk/gtk 开发库，只做了静态检查。
- Tauri 桌面运行时需要用户在自己的系统上首次验证；构建需要的系统包不在仓库内。
- Godot 侧真实听音、循环无缝性与 PCK 导出未验证；`godot/` 测试为 headless 断言测试。
- WAV/stems 导出受 10 分钟单曲上限约束（单块离线渲染）。
- 一次导出写入整个 stem 的内存副本；超大工程需先分块/降时长，之后才考虑提高上限。
