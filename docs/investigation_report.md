# 事前調査レポート：TP-LINK Archer T3U Plus で 5.8GHz FPV VTX バンドモニタを実現する

## 1. 総合結論

**結論：TP-LINK Archer T3U Plus は 5.8GHz FPV バンドモニタの入力デバイスとして十分に利用可能であり、さらに「WebUSB + WebAssembly による単独 Web アプリ化」も実現可能かつマルチプラットフォーム要件に最も適合する。**

- **TP-LINK Archer T3U Plus**（Hardware V1 / USB ID `2357:0138` / Realtek **RTL8822BU**）は、`snokvist/wifi-sdr` および `gilankpam/kepyur` の双方で**実機動作確認済み**の対応デバイスであり、5.8 GHz FPV バンド全域（A / B / E / F / R / L バンド）の生 I/Q（12-bit ADC）データを取得できる。
- `wifi-sdr/web` および `kepyur/web` の実装から、**`wsdrcore` + `devourer` + `libusb 1.0.29 (Emscripten WebUSB backend)` がそのまま WebAssembly として Chrome / Edge 上で動作すること**、および `wsdr_bulkin.js` に Archer T3U Plus (`2357:0138`) がすでに組み込まれていることを確認した。
- **macOS 優先＋マルチプラットフォーム（Windows / Linux / Android Chrome）** という要件に対して、WebUSB 単独アプリ（PWA オフライン対応）は、**OS 別バイナリ配布・Python 環境構築を一切不要にできる**点で最も優れたアプローチとなる。

---

## 2. 実機・開発環境の確認結果（macOS）

対象マシン（macOS / Apple Silicon `AppleT8132USBXHCI`）での確認結果：

- **USB 実機接続**: `ioreg -p IOUSB` にて `USB3 Gen2 Hub@02200000` 配下に **`802.11ac NIC@02220000`** として認識されていることを確認（**SuperSpeed / USB 3 接続状態**）。
- **WebUSB 認識状態**: `802.11ac NIC` 配下に `Google Chrome (AppleUSBHostDeviceUserClient)` が存在しており、macOS 上の Chrome からドライバ追加なしで WebUSB アクセス可能な状態であることを確認。
- **ローカルビルドツール**: `node`, `npm`, `cmake`, `clang`, `python3`, `docker`, `brew` が利用可能。WASM ビルドに必要な `emsdk 4.0.12`・`ninja`・`binutils-mipsel-linux-gnu` は未導入だが、**Docker コンテナまたは GitHub Actions (Linux)** を使えば即座に再現性の高いビルド環境を構築できる（macOS ローカルに `emsdk 4.0.12` + `ninja` を入れて事前アセンブル済み MIPS ヘッダを使う構成も可能）。

---

## 3. ハードウェア・RF 仕様の適合性評価

### 3.1 I/Q 取得の仕組み (`wifi-sdr` / RTL8822BU)

- **チップセット / USB ID**: TP-LINK Archer T3U Plus は **RTL8822BU**（Jaguar2 世代、`0bda:b812` の OEM エイリアス `2357:0138`）。
- **データ取得パス**: ベースバンド内蔵の Logic Analyzer (LA) タップにより、12-bit ADC サンプルを TX-FIFO 内 128 KiB リングバッファ（64 KiB × 2 バンク、1 バンク = **8192 サンプル**）へ書き込み、内蔵 MIPS16e2 CPU 上に RAM ロードした小型プログラムから USB Bulk-IN (C2H) 経由でホストへ転送する。フラッシュや efuse は一切書き換えず**完全に非破壊**（電源断で通常のアダプタに戻る）。

### 3.2 ESP32-C5 (`fpv-band-monitor-c5`) との詳細比較

