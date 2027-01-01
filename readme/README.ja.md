# Okameinko

[English](../README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | 日本語

Okameinko は、プロンプトで音楽と効果音を作るインディーゲーム開発者向けのデスクトップワークスペースです。シーンや音を自然言語で説明すると、AI が編集可能なプロジェクトに変え、検証・試聴・調整のうえ、WAV、Godot 4.3+ 向けのアダプティブマニフェスト付きステム、MIDI、FMOD-ready アセットパックとして書き出せます。

プロジェクトデータを唯一の信頼できる情報源とし、再生とすべての書き出しは同じ Music Project から生成されます。効果音は独立した簡潔なレシピ形式を使い、ローカルで検証・合成します。

## 特徴

- **プロンプトで音楽を作成**: シーンやスタイルなどの条件を入力して生成されたプロンプトを任意の LLM にコピーするか、AI プロバイダー（OpenAI 互換、Anthropic、Gemini）に接続して結果をストリーミングで受け取ります。返された JSON は検証され、編集可能な Music Project として読み込まれます。
- **AI による部分修正**: トラックと小節範囲（または現在選択中のノート）を指定して変更を依頼すると、アプリがパッチを適用します。元に戻すこともできます。
- **音楽編集**: ピアノロール（描画、移動、リサイズ、ベロシティ、複数選択、ボックス選択）、トラックの音量/ミュート/ソロ、楽器と音源の選択、主音の移調、ループ再生、小節の追加/削除、ローカルバージョン履歴。
- **プロンプトで効果音を作成**: 短いゲーム内 UI 効果音を説明するか、クイック設定を選ぶと、テキストモデルが制約付きのサウンドレシピを返します。アプリがローカルで検証・合成し、読み取り専用の波形表示、パラメーター編集、試聴、WAV 書き出しに対応します。
- **音源**: 内蔵 8-bit シンセサイザーのプリセットに加え、デスクトップ版では SF2/SF3/SFZ/WAV フォルダーの音源ライブラリをインポート可能。プリセット選択、試聴、タグ、ライセンスメタデータに対応します。
- **書き出し**: フルミックス WAV + マニフェスト、ステム + アダプティブマニフェスト（ステム、レイヤー、セグメント、パラメーター、トランジションのメタデータ）、MIDI、FMOD-ready パック（アダプティブマニフェスト、ステム、MIDI、クレジット、README。`.fspro` は生成しません）。
- **Godot 4.3+ 連携**: 付属の小さな GDScript アドオンが書き出したアダプティブパッケージを同期再生し、ステムごとの音量を制御します。詳しくは [`godot/README.md`](../godot/README.md) を参照してください。
- **UI**: English、简体中文、繁體中文、日本語の 4 言語、ダーク/ライトテーマ。デスクトップ版はネイティブダイアログに対応し、ブラウザープレビューモードも利用できます。

## 位置づけ

Okameinko は、アイデアを編集可能な音楽と効果音に変える第一歩に集中しています。より細かな音色設計、ミックス、マスタリングが必要になったら、MIDI やステムを書き出してお好みの DAW で続けられます。効果音生成は短くスタイライズされたゲーム内 UI one-shot 向けです。

## 技術スタック

- **デスクトップシェル**: Tauri 2、Rust stable（edition 2021）
- **フロントエンド**: React 19、TypeScript 5、Vite 8。試聴とレンダリングに Web Audio API、テストに Vitest
- **ドメイン層**: `crates/music-core`（純粋な Rust）— Music Project の型と検証、編集パッチ、音源マニフェストとインポート、外部音源のオフラインレンダリング（SF2/SF3 SoundFont、SFZ、WAV フォルダー）、内蔵シンセサイザーのプレビュー、保存/読み込み
- **Schema**: `schemas/` の Music Project と音源の JSON Schema
- **Godot アドオン**: GDScript、Godot 4.3+
- **ビルド**: npm + Cargo。Windows、macOS、Linux 向けの GitHub Actions ワークフロー

## プロジェクト構成

```text
src/                  React + TypeScript フロントエンド
  ai/                 AI provider、プロンプト、解析・フロー補助
  audio/              再生、スケジューリング、WAV / MIDI / アダプティブ / FMOD 書き出し
  editor/             ピアノロール、トラック、Inspector、編集操作
src-tauri/            Tauri 2 シェル：IPC コマンド、ネイティブダイアログ、ファイルシステム・認証情報アクセス
crates/music-core/    Rust ドメイン層：検証、レンダリング、音源、保存/読み込み
schemas/              Music Project と音源の JSON Schema
godot/                Godot 4.3+ アドオン、デモシーン、headless テスト
readme/               README の多言語版
.github/workflows/    CI ビルドワークフロー
```

## ビルドと実行

### 開発環境

- Node.js 22.12+（npm を使用）
- Rust stable（edition 2021）
- Tauri 2 のシステム依存関係:
  - **Windows**: WebView2 Runtime、Visual Studio Build Tools（C++ によるデスクトップ開発）、Rust
  - **macOS**: Xcode Command Line Tools、Rust
  - **Linux（Debian/Ubuntu 系）**: `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`libgtk-3-dev`、`libssl-dev`、`libxdo-dev`、`libdbus-1-dev`、`build-essential`。[Tauri の前提条件](https://v2.tauri.app/start/prerequisites/) を参照してください。

```sh
npm install
```

### 実行

```sh
npm run dev        # ブラウザープレビュー：ファイル選択で開き、ダウンロードで保存/書き出し。検証は利用不可
npm run tauri dev  # デスクトップアプリ：ネイティブの開く/保存/書き出しダイアログ + Rust 検証
```

### ビルド

```sh
npm ci
npm run tauri build   # 最初に npm run build（TypeScript チェック + Vite バンドル）を実行
```

出力先は `target/release/bundle/`（プラットフォーム別のサブディレクトリ）と、単体の実行ファイル `target/release/Okameinko`（Windows では `Okameinko.exe`）です。

#### CI ビルド

`.github/workflows/desktop-build.yml` が GitHub Actions 上で 3 プラットフォーム向けのインストーラーをビルドします:

1. リポジトリを GitHub にプッシュします。
2. **Actions** → **Desktop Build** → **Run workflow** を開きます。`v*` タグをプッシュしても同じビルドが自動的にトリガーされます。
3. 実行ページ下部から artifact をダウンロードします: `okameinko-windows-latest`、`okameinko-macos-latest`、`okameinko-ubuntu-22.04`。

フルビルドはパッケージ前に `cargo fmt --check`、`cargo test -p music-core`、`npm run test:web` を実行します。手動トリガーの軽量ワークフロー **Desktop Portable (Windows)** と **Desktop Portable (macOS)** は、すばやい確認用に `.exe` または `.app` のみを生成します。

#### プラットフォーム別ビルド

- **Windows**: Node.js 22.12+、Rust stable、Visual Studio Build Tools（C++ によるデスクトップ開発）、WebView2 Runtime をインストールし、`npm ci` と `npm run tauri build` を実行します。出力: `target/release/bundle/msi/*.msi`、`target/release/bundle/nsis/*.exe`。
- **macOS**: Xcode Command Line Tools と Rust stable をインストールし、`npm ci` と `npm run tauri build` を実行します。出力: `target/release/bundle/dmg/*.dmg`、`target/release/bundle/macos/*.app`。ビルドマシン自身のアーキテクチャ向けにビルドされます。
- **Linux**: 上記のシステムライブラリをインストールし、`npm ci` と `npm run tauri build` を実行します。出力: `target/release/bundle/appimage/*.AppImage`、`target/release/bundle/deb/*.deb`、`target/release/bundle/rpm/*.rpm`。

インストーラーは各プラットフォーム上でビルドしてください。WSL では Linux パッケージのみビルドできます。

## テスト

```sh
npm run test:web                  # Vitest フロントエンドテスト
npm run test:core                 # cargo test -p music-core
npm run build                     # tsc --noEmit + vite build
cargo check -p okameinko          # Tauri のシステム依存関係が必要
# Godot 4.3+ がインストールされている場合:
godot --headless --path godot --script res://tests/run_tests.gd
```

`cargo test -p music-core` は webkit/gtk に依存しません。`cargo check -p okameinko` にはデスクトップ向けのシステム開発ライブラリが必要です。
