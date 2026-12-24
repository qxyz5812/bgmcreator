# Okameinko

English | [简体中文](readme/README.zh-CN.md) | [繁體中文](readme/README.zh-TW.md) | [日本語](readme/README.ja.md)

An AI-assisted BGM production desktop app for indie game developers: describe a scene in natural language, let AI produce an editable **Music Project**, and let the app validate, preview, and edit it before exporting an adaptive audio package (one stem per track + manifest) ready for Godot 4.3+.

The project data is the single source of truth; audio exports come from the same project. The current sound sources are built-in prototype synthesizers, not sample-accurate real instruments.

## Development environment

- Node.js 22.12+ (this repository uses npm)
- Rust stable (edition 2021)
- Tauri 2 system dependencies:
  - **Windows**: WebView2 Runtime, Visual Studio Build Tools (Desktop development with C++), Rust
  - **macOS**: Xcode Command Line Tools, Rust
  - **Linux (Debian/Ubuntu-based)**: `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `libgtk-3-dev`, `libssl-dev`, `libxdo-dev`, `build-essential`; see [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for the reference list

```sh
npm install
```

## Running

```sh
npm run dev        # Browser preview: open via file input, save/export via downloads; validation unavailable
npm run tauri dev  # Desktop app: native open/save/export directory pickers + Rust validation
```

## Building and distribution

**End users do not need Node/npm/Rust**: they only need the installer for their platform (Windows may also need the WebView2 Runtime, which Windows 10/11 normally includes). Node, Rust, and system development libraries are only needed on the **build machine**.

The build command is the same everywhere:

```sh
npm ci
npm run tauri build   # runs npm run build first (TypeScript check + Vite bundle)
```

Outputs go to `target/release/bundle/` in the repository root (split into platform subdirectories), plus the standalone executable `target/release/Okameinko` (`Okameinko.exe` on Windows).

### CI builds (recommended)

The repository includes `.github/workflows/desktop-build.yml`, which builds installers for all three platforms on GitHub Actions without a local toolchain:

1. Push the repository to GitHub.
2. Open the repository's **Actions** → **Desktop Build** → **Run workflow**.
3. When the build finishes, download the artifacts at the bottom of the run page: `okameinko-windows-latest`, `okameinko-macos-latest`, `okameinko-ubuntu-22.04`. The Windows artifact also contains `Okameinko.exe`, which runs directly without installation.
4. Pushing a `v*` tag (such as `v0.1.0`) triggers the same build automatically.

Artifacts are kept for **3 days** (full installers) / **1 day** (portable quick builds) by default and are deleted automatically after that; retention will be extended for final releases. You can delete old artifacts manually from the Actions page to clean up earlier.

Before packaging, the full Desktop Build runs `cargo fmt --check`, `cargo test -p music-core`, and `npm run test:web`; failed tests produce no artifacts.

### Quick test build (Windows portable)

For small changes when you do not want to install an MSI every time, use the lightweight workflow:

1. **Actions** → **Desktop Portable (Windows)** → **Run workflow** (manual trigger only; pushes do not run it).
2. Download the `okameinko-windows-portable` artifact and unzip it to get `Okameinko.exe`.
3. Double-click to run; **no installation needed**, but the system WebView2 Runtime is still required (normally included in Windows 10/11).

It only runs `tauri build --no-bundle`, produces no MSI/NSIS installer, and is much faster than the full build. There is no test gate; it is meant for quick UI/feature checks.

### Quick test build (macOS app)

A lightweight, manually triggered workflow that produces only a `.app` and no DMG:

1. **Actions** → **Desktop Portable (macOS)** → **Run workflow** (manual trigger only).
2. Download the `okameinko-macos-app` artifact, unzip it to get `okameinko-macos-app.zip`, unzip that to get `Okameinko.app`, and drag it into Applications.
3. Universal build (arm64 + Intel); not properly signed or notarized (ad-hoc only), so first launch follows the distribution caveats below.

It only runs `tauri build --target universal-apple-darwin --bundles app`; there is no test gate.

Distribution caveats (stated plainly):

- **The macOS artifact from the full Desktop Build is arm64-only**: `macos-latest` is an Apple Silicon runner, so Intel Macs cannot run that build. For Intel, use the macOS portable workflow above (universal package, arm64 + Intel).
- **macOS is unsigned and not notarized**: the config uses ad-hoc signing (`signingIdentity: "-"`), so **Gatekeeper may still block it** and a double-click launch is not guaranteed. On first launch, right-click → Open, or allow it under System Settings → Privacy & Security. If macOS reports that the app is damaged, run `xattr -cr "/Applications/Okameinko.app"`. Launching without any warning requires an Apple Developer ID signature and notarization, which is not done yet.
- **Windows is unsigned**: SmartScreen may appear; choose More info → Run anyway.
- **AppImage may need `chmod +x`**: downloaded artifacts may lose their executable bit; run `chmod +x Okameinko*.AppImage` before launching.

### Local Windows build

- Install Node.js 22.12+, Rust stable, Visual Studio Build Tools (including Desktop development with C++), and the WebView2 Runtime.
- In the repository root, run `npm ci` and `npm run tauri build`.
- Outputs: `target/release/bundle/msi/*.msi`, `target/release/bundle/nsis/*.exe` (actual paths may vary); `target/release/Okameinko.exe` is the portable executable and still requires the system WebView2 Runtime.

### Local macOS build

- Install Xcode Command Line Tools and Rust stable.
- Run `npm ci` and `npm run tauri build`.
- Outputs: `target/release/bundle/dmg/*.dmg`, `target/release/bundle/macos/*.app`.
- The build produces packages for the build machine's architecture (Apple Silicon or Intel); cross-building the other architecture is out of scope for now.
- Without signing or with ad-hoc signing only, Gatekeeper blocks first launch: right-click → Open, or allow it under System Settings → Privacy & Security. If it reports the app is damaged, run `xattr -cr "/Applications/Okameinko.app"`. Warning-free distribution requires a Developer ID and notarization.

### Local Linux build

- Install `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `libgtk-3-dev`, `libssl-dev`, `libxdo-dev`, `build-essential` (see [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)).
- Run `npm ci` and `npm run tauri build`.
- Outputs: `target/release/bundle/appimage/*.AppImage`, `target/release/bundle/deb/*.deb`, `target/release/bundle/rpm/*.rpm`.
- If a downloaded or copied AppImage loses its executable bit, run `chmod +x` before launching.

### Do not build Windows installers inside WSL

Tauri recommends building installers on the target operating system. Inside WSL you can only build Linux packages after installing the Linux development libraries above; an `.exe` produced in WSL is not a usable Windows installer.

## Quick workflow

1. **AI Create**: fill in the brief (style, scene, and so on), copy the generated prompt to any LLM, and paste the returned JSON back to load it.
2. Edit notes and mix in the piano roll; **Validate** runs the Rust validator against the project.
3. **Save JSON** saves the project; **Open JSON** loads an existing project.
   - If no extension is entered in the desktop save dialog, `.json` is appended automatically; other extensions you explicitly enter are not overridden.
4. **Export WAV** exports the full track as `<id>.wav` + `<id>.manifest.json`; **Export Stems** exports `<id>.adaptive.json` + `<id>.stem.<track>.wav`.
   - Desktop: choose an export directory first; files are written directly there (the directory picked in the dialog is authorized through the Tauri fs runtime scope; `$HOME/**` is not allowed). **Files with the same name are overwritten directly**; confirm before exporting into an existing package directory.
   - Browser: downloads start automatically, and manual download buttons remain for every file.
5. Godot 4.3+: copy `godot/addons/bgm_adaptive/` into your project and enable the plugin, or follow the `godot/` demo scene; put the adaptive package into `res://` and play it with `BgmAdaptive`. See `godot/README.md`.

Export file naming and contents are defined by `src/audio/export.ts`; contracts live in the local `docs/contracts/` directory (not committed by default).

## Tests

```sh
npm run test:web                  # Vitest frontend tests
npm run test:core                 # cargo test -p music-core
cargo check -p bgm-tools          # needs Tauri system dependencies
# With Godot 4.3+ installed:
godot --headless --path godot --script res://tests/run_tests.gd
```

`cargo test -p music-core` does not need webkit/gtk; `cargo check -p bgm-tools` needs the desktop system development libraries.

## Known limitations

- The built-in synthesizer is a prototype; its timbre and mix are not final. `mixer.pan` has no effect in v1 (exports are dual-mono).
- Desktop operation (native dialogs, fs writes) has not yet been verified in a real desktop environment; the development machine for this repository lacks webkit2gtk/gtk development libraries and only static checks were done.
- The Tauri desktop runtime needs first-time verification on users' own systems; the system packages needed for building are not in this repository.
- Real playback, seamless looping, and PCK export on the Godot side are unverified; the `godot/` tests are headless assertion tests.
- WAV/stem exports are limited to 10 minutes per piece (single-block offline rendering).
- One export writes an in-memory copy of the entire stem set; very large projects need shorter durations or chunking first before the limit can be raised.