| 項目 | ESP32-C5 (`fpv-band-monitor-c5`) | Archer T3U Plus (`wifi-sdr` / RTL8822BU) | 評価 |
|---|---|---|---|
| **対応周波数範囲** | 5 GHz 帯（約 4790〜5990 MHz、1 MHz 刻み） | 5 GHz 帯 **ch 16〜233（5080〜6165 MHz）**、5 MHz グリッド（BW40: 5090〜6155 / BW80: 5110〜6135 MHz） | **◎ 完全対応**（FPV 全バンド 5362〜5945 MHz＋マージン余裕。UNII-2 間の ch 65〜99 = Lowband も `devourer` 修正済みで受信可） |
| **ADC 解像度** | 10-bit I/Q (`CAP20`) | **12-bit I/Q**（1 ワード 64-bit に Path A/B 両方格納） | **◎ 上位互換**（ダイナミックレンジ拡大） |
| **サンプリングレート / 有効帯域** | 80 MS/s スナップショット（有効 ±28 MHz、±30 MHz で ±1 dB 以内） | ・**40 MS/s (BW40)**: 連続(USB3) / Gapped(USB2)、有効 **±17〜18 MHz** フラット<br>・**80 MS/s (BW80)**: **Gapped 専用**（USB3/USB2 両対応）、有効 **±37〜38 MHz (-6 dB)** ※±2.5 dB リップルあり | **○ 実用十分**（精度重視なら BW40、広帯域高速掃引なら補正付き BW80 Gapped） |
| **1 ホップあたりサンプル数** | 既定 8192 サンプル（102.4 µs @ 80 MS/s） | 1 バンク固定 **8192 サンプル**（204.8 µs @ 40 MS/s、102.4 µs @ 80 MS/s） | **◎ 一致**（Welch PSD / 1024-pt FFT に最適） |
| **4CH 掃引速度 (5670–5835 MHz, 165 MHz 幅)** | ・`iq`（PC FFT）: **約 1.4 sweeps/s**<br>・`fft`（LCD あり）: **約 2.96 sweeps/s**<br>・`fft`（No LCD）: **約 6.3 sweeps/s** | ・**BW40**（15 MHz ステップ、12–13 ホップ、FastRetune ~21 ms/hop）: **ネイティブ約 3.0〜3.5 sweeps/s**（WebUSB 実測要確認、目安 2〜3 sweeps/s）<br>・**BW80 Gapped**（25–30 MHz ステップ、7–8 ホップ）: **約 3〜5 sweeps/s**<br>・単一 CH Span（±15 MHz）: **BW40 なら 1〜2 ホップ（超高速・連続可）**<br>・※将来 Live hop (5.2 ms/hop) 実装時は **10+ sweeps/s** も視野 | **◎ 実用十分〜高速** |
| **5 GHz 帯のセンターノッチ / DC スパイク** | DC スパイク＋I/Q イメージあり → 2 ホップ重複 `min` 合成＋±500 kHz カットで除去 | センターディップは 2.4 GHz 帯固有。**5 GHz 帯は ±0.5 dB 以内でフラット**（DC スパイクのみ） | **◎ 相性良好**（既存の 2 ホップ `min` 合成がそのまま効く） |
| **周波数精度（水晶誤差 / CFO）** | ESP32-C5 ボード水晶依存 | 実測 **約 15 ppm**（5.8 GHz で約 ±87 kHz ≒ ±0.09 MHz） | **○ 十分**（目標 ±0.1 MHz に収まる。ppm 補正設定で更に改善可） |
| **ゲイン制御** | 内部テーブル番号（0〜80 程度、-1 = AGC） | 固定ゲイン（OFDM CCA オフ＋IGI ピン留め: **0〜約 49.4 dB / 0.95 dB 刻み**）またはチップ AGC | **◎ 良好**（連続モードでは無停止ライブゲイン変更可） |
| **ADC 飽和 (SAT) 検知** | 液晶版ファームの `FPV STATE?` (`clip`) | 12-bit I/Q (`-2048..2047`) を直接処理するため WASM 側でクリップ率計算可 | **◎ 実装容易** |
| **アンテナ系統** | 1 系統 | **2 系統（Path A + Path B 同時取得、追加 USB 帯域ゼロ）** | **◎ 大きな付加価値**（ダイバーシティ電力平均 / 最大値でフェージング耐性向上） |
| **WiFi check 機能** | 液晶版ファーム `FPV WIFI`（ch 100–177 ビーコン受動受信） | LA raw-IQ モード単体では非対応。ただし **`devourer` の通常モニターモード**で 802.11 ビーコン受信自体は技術的に可能 | **△ 段階実装**（初期は非対応、将来 `devourer` 経由で実装可） |

