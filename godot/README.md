# Godot 4.3+ adaptive 包播放插件

把 BGM Tools 的 **Export Stems** 产物放进 Godot 同步播放，并按 stem 调音量。

## 安装

1. 把 `addons/bgm_adaptive/` 复制进你的 Godot 项目（保持 `res://addons/bgm_adaptive/`）。
2. 在 **Project → Project Settings → Plugins** 启用 **BGM Adaptive**。
3. 也可以不启用插件，直接在场景里添加一个挂了 `bgm_adaptive.gd` 的 `Node`，
   或用代码 `BgmAdaptive.new()`。

## 使用

1. BGM Tools → **Export Stems**，得到 `<id>.adaptive.json` + `<id>.stem.*.wav`。
2. 把这些文件放进项目的任意 `res://` 目录（本 demo 是 `demo/package/`）。
3. 添加 `BgmAdaptive` 节点，把 `manifest_path` 指向 manifest，勾选 `autoplay`。
4. 运行时通过代码或滑杆调音量：
   - `set_stem_volume(stem_id, 0.0..1.0)`；0 等价于 **-80 dB**（近似静音，不是硬 mute）；
   - `set_stem_volume_db(stem_id, db)`；
   - `play()` / `stop()`；
   - `get_stem_ids()` / `get_manifest()`（返回深拷贝，改它不影响内部状态）。
5. 信号：`loaded()`、`load_failed(reason)`。

本 demo：用 Godot 打开本目录，运行 `demo/main.tscn`。默认读取
`res://demo/package/prj_demo_001.adaptive.json`。

## 缺文件与坏文件

- **整个包失败**（`load_failed`）：manifest 缺失/无法解析、`format` 不对、`format_version`
  major 不是 1、`stems` 为空或超过 32、stem `id` 重复、`frames`/`sample_rate`/`channels`/
  `bit_depth` 缺失或非法。失败时**保留当前正在播放的旧包**。
- **单个 stem 失败只静音该层**：文件缺失、WAV 截断、非 16-bit PCM 等，用与 manifest
  等长的静音 `AudioStreamWAV` 顶替，`push_warning`，其余层照常同步播放。
- stem 的 WAV 头与 manifest 不一致（采样率/声道/位深/帧数）只 `push_warning`，不失败。
- demo 没放包时输出 `Manifest not found: res://demo/package/prj_demo_001.adaptive.json`
  是预期提示，界面会显示导出说明。

## 资源导入与发行（PCK）

- 在编辑器里，`.wav` 会被 Godot 导入为 `AudioStreamWAV`；插件优先用
  `ResourceLoader.load()` 读取，再按 manifest 覆写 loop。**推荐这种用法**。
- 没有被导入的散装文件（例如运行时复制进来的），回退到内置 RIFF 解析
  （仅 PCM 16-bit、1–2 声道）。Godot 4.3 没有 `AudioStreamWAV.load_from_file`。
- 导出游戏时：
  - 让 `.wav` 作为资源被导入（默认行为）；
  - manifest 是普通文件，需在 **Project → Export → Resources → Filters to export
    non-resource files/folders** 里加上 `*.adaptive.json`，否则 PCK 里没有 manifest；
  - 若依赖散装文件回退，也把 `*.wav` 加进该过滤器。
- 具体导出过滤行为未在导出的 PCK 中实测（见下方“未验证”）。

## 加载是同步的

`load_package()` 在调用线程上同步读 manifest 和全部 WAV。大包（多 stem × 数十 MB）
请放到加载画面或 `Thread` 中执行，不要在每帧逻辑里调用，避免卡住主线程。

## 版本与限制

- Godot **4.3+**（`AudioStreamSynchronized` + 运行时 WAV 读取）。
- 最多 **32 个 stem**（`AudioStreamSynchronized` 上限），超过会加载失败。
- 循环点来自 manifest 的 `loop` 采样索引（半开）。Godot `loop_end` 与 `smpl.end`
  同值，所以写入 `end_sample - 1`；越界会夹到 WAV 帧范围；没有 `loop` 时线性播放。
- WAV 是单位增益内容；`default_volume` 是首播电平，只施加一次，不要重复乘。
- v1 已知限制：没有 `parameters` / `transitions`；一轨一 stem；`default_volume` 是
  初始音量，游戏可以在播放中覆盖。

## 验证命令

在仓库根目录执行（`--path godot` 指向本工程）：

```sh
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --editor --quit
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --check-only --script res://addons/bgm_adaptive/bgm_adaptive.gd
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --check-only --script res://demo/main.gd
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --script res://tests/run_tests.gd
```

测试预期最后一行 `TESTS: 66 passed, 0 failed`；失败时打印 `FAIL <case>` 并以 exit 1 退出。
运行 demo（缺包时只应出现 `Manifest not found: ...`）：

```sh
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --quit-after 120
```
