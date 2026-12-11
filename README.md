# FPV Band Monitor (WebUSB / Archer T3U Plus)

**TP-LINK Archer T3U Plus (RTL8822BU)** などの Realtek 88x2 USB Wi-Fi アダプタをブラウザ（Chrome / Edge）から **WebUSB + WebAssembly** で直接制御し、5.8GHz アナログ FPV（FM-ATV）の映像チャンネルを監視するマルチプラットフォーム対応バンドモニタ（PWA / オフライン対応）。

[zubon2003/fpv-band-monitor-c5](https://github.com/zubon2003/fpv-band-monitor-c5) の解析・表示仕様をベースに、[snokvist/wifi-sdr](https://github.com/snokvist/wifi-sdr) および [gilankpam/kepyur](https://github.com/gilankpam/kepyur) の WebUSB + WASM SDR 技術を用いて構築しています。

## 主な機能

- **リアルタイム スペクトラム + ウォーターフォール**（9 MHz / 17 MHz 帯域幅シェード、ホップ LO 点線、実測中心線、マウスホバー周波数・最寄り FPV チャンネル表示）
- **実測中心周波数 & ずれ表示**（2 パス電力重み付き重心、青 ≤ 0.5 MHz / 黄 < 1.0 MHz / 赤 ≥ 1.0 MHz、-3 dB / -20 dB 占有帯域幅、SNR 判定）
- **グループ切替 & スパン選択**（`4CH` / `4CH2` / `4CH3` / `3CH`、カードクリックで単一 CH 掃引、`FULL` 5630–5960 MHz 全域、`FULL+L` Lowband 込み 5345–5960 MHz）
- **受信機制御**: `BW40`（40 MS/s フラット推奨） / `BW80`（80 MS/s Gapped 高速・RTL8812BU 系専用）、デュアルアンテナ `A / B / A+B`、固定ゲイン `0–49 dB`（既定 `10 dB`）または AGC（`-1`）、12-bit ADC 飽和（**SAT %**）警告
- **シミュレータ (`Sim`)・CSV 記録・オフライン PWA**（Service Worker による COOP/COEP 付与＋アセットキャッシュ）

## 対応ブラウザ・アダプター

- **対応ブラウザ**: **Chrome / Edge**（Safari・Firefox は WebUSB 非対応）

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

- **macOS**: 設定不要（挿して Chrome / Edge から `USB Connect…` を押すだけ）
- **Windows (10 / 11)**: 初回のみ [Zadig](https://zadig.akeo.ie/) でドライバを `WinUSB` に置換（アプリ内 `Setup Guide` 参照）
- **Linux**: `rtw88_8822bu` をアンロード／ブラックリスト化し、udev ルールを追加（アプリ内 `Setup Guide` 参照）

## ビルド・起動方法

### 1. WASM エンジンのビルド（Docker）

```bash
./scripts/build-wasm.sh
```

`docker/Dockerfile.wasm`（`emscripten/emsdk:4.0.12` + `binutils-mipsel-linux-gnu`）上で `libusb`・`devourer`・`wsdrcore`・`band_monitor_web.wasm` をビルドし、`web/public/wasm/` へ配置します。

### 2. Web アプリのテスト・ビルド・ローカル起動

```bash
cd web
npm install
npm test
npm run build
npm run preview   # http://localhost:8080/ (COOP/COEP ヘッダ付き)
```

## GitHub Pages での公開

[.github/workflows/pages.yml](.github/workflows/pages.yml) により、`main` ブランチへのプッシュで WASM ビルド・テスト・GitHub Pages への自動デプロイが実行されます。リポジトリの **Settings → Pages → Build and deployment → Source** を **`GitHub Actions`** に設定してください。

## ドキュメント

- 事前調査・Phase 0 実機検証レポート: [docs/investigation_report.md](docs/investigation_report.md)

## ライセンス

**GPL-2.0-only**（`snokvist/wifi-sdr` および `OpenIPC/devourer` に準拠）。解析ロジックおよび UI 仕様は MIT ライセンスの `zubon2003/fpv-band-monitor-c5` を参考に移植しています。