---

## 4. WebUSB 単独アプリ化の技術詳細と設計案

### 4.1 なぜ WebUSB 単独アプリ化が実現可能か（先行実装の裏付け）

`wifi-sdr/web` および `kepyur/web` により、WebUSB 版の難所はすべて解決済みである：

1. **WebAssembly + WebUSB 制御層 (`wifi-sdr/web`)**:
   - Emscripten (`-fwasm-exceptions -pthread -sJSPI -msimd128`) で `wsdrcore` + `devourer` + `libusb 1.0.29` (Emscripten WebUSB backend) を単一 WASM モジュールへコンパイル可能。
   - **高速 Bulk-IN リーダー (`wsdr_bulkin.js` / `src/bulkin_js.h`)**: libusb 経由の Bulk-IN ではなく、JavaScript 側から `device.transferIn(4, slotBytes)` を最大 512 深度で非同期投入し、WASM ヒープ上のリングバッファへ直接コピー＋`Atomics.notify` で通知する仕組みが確立済み（Chrome で 40 MS/s 連続時のドロップ率 0.04%、20 MS/s 以下はドロップ 0%、USB 2 Gapped モードも動作確認済み）。
   - `ADAPTERS` テーブルに TP-LINK Archer T3U Plus (`[0x2357, 0x0138]`) が登録済み。
2. **静的ホスティング & オフライン PWA (`kepyur/web`)**:
   - WASM スレッド (`SharedArrayBuffer`) には COOP / COEP レスポンスヘッダが必須だが、GitHub Pages 等ではカスタムヘッダを送れない。
   - `kepyur/web/app/public/sw.js`（`coi-serviceworker` 方式）が Service Worker で COOP/COEP ヘッダを自動付与し、同時に全アセットをキャッシュするため、**GitHub Pages で配信でき、フィールドでオフライン起動＋PWA インストールが可能**。
