# Okameinko

[English](../README.md) | 简体中文 | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md)

Okameinko 是面向独立游戏开发者的桌面工作台：用提示词制作音乐与音效。用自然语言描述一个场景或一段声音，让 AI 把它变成可编辑的工程，再校验、试听、调整并导出——WAV、带自适应清单的分轨（可直接给 Godot 4.3+ 使用）、MIDI，或 FMOD-ready 素材包。

工程数据是唯一可信源：播放和所有导出都来自同一份 Music Project。音效使用独立的精简配方格式，在本地校验并合成。

## 项目特色

- **提示词生成音乐**：填写场景、风格等需求后，把生成的提示词复制给任意 LLM，或直接连接 AI 提供商（OpenAI 兼容、Anthropic、Gemini）流式获取结果。返回的 JSON 会经校验并载入为可编辑的 Music Project。
- **AI 辅助修改**：按轨道与小节范围（或当前选中的音符）描述修改，应用套用生成的补丁，并可撤销。
- **音乐编辑**：钢琴卷帘（绘制、移动、缩放、力度、多选、框选）、轨道音量/静音/独奏、乐器与音源选择、主音移调、循环播放、增删小节，以及本地版本历史。
- **提示词生成音效**：描述一个短促的游戏内 UI 音效，或选择快捷偏好；文本模型返回受限的合成配方，应用在本地校验、合成，支持只读波形、参数编辑、试听与 WAV 导出。
- **音源**：内置 8-bit 合成器预设；桌面端还可导入自己的 SF2/SF3/SFZ/WAV 文件夹音源库，支持预设选择、试听、标签与许可证元数据。
- **导出**：全曲 WAV + 清单、分轨 + 自适应清单（stems、layers、segments、parameters、transitions 元数据）、MIDI，以及 FMOD-ready 素材包（自适应清单、分轨、MIDI、署名与许可清单、README，不生成 `.fspro`）。
- **Godot 4.3+ 集成**：随附的轻量 GDScript 插件可播放导出的自适应包，支持分轨同步与逐轨音量；见 [`godot/README.md`](../godot/README.md)。
- **界面**：English、简体中文、繁體中文、日本語四种界面语言，深色/浅色主题；桌面应用提供原生对话框，也支持浏览器预览模式。

## 定位

Okameinko 专注于第一步——把想法变成可编辑的音乐与音效。当作品需要更细致的音色设计、混音或母带处理时，可以导出 MIDI 或分轨，在你惯用的 DAW 里继续打磨。音效生成只面向短促、风格化的游戏内 UI one-shot。

## 技术栈

- **桌面壳**：Tauri 2，Rust stable（edition 2021）
- **前端**：React 19、TypeScript 5、Vite 8；Web Audio API 负责试听与渲染；Vitest 测试
- **领域层**：`crates/music-core`，纯 Rust——Music Project 类型与校验、编辑补丁、音源清单与导入、外部音源离线渲染（SF2/SF3 SoundFont、SFZ、WAV 文件夹）、内置合成器预览、保存/载入
- **Schema**：`schemas/` 下的 Music Project 与音源 JSON Schema
- **Godot 插件**：GDScript，Godot 4.3+
- **构建**：npm + Cargo；GitHub Actions 提供 Windows、macOS、Linux 工作流

## 项目结构

```text
src/                  React + TypeScript 前端
  ai/                 AI provider、提示词、解析与流程辅助
  audio/              播放、调度、WAV / MIDI / 自适应包 / FMOD 导出
  editor/             钢琴卷帘、轨道、Inspector、编辑操作
src-tauri/            Tauri 2 壳：IPC 命令、原生对话框、文件系统与凭据访问
crates/music-core/    Rust 领域层：校验、渲染、音源、保存/载入
schemas/              Music Project 与音源 JSON Schema
godot/                Godot 4.3+ 插件、示例场景与 headless 测试
readme/               README 多语言版本
.github/workflows/    CI 构建工作流
```

## 构建与运行

### 开发环境

- Node.js 22.12+（使用 npm）
- Rust stable（edition 2021）
- Tauri 2 系统依赖：
  - **Windows**：WebView2 Runtime、Visual Studio Build Tools（C++ 桌面开发）、Rust
  - **macOS**：Xcode Command Line Tools、Rust
  - **Linux（Debian/Ubuntu 系）**：`libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`libdbus-1-dev`、`build-essential`；详见 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
npm install
```

### 运行

```sh
npm run dev        # 浏览器预览：通过文件选择打开、下载保存/导出，校验不可用
npm run tauri dev  # 桌面应用：原生打开/保存/导出对话框 + Rust 校验
```

### 构建

```sh
npm ci
npm run tauri build   # 会先运行 npm run build（TypeScript 检查 + Vite 打包）
```

产物位于 `target/release/bundle/`（按平台分子目录），以及独立可执行文件 `target/release/Okameinko`（Windows 为 `Okameinko.exe`）。

#### CI 构建

`.github/workflows/desktop-build.yml` 在 GitHub Actions 上为三个平台构建安装包：

1. 把仓库推到 GitHub。
2. 打开 **Actions** → **Desktop Build** → **Run workflow**；推送 `v*` 标签也会自动触发同一构建。
3. 在该次运行页面底部下载产物：`okameinko-windows-latest`、`okameinko-macos-latest`、`okameinko-ubuntu-22.04`。

完整构建在打包前会运行 `cargo fmt --check`、`cargo test -p music-core` 和 `npm run test:web`。另有 **Desktop Portable (Windows)** 与 **Desktop Portable (macOS)** 两个手动触发的轻量工作流，只产出免安装的 `.exe` 或 `.app`，用于快速验证。

#### 平台构建

- **Windows**：安装 Node.js 22.12+、Rust stable、Visual Studio Build Tools（含“使用 C++ 的桌面开发”）和 WebView2 Runtime；执行 `npm ci`、`npm run tauri build`。产物：`target/release/bundle/msi/*.msi`、`target/release/bundle/nsis/*.exe`。
- **macOS**：安装 Xcode Command Line Tools 与 Rust stable；执行 `npm ci`、`npm run tauri build`。产物：`target/release/bundle/dmg/*.dmg`、`target/release/bundle/macos/*.app`。构建目标为构建机自身架构。
- **Linux**：安装上面列出的系统库；执行 `npm ci`、`npm run tauri build`。产物：`target/release/bundle/appimage/*.AppImage`、`target/release/bundle/deb/*.deb`、`target/release/bundle/rpm/*.rpm`。

请在各平台本机构建对应安装包；WSL 内只能构建 Linux 包。

## 测试

```sh
npm run test:web                  # Vitest 前端测试
npm run test:core                 # cargo test -p music-core
npm run build                     # tsc --noEmit + vite build
cargo check -p okameinko          # 需要 Tauri 系统依赖
# 已安装 Godot 4.3+ 时：
godot --headless --path godot --script res://tests/run_tests.gd
```

`cargo test -p music-core` 不依赖 webkit/gtk；`cargo check -p okameinko` 需要桌面系统开发库。
