# Okameinko

English | [简体中文](readme/README.zh-CN.md) | [繁體中文](readme/README.zh-TW.md) | [日本語](readme/README.ja.md)

Okameinko is a desktop workspace for indie game developers who want to make music and sound effects with prompts. Describe a scene or a sound in natural language, let an AI turn it into an editable project, then validate, preview, tweak, and export it — as WAV, stems with an adaptive manifest for Godot 4.3+, MIDI, or an FMOD-ready asset pack.

The project data is the single source of truth: playback and every export come from the same Music Project. Sound effects use a separate, compact recipe format that is validated and rendered locally.

## Features

- **Prompt-driven music**: fill in a brief and copy the generated prompt to any LLM, or connect an AI provider (OpenAI-compatible, Anthropic, Gemini) and get the result streamed straight back. The returned JSON is validated and loaded as an editable Music Project.
- **AI-assisted editing**: request changes for a track and bar range (or the current selection); the app applies the resulting patch, and the change can be undone.
- **Music editor**: piano roll editing (draw, move, resize, velocity, multi-select, box select), tracks with volume/mute/solo, instrument and sound source selection, key transpose, loop playback, add/remove bars, and saved version history.
- **Prompt-driven sound effects**: describe a short UI sound effect or pick quick preferences; a text model returns a constrained sound recipe that the app validates and synthesizes locally, with a read-only waveform, parameter editing, preview, and WAV export.
- **Sound sources**: built-in 8-bit synthesizer presets plus your own SF2/SF3/SFZ/WAV-folder libraries on desktop, with preset selection, preview, tags, and license metadata.
- **Exports**: full-mix WAV with manifest, stems + adaptive manifest (stems, layers, segments, parameters, transitions metadata), MIDI, and an FMOD-ready pack (adaptive manifest, stems, MIDI, credits, and README — no `.fspro`).
- **Godot 4.3+ integration**: a small GDScript add-on plays exported adaptive packages with synchronized stems and per-stem volume; see [`godot/README.md`](godot/README.md).
- **Interface**: English, 简体中文, 繁體中文, and 日本語 UI, dark and light themes, desktop app with native dialogs, and a browser preview mode.

## Scope

Okameinko is built for the first step — turning an idea into editable music and sound effects. When a project needs deeper sound design, mixing, or mastering, export MIDI or stems and continue in your favorite DAW. Sound effects are limited to short, stylized in-game UI one-shots.

## Tech stack

- **Desktop shell**: Tauri 2, Rust stable (edition 2021)
- **Frontend**: React 19, TypeScript 5, Vite 8; Web Audio API for preview and rendering; Vitest for tests
- **Domain layer**: `crates/music-core`, pure Rust — Music Project types and validation, edit patches, sound source manifests and import, external sound source rendering (SF2/SF3 SoundFonts, SFZ, WAV folders), built-in synth preview, save/load
- **Schemas**: JSON Schema in `schemas/` for Music Project and sound sources
- **Godot add-on**: GDScript, Godot 4.3+
- **Build**: npm + Cargo; GitHub Actions workflows for Windows, macOS, and Linux

## Project structure

```text
src/                  React + TypeScript frontend
  ai/                 AI providers, prompts, parsing and flow helpers
  audio/              playback, scheduling, WAV / MIDI / adaptive / FMOD exports
  editor/             piano roll, tracks, inspector, edit operations
src-tauri/            Tauri 2 shell: IPC commands, native dialogs, filesystem and credential access
crates/music-core/    Rust domain layer: validation, rendering, sound sources, save/load
schemas/              Music Project and sound source JSON Schemas
godot/                Godot 4.3+ add-on, demo scene, headless tests
readme/               README translations
.github/workflows/    CI build workflows
```

## Build and run

### Development environment

- Node.js 22.12+ (npm)
- Rust stable (edition 2021)
- Tauri 2 system dependencies:
  - **Windows**: WebView2 Runtime, Visual Studio Build Tools (Desktop development with C++), Rust
  - **macOS**: Xcode Command Line Tools, Rust
  - **Linux (Debian/Ubuntu-based)**: `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `libgtk-3-dev`, `libssl-dev`, `libxdo-dev`, `libdbus-1-dev`, `build-essential`; see [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
npm install
```

### Running

```sh
npm run dev        # Browser preview: open via file picker, save/export via downloads; validation unavailable
npm run tauri dev  # Desktop app: native open/save/export dialogs + Rust validation
```

### Building

```sh
npm ci
npm run tauri build   # runs npm run build first (TypeScript check + Vite bundle)
```

Outputs go to `target/release/bundle/` (per platform) and the standalone executable `target/release/Okameinko` (`Okameinko.exe` on Windows).

#### CI builds

`.github/workflows/desktop-build.yml` builds installers for all three platforms on GitHub Actions:

1. Push the repository to GitHub.
2. Open **Actions** → **Desktop Build** → **Run workflow**. Pushing a `v*` tag triggers the same build automatically.
3. Download the artifacts at the bottom of the run page: `okameinko-windows-latest`, `okameinko-macos-latest`, `okameinko-ubuntu-22.04`.

The full build runs `cargo fmt --check`, `cargo test -p music-core`, and `npm run test:web` before packaging. Two lightweight manual workflows, **Desktop Portable (Windows)** and **Desktop Portable (macOS)**, produce a bare `.exe` or `.app` for quick checks.

#### Platform builds

- **Windows**: install Node.js 22.12+, Rust stable, Visual Studio Build Tools (Desktop development with C++), and the WebView2 Runtime; run `npm ci` and `npm run tauri build`. Outputs: `target/release/bundle/msi/*.msi`, `target/release/bundle/nsis/*.exe`.
- **macOS**: install Xcode Command Line Tools and Rust stable; run `npm ci` and `npm run tauri build`. Outputs: `target/release/bundle/dmg/*.dmg`, `target/release/bundle/macos/*.app`. Builds target the build machine's architecture.
- **Linux**: install the system libraries listed above; run `npm ci` and `npm run tauri build`. Outputs: `target/release/bundle/appimage/*.AppImage`, `target/release/bundle/deb/*.deb`, `target/release/bundle/rpm/*.rpm`.

Build each platform's installer on that platform; WSL can only produce Linux packages.

## Tests

```sh
npm run test:web                  # Vitest frontend tests
npm run test:core                 # cargo test -p music-core
npm run build                     # tsc --noEmit + vite build
cargo check -p okameinko          # needs Tauri system dependencies
# With Godot 4.3+ installed:
godot --headless --path godot --script res://tests/run_tests.gd
```

`cargo test -p music-core` does not need webkit/gtk; `cargo check -p okameinko` needs the desktop system libraries.