3. **OS 別ドライバセットアップの明確さ (`kepyur/web/app/src/DriverGuide.svelte`)**:
   - **macOS**: **設定不要**（Chrome / Edge で開いて Connect するだけ）。
   - **Windows**: 初回のみ [Zadig](https://zadig.akeo.ie/) でドライバを `WinUSB` に差し替え（アプリ内にガイド画面を搭載可能）。
   - **Linux**: `rtw88_8822bu` のアンロード/ブラックリスト化＋udev ルール 1 行。

### 4.2 推奨アーキテクチャ（WebUSB 単独 FPV バンドモニタ）

```mermaid
flowchart LR
    HW["TP-LINK Archer T3U Plus<br/>RTL8822BU (2357:0138)"]
    subgraph WORKER["Web Worker (WASM + WebUSB エンジン / GPL-2.0-only)"]
        BULK["wsdr_bulkin.js<br/>(WebUSB transferIn リング)"]
        LIBUSB["libusb 1.0.29<br/>(Emscripten WebUSB + JSPI)"]
        WSDR["wifi-sdr wsdrcore<br/>(Receiver::sweep / FastRetune / Gapped)"]
        DSP["WASM DSP (C++)<br/>12-bit アンパック + 1024-pt Welch FFT<br/>+ 2ホップ min 合成 + SAT クリップ率"]
        BULK --> WSDR
        LIBUSB --> WSDR
        WSDR --> DSP
    end
    subgraph UI["Main Thread (SPA / PWA — Canvas / WebGL)"]
        ANA["解析エンジン (fpv-band-monitor-c5 移植)<br/>SpectrumAverager / 重心中心周波数 / SNR / BW"]
        PLOT["スペクトラム + ウォーターフォール描画<br/>(Canvas 2D / 帯域幅 9・17 MHz マーク)"]
        CARDS["チャンネルカード (4CH/4CH2/4CH3/3CH)<br/>ずれ表示・Span 切替・Gain・SAT・Sim・CSV"]
        GUIDE["DriverGuide (Windows Zadig / Linux udev)"]
        ANA --> PLOT
        ANA --> CARDS
    end
    HW <-->|"WebUSB (Chrome / Edge)"| BULK
    HW <-->|"Control Transfer"| LIBUSB
    DSP -->|"postMessage (Transferable Float32Array)<br/>完成済み 1 掃引スペクトラム + SAT"| ANA
```

### 4.3 `fpv-band-monitor-c5` の全機能再現マッピング

`fpv-band-monitor-c5` の解析・UI ロジックは非常にコンパクト（`analysis.py` 284 行、`channels.py` 89 行）であり、TypeScript / JavaScript へ忠実に移植可能：

- **解析機能 (`analysis.py` 相当)**:
  - 線形電力時間平均 (`SpectrumAverager`, 既定 3000 ms)
  - 中央値ノイズフロア推定 + SNR 判定（既定 18 dB、6 dB 以上で WEAK）
  - 2 パス電力重み付き重心による実測中心周波数（±7.5 MHz マスク、精度 ~0.1 MHz）＋ EMA 平滑化 (`Smoother`, α = 0.3)
  - -3 dB / -20 dB 占有帯域幅の線形補間計測
- **UI 機能 (`gui.py` 相当)**:
  - スペクトラムグラフ（瞬時 / 平均 / Peak hold）＋ 9 MHz / 17 MHz 帯域幅シェード＋ホップ LO 点線
  - ウォーターフォール（Canvas 2D `ImageData` による 60 fps 描画、viridis LUT、時間軸）
  - グループ切替 (`4CH`, `4CH2`, `4CH3`, `3CH`)、チャンネルカード（ずれ色分け・クリックで単一 CH Span 掃引）
  - Gain スライダー（0〜49 dB / 0.95 dB ステップ、または AGC）、SAT % 警告バッジ、Path A / B / A+B 切替
  - シミュレータモード（ハードウェア無しで UI / 解析をテスト可能）、CSV エクスポート、OS 別接続ガイド
- **将来拡張（ボーナス）**:
  - Chrome / Edge は **WebSerial API** も備えているため、将来同じ Web アプリに ESP32-C5 (`FPV` プロトコル) バックエンドを追加すれば、**Archer T3U Plus (WebUSB) と ESP32-C5 (WebSerial) の両対応 Web アプリ**に発展させることも可能。

---

## 5. 方式比較（WebUSB 単独 vs Python 連携案）

| 観点 | WebUSB 単独アプリ（採用方針） | C++ ブリッジ + `fpv-band-monitor-c5` (Python) | SoapySDR + Python |
|---|---|---|---|
| **macOS での手軽さ** | **◎ 最高**（ドライバ設定ゼロ、インストール不要、URL を開くだけ） | ○ バイナリ＋Python `.venv` 必要 | △ SoapySDR 導入が煩雑 |
| **マルチプラットフォーム配布** | **◎ 最高**（1 つの静的サイト/PWA で macOS / Windows / Linux / Android Chrome 対応） | △ OS × アーキテクチャごとに C++ バイナリビルド・配布が必要 | × 環境構築コスト大 |
| **オフライン運用** | **◎ 可能**（Service Worker + PWA キャッシュでフィールド利用可） | ◎ ローカル実行 | ◎ ローカル実行 |
| **対応ブラウザ制約** | △ **Chrome / Edge のみ**（Safari / Firefox は WebUSB 非対応） | ◎ ブラウザ不要 | ◎ ブラウザ不要 |
| **ライセンス整理** | **◎ シンプル**（プロジェクト全体を **GPL-2.0-only** として公開可能。MIT コードの参照移植は GPL-2.0 と互換） | ○ プロセス境界で MIT / GPL-2.0 分離 | ○ プラグイン分離 |
| **掃引性能・最適化** | **○ 十分〜高速**（`Receiver::sweep()` + WASM SIMD。WebUSB の `releaseInterface/claimInterface` オーバーヘッド実測が鍵） | ◎ 最速（ネイティブ libusb） | △ 遅い・USB 2 制約大 |

---

## 6. 技術的リスク・制約事項と対策（WebUSB 版固有を含む）

1. **WebUSB でのホップ（リチューン）オーバーヘッド**
   - WebUSB API には進行中の `transferIn` をキャンセルする機能が無いため、`wsdr_bulkin.js` はストリーム停止ごとに `releaseInterface(0)` → `claimInterface(0)` で強制中断する。
   - 通常の `Receiver::sweep()` で毎ホップ停止・再開始を行うと、ネイティブの 21 ms よりデッドタイムが増える可能性がある。
   - **対策**:
     1. まず Phase 0 で接続中の実機＋macOS Chrome で `Receiver::sweep()` の実測ステップ時間（BW40 / BW80 Gapped）を計測する。
     2. もし 1 ホップあたりの停止・再開コストが大きい場合は、`wifi-sdr/FINDINGS.md` で検証済みの **Live hop（ストリーム無停止でレジスタ書換：~5.2–7.8 ms/hop）** を導入すれば `releaseInterface/claimInterface` を一切呼ばずに超高速掃引が可能になる。
2. **対応ブラウザの制約**
   - WebUSB は Chromium 系（Chrome / Edge / Brave 等）のみ対応。Safari / Firefox では動作しない。
   - **対策**: 非対応ブラウザで開いた場合は明確な案内（Chrome / Edge 推奨）とシミュレータモードの起動導線を表示する。
3. **macOS / Windows コールドプラグ時の USB 2 / USB 3 状態**
   - Archer T3U Plus は電源投入直後 USB 2 で列挙される場合がある。現在の接続環境（macOS）ではすでに USB 3 Gen2 Hub 配下で認識されているが、USB 2 接続環境でも使えることが重要。
   - **対策**: `RxSettings::allow_gapped = true` を常に有効にしておき、USB 3 時は 40 MS/s 連続（または 80 MS/s Gapped）、USB 2 時は自動的に **40 MS/s / 80 MS/s Gapped モード**（約 580〜610 banks/s）で動作するフォールバック設計にする。
4. **BW80 のパスバンドリップル (±2.5 dB)**
   - 80 MS/s Gapped (BW80 DFIR) には 12 MHz 周期の ±2.5 dB リップルが存在する。
   - **対策**: デフォルトはフラットな **BW40（40 MS/s、有効 ±17 MHz、15 MHz ステップ、5 MHz グリッド整列）** とする。
5. **Emscripten バージョン固定と MIPS16e2 アセンブラ依存**
   - `libusb 1.0.29` の Emscripten バックエンドは **emsdk 4.0.12** が必須（新しい libc++ ではビルド失敗）。また `stream8822b.S` のアセンブルに `mipsel-linux-gnu-as` が必要。
   - **対策**: Docker ビルドスクリプト（`ubuntu` + `emsdk 4.0.12` + `binutils-mipsel-linux-gnu`）および GitHub Actions ワークフローを用意し、どの開発環境からでも 1 コマンドでビルドできるようにする。
6. **ライセンス（GPL-2.0-only）**
   - `wifi-sdr` および `OpenIPC/devourer` を WASM へリンクするため、本プロジェクトのライセンスは **GPL-2.0-only** とする（`kepyur` と同一。`fpv-band-monitor-c5` の MIT ライセンスは GPL-2.0 と互換）。
7. **初期オープン時間（約 2〜5 秒）**
   - `Receiver::open()` はファームロードとキャリブレーションに 2〜5 秒かかる。
   - **対策**: グループ切替や Span 変更時にデバイスを閉じず、オープン済みセッションのまま `sweep()` リストだけ動的に差し替える。

---

## 7. 今後の開発・検証ロードマップ

1. **Phase 0：macOS Chrome + 実機での WebUSB 疎通・掃引ベンチマーク（最優先）**
   - Docker（`emsdk 4.0.12` + `binutils-mipsel-linux-gnu`）で `wifi-sdr` の WASM ビルド環境を立ち上げ、まずは最小 WASM（`wsdr::Receiver` + `sweep()`）をビルド。
   - 接続中の Archer T3U Plus 実機＋macOS Chrome でオープン・5.8 GHz 帯（5670–5835 MHz）掃引・ホップ時間・USB 3 動作を確認。
2. **Phase 1：WASM 掃引エンジン (`band_monitor_wasm`) の実装**
   - C++/WASM 内で `Receiver::sweep()`（BW40, 15 MHz ステップ, 5 MHz グリッド, 1024-pt Welch FFT, 2 ホップ `min` 合成, 12-bit SAT クリップ率, Path A/B 選択）を実行し、完成済みスペクトラム配列を Worker から送信。
3. **Phase 2：Web アプリ UI・解析エンジンの構築**
   - `fpv-band-monitor-c5` の `analysis.py` / `channels.py` を TypeScript へ移植（単体テスト付き）。
   - スペクトラム・ウォーターフォール・グループ切替・チャンネルカード・Gain/SAT・シミュレータ・CSV 出力・DriverGuide（Windows Zadig / Linux udev）を実装。
4. **Phase 3：PWA オフライン対応 & マルチプラットフォーム検証**
   - `sw.js`（COOP/COEP + オフラインキャッシュ）と GitHub Pages デプロイを整備。
   - macOS / Windows (Zadig) / Linux で動作確認。必要に応じて Live hop 高速化や `devourer` モニターモードによる `WiFi check` を検討。

---

## 8. Phase 0 実機検証結果（2026-12-12）

macOS（Apple Silicon）+ Chrome 158 + **TP-LINK Archer T3U Plus**（`2357:0138`, `RTL8822B`, MAC `18:69:45:31:34:e0`）で [phase0/index.html](../phase0/index.html) / [wasm/phase0_web.cpp](../wasm/phase0_web.cpp) による実機検証を実施し、以下を確認した：

- **接続・認識**: ドライバ追加なしで WebUSB オープン成功（所要 **2.23 秒**）。**USB 3 (`superspeed: 1`)**、連続 40 MS/s (`min_rate_sel: 1`)、Gapped 80 MS/s (`gapped_min_rate_sel: 0`)、2 アンテナ (`paths: 2`)、ゲイン範囲 `0..49.4 dB` (`0.95 dB` ステップ)。
- **実機 VTX 受信（F3 5780 MHz + F5 5820 MHz 同時送信）**:
  - **BW40（40 MS/s, 15 MHz ステップ）**: F3 と F5 のみが際立つ非常にクリーンなスペクトラムを確認。
  - **BW80 Gapped（80 MS/s, 30 MHz ステップ）**: Gain 25 dB では近距離 2 波によるフロントエンド歪み（IMD3）および折り返しが目立ったが、**Gain 10 dB** へ下げることで落ち着いた良好な波形になることを確認。→ **本番アプリの既定ゲインは `10〜15 dB` 付近が適正**。
- **掃引ベンチマーク（通常 `Receiver::sweep()`）**:
  - BW80 Gapped（7 ホップ, dwell 10 ms）: **1.05〜1.09 sweeps/s**（1 掃引 917〜953 ms、ホップデッドタイム中央値 **122 ms**、最大 132 ms）。
  - 単一周波数連続（Single F3, 40 MS/s）: エラー・ドロップなしで滑らかに描画。
- **Phase 1 への設計フィードバック**:
  1. 本番デフォルトの掃引モードはフラットな **BW40（40 MS/s）**＋**BW80 Gapped（高速広帯域）** を切替可能とし、既定ゲインを **10 dB** に設定する。
  2. 通常 `Receiver::sweep()` は WebUSB 上で ~122 ms/hop の再起動コストがあるため、Phase 1/2 のアプリ本体を構築した上で、さらに掃引速度を引き上げたい場合は `Stream8822b` の `tab_words` による **Live hop**（ストリーム無停止ホップ）を導入する。

