# Godot 4.3+ adaptive package playback plugin

Load **Export Stems** output from Okameinko into Godot for synchronized playback, with per-stem volume control.

## Installation

1. Copy `addons/bgm_adaptive/` into your Godot project (keep it at `res://addons/bgm_adaptive/`).
2. Enable **BGM Adaptive** under **Project → Project Settings → Plugins**.
3. Alternatively, skip enabling the plugin and add a `Node` with `bgm_adaptive.gd` attached directly in the scene, or create one in code with `BgmAdaptive.new()`.

## Usage

1. In Okameinko, use **Export Stems** to get `<id>.adaptive.json` + `<id>.stem.*.wav`.
2. Put these files in any `res://` folder in your project (this demo uses `demo/package/`).
3. Add a `BgmAdaptive` node, point `manifest_path` at the manifest, and enable `autoplay`.
4. Adjust volume at runtime from code or sliders:
   - `set_stem_volume(stem_id, 0.0..1.0)`; 0 is equivalent to **-80 dB** (near-silent, not a hard mute);
   - `set_stem_volume_db(stem_id, db)`;
   - `play()` / `stop()`;
   - `get_stem_ids()` / `get_manifest()` (returns a deep copy; changing it does not affect internal state).
5. Signals: `loaded()`, `load_failed(reason)`.

This demo: open this directory in Godot and run `demo/main.tscn`. By default it reads
`res://demo/package/prj_demo_001.adaptive.json`.

## Missing or broken files

- **Whole-package failure** (`load_failed`): manifest missing/unparseable, wrong `format`, `format_version`
  major not 1, `stems` empty or more than 32, duplicate stem `id`, or missing/invalid `frames`/`sample_rate`/`channels`/
  `bit_depth`. On failure, **the old package currently playing is kept**.
- **Single-stem failure mutes only that layer**: missing file, truncated WAV, non-16-bit PCM, etc. are replaced by a silent `AudioStreamWAV` of the same length as the manifest, with `push_warning`; the remaining layers keep playing in sync.
- A stem WAV header that disagrees with the manifest (sample rate/channels/bit depth/frame count) only emits `push_warning` and does not fail.
- When the demo has no package, the output `Manifest not found: res://demo/package/prj_demo_001.adaptive.json`
  is expected; the UI shows export instructions.

## Asset import and distribution (PCK)

- In the editor, `.wav` files are imported by Godot as `AudioStreamWAV`; the plugin prefers loading them with
  `ResourceLoader.load()`, then overrides the loop from the manifest. **This is the recommended setup**.
- Loose files that were not imported (for example, copied in at runtime) fall back to the built-in RIFF parser
  (PCM 16-bit, 1–2 channels only). Godot 4.3 has no `AudioStreamWAV.load_from_file`.
- When exporting the game:
  - have `.wav` imported as resources (the default);
  - the manifest is a plain file, so add `*.adaptive.json` under **Project → Export → Resources → Filters to export
    non-resource files/folders**, otherwise the manifest is missing from the PCK;
  - if you rely on the loose-file fallback, add `*.wav` to that filter as well.
- The exact export filter behavior has not been tested in an exported PCK (see "Not verified" below).

## Loading is synchronous

`load_package()` synchronously reads the manifest and all WAVs on the calling thread. For large packages (many stems × tens of MB),
call it on a loading screen or in a `Thread`, not in per-frame logic, to avoid blocking the main thread.

## Versions and limits

- Godot **4.3+** (`AudioStreamSynchronized` + runtime WAV reading).
- At most **32 stems** (`AudioStreamSynchronized` limit); exceeding it fails to load.
- Loop points come from the manifest's `loop` sample indices (half-open). Godot's `loop_end` and `smpl.end` use the same value, so it is written as `end_sample - 1`; out-of-range values are clamped to the WAV frame range; without `loop`, playback is linear.
- WAV content is at unity gain; `default_volume` is the initial playback level and is applied only once — do not multiply it again.
- Known v1 limitations: no `parameters` / `transitions`; one track per stem; `default_volume` is the initial volume, and the game can override it during playback.

## Verification commands

Run from the repository root (`--path godot` points at this project):

```sh
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --editor --quit
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --check-only --script res://addons/bgm_adaptive/bgm_adaptive.gd
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --check-only --script res://demo/main.gd
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --script res://tests/run_tests.gd
```

The last line of test output is expected to be `TESTS: 66 passed, 0 failed`; on failure the tests print `FAIL <case>` and exit with status 1.
Run the demo (with no package present, only `Manifest not found: ...` should appear):

```sh
/tmp/godot/Godot_v4.3-stable_linux.x86_64 --headless --path godot --quit-after 120
```
