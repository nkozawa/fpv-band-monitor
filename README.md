# FPV Band Monitor (WebUSB / Archer T3U Plus)

**English** | **[日本語](#日本語)**

> **Live Web App (Chrome / Edge):** **https://nkozawa.github.io/fpv-band-monitor/**
> Plug in a supported USB Wi-Fi adapter (such as TP-LINK Archer T3U Plus), open the link above in Chrome or Edge, and click **USB Connect…** — no installation required (supports offline PWA caching for field use).

---

## English

A cross-platform 5.8 GHz analog FPV (FM-ATV) spectrum and waterfall band monitor that runs directly in a browser (**WebUSB + WebAssembly**), turning cheap Realtek 88x2 USB Wi-Fi adapters into raw-IQ receivers.

Built on the analysis and UI design of [zubon2003/fpv-band-monitor-c5](https://github.com/zubon2003/fpv-band-monitor-c5), powered by the WebUSB + WASM SDR stack from [snokvist/wifi-sdr](https://github.com/snokvist/wifi-sdr) and [gilankpam/kepyur](https://github.com/gilankpam/kepyur).

### Open the Web App

- **URL:** **https://nkozawa.github.io/fpv-band-monitor/**
- **Browser:** **Google Chrome** or **Microsoft Edge** (Safari and Firefox do not support WebUSB)
- **Offline / PWA:** On first visit the Service Worker enables cross-origin isolation (one automatic reload) and caches all assets for offline field use. You can also install it as an app from the browser address bar.
- **No hardware?** Click **Sim** in the toolbar to try the built-in FM-ATV simulator.

### Features

- **Real-time Spectrum & Waterfall**: 9 MHz / 17 MHz bandwidth shades, hop LO markers, measured centre lines, and interactive frequency crosshair with nearest FPV channel readout (all 48 channels).
- **Measured Centre Frequency & Deviation**: Two-pass power-weighted centroid with colour-coded deviation cards (blue ≤ 0.5 MHz, yellow < 1.0 MHz, red ≥ 1.0 MHz), -3 dB / -20 dB bandwidths, and SNR detection.
- **Groups & Wide Spans**: `4CH` (`E2,E1,F3,F5`), `4CH2`, `4CH3`, `3CH`, single-channel zoom (click any card), **`FULL`** (5630–5960 MHz covering A/B/E/F/R bands), and **`FULL+L`** (5345–5960 MHz including Lowband L1–L8).
- **Receiver Controls**: `BW40` (40 MS/s flat, recommended) / `BW80` (80 MS/s Gapped, faster, RTL8812BU only), dual-antenna path selection (`A / B / A+B`), fixed gain `0–49 dB` (default `10 dB`) or chip AGC (`-1`), and 12-bit ADC saturation (**SAT %**) warning.
- **Utilities**: Pause, Peak Hold, Clear, CSV recording, built-in simulator (`Sim`), and in-app driver setup guide.

### Supported USB Adapters

| Status | Chipset | Example Adapters | USB ID | Max Rate / Bandwidth | Notes |
|---|---|---|---|---|---|
| **Tested (Recommended)** | RTL8822B (8812BU) | **TP-Link Archer T3U Plus** (V1) | `2357:0138` | USB 3: 40 MS/s cont. / 80 MS/s gapped<br>USB 2: 40 & 80 MS/s gapped | Verified on macOS Chrome (this project) & `kepyur` |
| **Tested (Recommended)** | RTL8822B (8812BU) | **TP-Link Archer T4U v3** | `2357:0115` | Same as above | Verified in `kepyur` (same chip) |
| **Tested (Recommended)** | RTL8822B (8812BU) | **TP-Link Archer T3U** | `2357:012d` | Same as above | Verified in `wifi-sdr` / `kepyur` (same chip) |
| **Supported** | RTL8822B (8812BU) | Generic RTL8812BU adapters | `0bda:b812` | Same as above | Reference adapter in `wifi-sdr` |
| **Experimental (WebUSB untested)** | RTL8822C (8812CU) | RTL8812CU adapters | `0bda:c812` | USB 2 only (gapped up to 40 MS/s) | `BW40` only (`BW80` auto-disabled) |
| **Experimental (WebUSB untested)** | RTL8822E (8812EU) | RTL8812EU adapters | `0bda:a81a` | USB 2 only (gapped up to 40 MS/s) | 5 GHz only, `BW40` only |

- **Not supported:** **RTL8812AU (`0bda:8812`) / RTL8821AU** (no Logic Analyzer block / non-MIPS CPU), **MT7612U** (no raw-IQ path), and hardware revisions using a different chipset (always check the USB ID).

### OS Driver Setup

- **macOS**: Nothing to set up. Plug in the adapter and click **USB Connect…**.
- **Windows (10 / 11)**: Replace the Wi-Fi driver once with **WinUSB** using [Zadig](https://zadig.akeo.ie/) (see the in-app **Setup Guide**).
- **Linux**: Unload/blacklist `rtw88_8822bu` and add a udev rule granting user access to the USB ID (see the in-app **Setup Guide**).

### Building Locally

```bash
# 1. Initialize submodules
git submodule update --init third_party/wifi-sdr
git -C third_party/wifi-sdr submodule update --init external/devourer external/libusb

# 2. Build WebAssembly engine (requires Docker)
./scripts/build-wasm.sh

# 3. Test, build, and preview the web app (Node.js 20+)
cd web
npm install
npm test
npm run build
npm run preview   # http://localhost:8080/ (with COOP/COEP headers)
```

### License

**GPL-2.0-only** (see [LICENSE](LICENSE)), matching `snokvist/wifi-sdr` and `OpenIPC/devourer`. Spectrum analysis and UI concepts are ported from the MIT-licensed `zubon2003/fpv-band-monitor-c5`.

---

## 日本語

> **Web アプリを開く（Chrome / Edge）:** **https://nkozawa.github.io/fpv-band-monitor/**
> TP-LINK Archer T3U Plus などの対応 USB Wi-Fi アダプターを挿し、Chrome または Edge で上記 URL を開いて **USB Connect…** を押すだけで使えます（インストール不要・オフライン PWA 対応）。

**TP-LINK Archer T3U Plus (RTL8822BU)** などの Realtek 88x2 USB Wi-Fi アダプターをブラウザから **WebUSB + WebAssembly** で直接制御し、5.8GHz アナログ FPV（FM-ATV）の映像チャンネルを監視するマルチプラットフォーム対応バンドモニタです。

[zubon2003/fpv-band-monitor-c5](https://github.com/zubon2003/fpv-band-monitor-c5) の解析・表示仕様をベースに、[snokvist/wifi-sdr](https://github.com/snokvist/wifi-sdr) および [gilankpam/kepyur](https://github.com/gilankpam/kepyur) の WebUSB + WASM SDR 技術を用いて構築しています。

### Web アプリの使い方

- **URL:** **https://nkozawa.github.io/fpv-band-monitor/**
- **対応ブラウザ:** **Google Chrome** または **Microsoft Edge**（Safari・Firefox は WebUSB 非対応）
- **オフライン / PWA 対応:** 初回アクセス時に Service Worker が COOP/COEP ヘッダ付与を有効化するため自動で 1 回リロードされ、全ファイルがキャッシュされます。2 回目以降はフィールドでもオフライン起動でき、アドレスバーからアプリとしてインストールも可能です。
- **実機なしでの確認:** ツールバーの **Sim** ボタンで内蔵 FM-ATV シミュレータを動かせます。

### 主な機能

- **リアルタイム スペクトラム + ウォーターフォール**: 9 MHz / 17 MHz 帯域幅シェード、ホップ LO 点線、実測中心線、マウスホバーによる周波数・最寄り FPV チャンネル名（全 48ch 照合）のリアルタイム表示。
- **実測中心周波数 & ずれ表示**: 2 パス電力重み付き重心による計測（青 ≤ 0.5 MHz / 黄 < 1.0 MHz / 赤 ≥ 1.0 MHz）、-3 dB / -20 dB 占有帯域幅、SNR 判定。
- **グループ切替 & 広帯域スパン**: `4CH`（`E2,E1,F3,F5`） / `4CH2` / `4CH3` / `3CH`、カードクリックによる単一 CH ズーム掃引、**`FULL`**（5630–5960 MHz：A/B/E/F/R バンド全域）、**`FULL+L`**（5345–5960 MHz：Lowband L1–L8 含む全域）。
- **受信機制御**: `BW40`（40 MS/s フラット推奨） / `BW80`（80 MS/s Gapped 高速・RTL8812BU 系専用）、デュアルアンテナ `A / B / A+B` 切替、固定ゲイン `0–49 dB`（既定 `10 dB`）または AGC（`-1`）、12-bit ADC 飽和（**SAT %**）警告。
- **その他**: Pause、Peak Hold、Clear、CSV 記録、内蔵シミュレータ（`Sim`）、OS 別ドライバ設定ガイド（`Setup Guide`）。

### 対応 USB アダプター

| 区分 | チップ系統 | 製品例 | USB ID | 最大レート・帯域 | 備考 |
|---|---|---|---|---|---|
| **動作確認済み（推奨）** | RTL8822B (8812BU) | **TP-Link Archer T3U Plus** (V1) | `2357:0138` | USB 3: 40 MS/s 連続 / 80 MS/s Gapped<br>USB 2: 40 & 80 MS/s Gapped | 本プロジェクト（macOS Chrome）および `kepyur` で実機確認済み |
| **動作確認済み（推奨）** | RTL8822B (8812BU) | **TP-Link Archer T4U v3** | `2357:0115` | 同上 | `kepyur` テスト機（T3U Plus と同一チップ） |
| **動作確認済み（推奨）** | RTL8822B (8812BU) | **TP-Link Archer T3U**（無印） | `2357:012d` | 同上 | `wifi-sdr` / `kepyur` で確認済み（同一チップ） |
| **対応（動作見込み高）** | RTL8822B (8812BU) | Realtek 標準 ID の RTL8812BU 各社製品 | `0bda:b812` | 同上 | `wifi-sdr` の基準ベンチ機 |
| **実験的対応（WebUSB 未検証）** | RTL8822C (8812CU) | RTL8812CU 搭載機 | `0bda:c812` | USB 2 のみ（Gapped 最大 40 MS/s） | `BW40` のみ対応（`BW80` は自動で無効化） |
| **実験的対応（WebUSB 未検証）** | RTL8822E (8812EU) | RTL8812EU 搭載機 | `0bda:a81a` | USB 2 のみ（Gapped 最大 40 MS/s） | 5GHz 専用、`BW40` のみ対応 |

- **非対応アダプター**:
  - **RTL8812AU (`0bda:8812`) / RTL8821AU**: Logic Analyzer ブロックが無く内蔵 CPU も MIPS ではないため物理的に非対応。
  - **MT7612U**: 生 I/Q 出力パスが無いため非対応。
  - **ハードウェアリビジョン違い**: TP-Link 製品は同型番でもリビジョン（V2 等）でチップが変更されることがあるため、USB ID が上表と一致する個体が必要です。

### OS 別ドライバ設定

- **macOS**: 設定不要（挿して Chrome / Edge から **USB Connect…** を押すだけ）。
- **Windows (10 / 11)**: 初回のみ [Zadig](https://zadig.akeo.ie/) でドライバを `WinUSB` に置換（アプリ内 **Setup Guide** 参照）。
- **Linux**: `rtw88_8822bu` をアンロード／ブラックリスト化し、udev ルールを追加（アプリ内 **Setup Guide** 参照）。

### ローカルでのビルド・起動方法

```bash
# 1. サブモジュールの取得
git submodule update --init third_party/wifi-sdr
git -C third_party/wifi-sdr submodule update --init external/devourer external/libusb

# 2. WASM エンジンのビルド（Docker が必要）
./scripts/build-wasm.sh

# 3. Web アプリのテスト・ビルド・ローカル配信（Node.js 20+）
cd web
npm install
npm test
npm run build
npm run preview   # http://localhost:8080/ (COOP/COEP ヘッダ付き)
```

### GitHub Pages での公開

[.github/workflows/pages.yml](.github/workflows/pages.yml) により、`main` ブランチへのプッシュで WASM ビルド・テスト・GitHub Pages への自動デプロイが実行されます。リポジトリの **Settings → Pages → Build and deployment → Source** を **`GitHub Actions`** に設定してください。

### ドキュメント・ライセンス

- 事前調査・Phase 0 実機検証レポート: [docs/investigation_report.md](docs/investigation_report.md)
- ライセンス: **GPL-2.0-only**（[LICENSE](LICENSE) — `snokvist/wifi-sdr` および `OpenIPC/devourer` に準拠。解析ロジック・UI 仕様は MIT ライセンスの `zubon2003/fpv-band-monitor-c5` を参考に移植）
