# BGM Tools

面向独立游戏开发者的 AI 辅助 BGM 制作桌面应用：用自然语言描述场景，AI 产出可编辑的 **Music Project**，应用负责校验、试听、编辑，并导出可直接给 Godot 4.3+ 使用的自适应音频包（每轨 stem + manifest）。

工程数据是唯一可信源；音频导出来自同一份工程。当前音源是内置原型合成器，不是采样级真实乐器。

## 开发环境

- Node.js 20+（本仓库使用 npm）
- Rust stable（edition 2021）
- Tauri 2 的系统依赖：
  - **Windows**：WebView2 Runtime、Visual Studio Build Tools（C++ 桌面开发）、Rust
  - **macOS**：Xcode Command Line Tools、Rust
  - **Linux（Debian/Ubuntu 系）**：`libwebkit2gtk-4.1-dev`、`libgtk-3-dev`、`librsvg2-dev`、`build-essential`、`libssl-dev` 等；以 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) 为准

```sh
npm install
```

## 运行

```sh
npm run dev        # 浏览器预览：file input 打开、下载保存/导出，校验不可用
npm run tauri dev  # 桌面应用：原生打开/保存/导出目录 + Rust 校验
```

## 构建

```sh
npm run tauri build
```

bundle 产物路径以 `tauri build` 的实际输出为准（通常是 `src-tauri/target/release/bundle/`，目标平台不同会变化）。构建前会先执行 `npm run build`（TypeScript 检查 + Vite 打包）。

## 快速流程

1. **AI Create**：填写风格/场景等 brief，复制生成的 prompt 给任意 LLM，把返回的 JSON 粘贴回来载入。
2. 在钢琴卷帘里编辑音符、混音；`Validate` 调用 Rust 校验器检查工程。
3. **Save JSON** 保存工程；**Open JSON** 载入已有工程。
   - 桌面版保存对话框若没有输入扩展名，会自动补 `.json`；用户明确输入的其它扩展名不会被覆盖。
4. **Export WAV** 导出全曲 `<id>.wav` + `<id>.manifest.json`；**Export Stems** 导出 `<id>.adaptive.json` + `<id>.stem.<track>.wav`。
   - 桌面版：先选导出目录，文件直接写入该目录（对话框选中的目录通过 Tauri fs runtime scope 授权，未放宽 `$HOME/**`）。**同名文件会被直接覆盖**，导出到已有包目录前请自行确认。
   - 浏览器版：自动下载，并为每个文件保留手动下载按钮。
5. Godot 4.3+：把 `godot/addons/bgm_adaptive/` 复制进项目并启用插件，或参考 `godot/` demo 场景，把 adaptive 包放进 `res://` 后用 `BgmAdaptive` 播放。详见 `godot/README.md`。

导出文件命名与内容由 `src/audio/export.ts` 决定，契约见 `docs/contracts/export-format.md` 与 `docs/contracts/adaptive-package.md`。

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
