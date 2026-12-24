# Okameinko

[English](../README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | 日本語

インディーゲーム開発者向けの AI 支援 BGM 制作デスクトップアプリです。シーンを自然言語で説明すると、AI が編集可能な **Music Project** を生成し、アプリが検証・試聴・編集を行ったうえで、Godot 4.3+ でそのまま使えるアダプティブ音声パッケージ（トラックごとのステム + マニフェスト）を書き出します。

プロジェクトデータを唯一の信頼できる情報源とし、音声の書き出しも同じプロジェクトから生成されます。現在の音源は内蔵のプロトタイプシンセサイザーであり、サンプル精度の実楽器ではありません。

## 開発環境

- Node.js 22.12+（このリポジトリでは npm を使用）
- Rust stable（edition 2021）
- Tauri 2 のシステム依存関係:
  - **Windows**: WebView2 Runtime、Visual Studio Build Tools（C++ によるデスクトップ開発）、Rust
  - **macOS**: Xcode Command Line Tools、Rust
  - **Linux（Debian/Ubuntu 系）**: `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`build-essential`。[Tauri の前提条件](https://v2.tauri.app/start/prerequisites/) を参照してください。

```sh
npm install
```

## 実行

```sh
npm run dev        # ブラウザープレビュー：file input で開き、ダウンロードで保存/書き出し。検証は利用不可
npm run tauri dev  # デスクトップアプリ：ネイティブの開く/保存/書き出しフォルダー選択 + Rust 検証
```

## ビルドと配布

**エンドユーザーに Node/npm/Rust は不要です**。必要なのは各プラットフォームのインストーラーだけです（Windows では WebView2 Runtime が必要な場合がありますが、Windows 10/11 には通常含まれています）。Node、Rust、システム開発ライブラリは**ビルドマシン**にのみ必要です。

ビルドコマンドは共通です:

```sh
npm ci
npm run tauri build   # 最初に npm run build（TypeScript チェック + Vite バンドル）を実行
```

出力先はリポジトリルートの `target/release/bundle/`（プラットフォーム別のサブディレクトリ）と、単体の実行ファイル `target/release/Okameinko`（Windows では `Okameinko.exe`）です。

### CI ビルド（推奨）

リポジトリには `.github/workflows/desktop-build.yml` が含まれ、ローカルツールチェーンなしで GitHub Actions 上で 3 プラットフォーム向けのインストーラーをビルドできます。

1. リポジトリを GitHub にプッシュします。
2. リポジトリの **Actions** → **Desktop Build** → **Run workflow** を開きます。
3. ビルド完了後、実行ページ下部から artifact をダウンロードします: `okameinko-windows-latest`、`okameinko-macos-latest`、`okameinko-ubuntu-22.04`。Windows の artifact には `Okameinko.exe` も含まれ、インストールせずにそのまま実行できます。
4. `v*` タグ（例: `v0.1.0`）をプッシュすると同じビルドが自動的にトリガーされます。

artifact は既定で **3 日**（フルインストーラー）/ **1 日**（portable クイックビルド）保持され、期限後に自動削除されます。最終リリース時に延長します。早めに削除したい場合は Actions ページから手動で古い artifact を削除できます。

フルビルド（Desktop Build）はパッケージ前に `cargo fmt --check`、`cargo test -p music-core`、`npm run test:web` を実行します。テストが失敗すると artifact は生成されません。

### クイックテスト（Windows portable）

小さな変更のたびに MSI をインストールしたくない場合は、軽量な workflow を使います:

1. **Actions** → **Desktop Portable (Windows)** → **Run workflow**（手動トリガーのみ。push では実行されません）。
2. `okameinko-windows-portable` artifact をダウンロードして展開すると `Okameinko.exe` が得られます。
3. ダブルクリックで実行します。**インストール不要**ですが、システムの WebView2 は必要です（Windows 10/11 には通常含まれています）。

`tauri build --no-bundle` のみを実行するため MSI/NSIS は生成されず、フルビルドより大幅に高速です。テストゲートはありませんが、UI/機能の簡単な確認に適しています。

### クイックテスト（macOS app）

`.app` のみを生成し、DMG を作らない軽量 workflow です。手動でトリガーします:

1. **Actions** → **Desktop Portable (macOS)** → **Run workflow**（手動トリガーのみ）。
2. `okameinko-macos-app` artifact をダウンロードし、`okameinko-macos-app.zip` を展開すると `Okameinko.app` が得られます。「アプリケーション」にドラッグしてください。
3. ユニバーサルビルド（arm64 + Intel）。正式署名・公証はなく ad-hoc のみのため、初回起動時は下記の配布上の注意に従ってください。

`tauri build --target universal-apple-darwin --bundles app` のみを実行します。テストゲートはありません。

配布上の注意（正直な記載）:

- **フルビルド（Desktop Build）の macOS artifact は arm64 のみです**: `macos-latest` は Apple Silicon ランナーのため、Intel Mac ではこのビルドを実行できません。Intel 向けには上記の macOS portable workflow（arm64 + Intel のユニバーサルパッケージ）を使用してください。
- **macOS は未署名・未公証です**: 設定では ad-hoc 署名（`signingIdentity: "-"`）を使用しているため、**Gatekeeper によりブロックされる可能性があり**、ダブルクリックでの起動は保証されません。初回起動時は右クリック → 開く、または「システム設定 → プライバシーとセキュリティ」で許可してください。アプリが「破損している」と表示された場合は `xattr -cr "/Applications/Okameinko.app"` を実行してください。警告なしで起動するには Apple Developer ID による署名と公証が必要ですが、現時点では対応していません。
- **Windows は未署名です**: SmartScreen が表示される場合があります。「詳細情報 → 実行」を選択してください。
- **AppImage には `chmod +x` が必要な場合があります**: ダウンロードした artifact で実行権限が失われることがあるため、`chmod +x Okameinko*.AppImage` を実行してから起動してください。

### Windows でのローカルビルド

- Node.js 22.12+、Rust stable、Visual Studio Build Tools（「C++ によるデスクトップ開発」を含む）、WebView2 Runtime をインストールします。
- リポジトリのルートで `npm ci` と `npm run tauri build` を実行します。
- 出力: `target/release/bundle/msi/*.msi`、`target/release/bundle/nsis/*.exe`（実際の出力を確認してください）。`target/release/Okameinko.exe` は portable 実行ファイルですが、実行にはシステムの WebView2 が必要です。

### macOS でのローカルビルド

- Xcode Command Line Tools と Rust stable をインストールします。
- `npm ci`、`npm run tauri build` を実行します。
- 出力: `target/release/bundle/dmg/*.dmg`、`target/release/bundle/macos/*.app`。
- ビルドマシンのアーキテクチャ（Apple Silicon / Intel）向けのパッケージが生成されます。もう一方のアーキテクチャ向けの cross-build は現在の対象外です。
- 未署名または ad-hoc 署名のみの場合、Gatekeeper が初回起動をブロックします。右クリック → 開く、または「システム設定 → プライバシーとセキュリティ」で許可してください。「破損している」と表示された場合は `xattr -cr "/Applications/Okameinko.app"` を実行してください。警告なしの配布には Developer ID と公証が必要です。

### Linux でのローカルビルド

- `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`build-essential` をインストールします（[Tauri の前提条件](https://v2.tauri.app/start/prerequisites/) を参照）。
- `npm ci`、`npm run tauri build` を実行します。
- 出力: `target/release/bundle/appimage/*.AppImage`、`target/release/bundle/deb/*.deb`、`target/release/bundle/rpm/*.rpm`。
- ダウンロードまたはコピーした AppImage で実行権限が失われた場合は、`chmod +x` を実行してから起動してください。

### WSL で Windows インストーラーをビルドしない

Tauri は対象 OS 上でインストーラーをビルドすることを推奨しています。WSL 内では、上記の Linux 開発ライブラリをインストールしたうえで Linux パッケージのみをビルドできます。WSL で作成した `.exe` は使用可能な Windows インストーラーではありません。

## クイックワークフロー

1. **AI Create**: スタイルやシーンなどの brief を入力し、生成された prompt を任意の LLM にコピーして、返ってきた JSON を貼り付けて読み込みます。
2. ピアノロールでノートを編集し、ミックスを調整します。`Validate` を実行すると Rust バリデータがプロジェクトを検証します。
3. **Save JSON** でプロジェクトを保存し、**Open JSON** で既存のプロジェクトを読み込みます。
   - デスクトップ版の保存ダイアログで拡張子を入力しない場合、`.json` が自動的に付加されます。明示的に入力した他の拡張子は上書きされません。
4. **Export WAV** で曲全体を `<id>.wav` + `<id>.manifest.json` として書き出します。**Export Stems** は `<id>.adaptive.json` + `<id>.stem.<track>.wav` を書き出します。
   - デスクトップ版: 先に書き出し先フォルダーを選択すると、ファイルがそのフォルダーに直接書き込まれます（ダイアログで選択したフォルダーは Tauri fs runtime scope で許可され、`$HOME/**` は許可されません）。**同名ファイルは直接上書きされます**。既存のパッケージフォルダーへ書き出す前に確認してください。
   - ブラウザー版: ダウンロードが自動で始まり、各ファイル用の手動ダウンロードボタンも残ります。
5. Godot 4.3+: `godot/addons/bgm_adaptive/` をプロジェクトにコピーしてプラグインを有効にするか、`godot/` の demo シーンを参考にします。adaptive パッケージを `res://` に置き、`BgmAdaptive` で再生します。詳しくは `godot/README.md` を参照してください。

書き出すファイルの命名と内容は `src/audio/export.ts` で定義されています。契約はローカルの `docs/contracts/` にあります（既定ではコミットされません）。

## テスト

```sh
npm run test:web                  # Vitest フロントエンドテスト
npm run test:core                 # cargo test -p music-core
cargo check -p bgm-tools          # Tauri のシステム依存関係が必要
# Godot 4.3+ がインストールされている場合:
godot --headless --path godot --script res://tests/run_tests.gd
```

`cargo test -p music-core` は webkit/gtk に依存しません。`cargo check -p bgm-tools` にはデスクトップ向けのシステム開発ライブラリが必要です。

## 既知の制限

- 内蔵シンセサイザーはプロトタイプであり、音色とミックスは最終品質ではありません。`mixer.pan` は v1 では反映されません（書き出しは dual-mono）。
- デスクトップでの動作（ネイティブダイアログ、fs への書き込み）は実機のデスクトップ環境ではまだ検証されていません。このリポジトリの開発マシンには webkit2gtk/gtk の開発ライブラリがなく、静的チェックのみを行っています。
- Tauri のデスクトップランタイムは、ユーザー自身の環境で初回検証が必要です。ビルドに必要なシステムパッケージはリポジトリに含まれていません。
- Godot 側の実際の再生、シームレスなループ、PCK 書き出しは未検証です。`godot/` のテストは headless のアサーションテストです。
- WAV/stems の書き出しは 1 曲 10 分の上限があります（単一ブロックのオフラインレンダリング）。
- 1 回の書き出しですべてのステムのメモリコピーを書き込むため、非常に大きなプロジェクトでは先に長さを短くするか分割が必要です。上限の引き上げはその後で検討します。
