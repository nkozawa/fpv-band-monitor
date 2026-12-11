// SPDX-License-Identifier: GPL-2.0-only
// Production WebAssembly SDR sweep engine for FPV 5.8GHz Band Monitor.
// Drives TP-LINK Archer T3U Plus (RTL8822BU) and other wifi-sdr adapters over WebUSB,
// computes Welch PSD + 2-hop min-stitching + 12-bit ADC saturation (clip permille) on a
// dedicated DSP thread, and delivers completed sweeps as Transferable Float32Arrays.
#include <emscripten.h>
#include <emscripten/threading.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <complex>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <limits>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "receiver.h"
#include "stream88xx.h"
#include "stream_cu.h"

using namespace wsdr;
using Clock = std::chrono::steady_clock;

namespace {

constexpr double kMHz = 1e6;
constexpr int kMaxBanksPerStep = 4; // 4 x 8192 samples per hop

void to_page_event(const std::string &json) {
  char *p = strdup(json.c_str());
  MAIN_THREAD_ASYNC_EM_ASM(
      {
        const s = UTF8ToString($0);
        _free($0);
        if (Module.onEvent)
          Module.onEvent(s);
      },
      p);
}

void to_page_sweep(uint32_t pass, double start_mhz, double bin_hz, const std::vector<float> &db,
                   double sweep_ms, double sweeps_per_s, double hop_dead_med_ms, int clip_permille,
                   int hops_done, int hops_total, int gapped) {
  const size_t n = db.size();
  auto *buf = static_cast<float *>(std::malloc(n * sizeof(float)));
  if (!buf) return;
  std::memcpy(buf, db.data(), n * sizeof(float));
  MAIN_THREAD_ASYNC_EM_ASM(
      {
        const ptr = $3;
        const n = $4;
        if (Module.onSweep) {
          const copy = new Float32Array(n);
          copy.set(Module.HEAPF32.subarray(ptr >> 2, (ptr >> 2) + n));
          _free(ptr);
          Module.onSweep({
            pass: $0,
            startMhz: $1,
            binHz: $2,
            db: copy,
            sweepMs: $5,
            sweepsPerS: $6,
            hopDeadMedMs: $7,
            clipPermille: $8,
            hops: $9,
            hopsTotal: $10,
            gapped: $11 !== 0,
          });
        } else {
          _free(ptr);
        }
      },
      pass, start_mhz, bin_hz, buf, static_cast<int>(n), sweep_ms, sweeps_per_s,
      hop_dead_med_ms, clip_permille, hops_done, hops_total, gapped);
}

std::string esc(std::string s) {
  for (char &c : s)
    if (c == '"' || c == '\\' || static_cast<unsigned char>(c) < 0x20)
      c = ' ';
  return s;
}

void fft_inplace(std::complex<float> *x, int n) {
  for (int i = 1, j = 0; i < n; i++) {
    int bit = n >> 1;
    for (; j & bit; bit >>= 1)
      j ^= bit;
    j ^= bit;
    if (i < j)
      std::swap(x[i], x[j]);
  }
  for (int len = 2; len <= n; len <<= 1) {
    const float a = -2.f * static_cast<float>(M_PI) / static_cast<float>(len);
    const std::complex<float> wlen(std::cos(a), std::sin(a));
    for (int i = 0; i < n; i += len) {
      std::complex<float> w(1.f, 0.f);
      const int half = len >> 1;
      for (int k = 0; k < half; k++) {
        const auto u = x[i + k];
        const auto v = x[i + k + half] * w;
        x[i + k] = u + v;
        x[i + k + half] = u - v;
        w *= wlen;
      }
    }
  }
}

struct SweepPlan {
  bool active = false;
  double start_mhz = 5670.0;
  double stop_mhz = 5835.0;
  int step_mhz = 15;
  int rate_sel = 1;       // 1 = BW40 (40 MS/s), 0 = BW80 Gapped (80 MS/s)
  double dwell_ms = 8.0;
  double usable_mhz = 17.0;
  double dc_khz = 500.0;
  int path_mode = 0;      // 0 = Path A, 1 = Path B, 2 = A+B power mean
  int nfft = 512;         // 78.125 kHz bins at 40 MS/s (512) and 80 MS/s (1024)
  double bin_hz = 78125.0;
  std::vector<double> los_mhz;
  int nbins = 0;
  double hz_low = 0.0;
};

SweepPlan build_plan(double start_mhz, double stop_mhz, int rate_sel, double dwell_ms, int path_mode) {
  SweepPlan p;
  p.active = true;
  p.start_mhz = std::floor(start_mhz);
  p.stop_mhz = std::ceil(stop_mhz);
  p.rate_sel = std::clamp(rate_sel, 0, 5);
  p.dwell_ms = std::max(2.0, dwell_ms);
  p.path_mode = std::clamp(path_mode, 0, 2);

  const double fs = Receiver::rate_of(p.rate_sel);
  // 78.125 kHz bin width (same grid as fpv-band-monitor-c5 fft mode)
  int target = std::clamp(static_cast<int>(std::lround(fs / 78125.0)), 64, 2048);
  int pow2 = 64;
  while (pow2 * 2 <= target) pow2 <<= 1;
  p.nfft = pow2;
  p.bin_hz = fs / static_cast<double>(p.nfft);

  if (p.rate_sel == 0) {
    // BW80 Gapped: usable +-34 MHz, 30 MHz step -> 2-hop overlap across span
    p.step_mhz = 30;
    p.usable_mhz = 34.0;
  } else if (p.rate_sel == 1) {
    // BW40: flat +-17 MHz, 15 MHz step -> 2-hop overlap across span
    p.step_mhz = 15;
    p.usable_mhz = 17.0;
  } else if (p.rate_sel == 2) {
    p.step_mhz = 10;
    p.usable_mhz = 9.0;
  } else {
    p.step_mhz = 5;
    p.usable_mhz = (fs / kMHz) * 0.4;
  }

  // Outer LOs sit half a step outside the span, snapped to the 5 MHz RF grid
  const int lo0 = static_cast<int>(std::floor((p.start_mhz - p.step_mhz * 0.5) / 5.0)) * 5;
  for (int f = lo0; f <= p.stop_mhz + p.step_mhz * 0.5 + 5.0; f += p.step_mhz) {
    p.los_mhz.push_back(static_cast<double>(f));
    if (f >= p.stop_mhz + p.step_mhz * 0.5) break;
  }
  p.hz_low = p.start_mhz * kMHz;
  p.nbins = std::max(1, static_cast<int>(std::lround((p.stop_mhz - p.start_mhz) * kMHz / p.bin_hz)));
  return p;
}

struct BankJob {
  std::vector<uint8_t> data;
  BankMeta meta;
  double arrival_ms = 0.0;
  double hop_dead_ms = -1.0;
};

struct HopAccum {
  std::vector<double> psd;
  int segments = 0;
  int banks = 0;
  uint64_t clip_samples = 0;
  uint64_t total_samples = 0;
  double centre_mhz = 0.0;
  double fs = 0.0;
  bool gapped = false;
};

class App {
public:
  App() : _cmd_thread([this] { cmd_loop(); }), _dsp_thread([this] { dsp_loop(); }) {}

  void cmd(std::string line) {
    {
      std::lock_guard<std::mutex> l(_cmd_m);
      _cmd_q.push_back(std::move(line));
    }
    _cmd_cv.notify_one();
  }

private:
  void cmd_loop() {
    for (;;) {
      std::string line;
      {
        std::unique_lock<std::mutex> l(_cmd_m);
        _cmd_cv.wait_for(l, std::chrono::milliseconds(500), [&] { return !_cmd_q.empty(); });
        if (!_cmd_q.empty()) {
          line = std::move(_cmd_q.front());
          _cmd_q.pop_front();
        }
      }
      if (!line.empty()) handle_cmd(line);
      emit_status();
    }
  }

  void handle_cmd(const std::string &line) {
    std::istringstream in(line);
    std::string op;
    in >> op;
    try {
      if (op == "open") {
        RxSettings s;
        s.rate_sel = 1;
        s.freq = 5780e6;
        s.wide = true;
        s.allow_gapped = true;
        double gain = 10.0;
        in >> gain;
        s.agc = gain < 0.0;
        if (!s.agc) s.gain_db = gain;
        open_device(s);
      } else if (op == "sweep") {
        double start_mhz = 5670.0, stop_mhz = 5835.0, dwell_ms = 8.0, gain = 10.0;
        int rate_sel = 1, path_mode = 0;
        in >> start_mhz >> stop_mhz >> rate_sel >> dwell_ms >> gain >> path_mode;
        start_sweep(start_mhz, stop_mhz, rate_sel, dwell_ms, gain, path_mode);
      } else if (op == "gain") {
        double gain = 10.0;
        in >> gain;
        if (_rx && _rx->is_open()) {
          RxSettings s = _rx->settings();
          s.agc = gain < 0.0;
          if (!s.agc) s.gain_db = gain;
          _rx->set(s);
        }
      } else if (op == "path") {
        int path_mode = 0;
        in >> path_mode;
        std::lock_guard<std::mutex> l(_dsp_m);
        _plan.path_mode = std::clamp(path_mode, 0, 2);
        _path_live.store(_plan.path_mode, std::memory_order_relaxed);
      } else if (op == "close") {
        close_device();
        to_page_event("{\"ev\":\"closed\"}");
      }
    } catch (const std::exception &e) {
      to_page_event(std::string("{\"ev\":\"error\",\"msg\":\"") + esc(e.what()) + "\"}");
    }
  }

  void open_device(const RxSettings &s) {
    close_device();
    const auto t0 = Clock::now();
    _rx = std::make_unique<Receiver>(std::make_shared<Logger>());
    uint16_t pid = 0;
    std::string err;
    for (const uint16_t p : {kPid8812bu, kPid8812cu, kPid8812eu}) {
      try {
        _rx->open(p, s);
        pid = p;
        break;
      } catch (const OpenError &e) {
        err = e.what();
        if (e.kind != OpenError::NotFound) throw;
      }
    }
    if (!pid) {
      _rx.reset();
      throw std::runtime_error("no adapter: " + err);
    }
    const double open_ms = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
    const RxCaps c = _rx->caps();
    _t0 = Clock::now();
    _last_status = _t0;
    _last_banks = 0;
    _sink_banks = 0;
    _sink_drops = 0;
    _sink_step_gen = UINT32_MAX;
    _sink_step_count = 0;
    _sink_last_step_ms = 0.0;

    char buf[512];
    std::snprintf(buf, sizeof buf,
                  "{\"ev\":\"open\",\"chip\":\"%s\",\"mac\":\"%s\",\"superspeed\":%d,"
                  "\"min_rate_sel\":%d,\"gapped_min_rate_sel\":%d,\"paths\":%d,"
                  "\"gain_max\":%.2f,\"gain_step\":%.2f,\"open_ms\":%.1f}",
                  esc(c.chip).c_str(), esc(c.mac).c_str(), c.superspeed ? 1 : 0,
                  c.min_rate_sel, c.gapped_min_rate_sel, c.paths,
                  c.gain_max, c.gain_step, open_ms);
    to_page_event(buf);

    _rx->start([this](const uint8_t *bank, size_t n, const BankMeta &m) { on_bank(bank, n, m); });
  }

  void start_sweep(double start_mhz, double stop_mhz, int rate_sel, double dwell_ms, double gain, int path_mode) {
    if (!_rx || !_rx->is_open()) throw std::runtime_error("adapter is not open");
    SweepPlan plan = build_plan(start_mhz, stop_mhz, rate_sel, dwell_ms, path_mode);
    _path_live.store(plan.path_mode, std::memory_order_relaxed);
    {
      std::lock_guard<std::mutex> l(_dsp_m);
      _plan = plan;
      _plan_epoch++;
      _dsp_q.clear();
    }
    _dsp_cv.notify_one();

    RxSettings s = _rx->settings();
    s.rate_sel = plan.rate_sel;
    s.wide = true;
    s.allow_gapped = true;
    s.agc = gain < 0.0;
    if (!s.agc) s.gain_db = gain;
    _rx->set(s);

    std::vector<double> centres;
    centres.reserve(plan.los_mhz.size());
    for (double f : plan.los_mhz) centres.push_back(f * kMHz);
    _rx->sweep(centres, plan.dwell_ms / 1000.0);

    std::string j = "{\"ev\":\"plan\",\"start_mhz\":" + std::to_string(plan.start_mhz) +
                    ",\"stop_mhz\":" + std::to_string(plan.stop_mhz) +
                    ",\"step_mhz\":" + std::to_string(plan.step_mhz) +
                    ",\"rate_sel\":" + std::to_string(plan.rate_sel) +
                    ",\"dwell_ms\":" + std::to_string(plan.dwell_ms) +
                    ",\"bin_hz\":" + std::to_string(plan.bin_hz) +
                    ",\"nbins\":" + std::to_string(plan.nbins) +
                    ",\"los\":[";
    for (size_t i = 0; i < plan.los_mhz.size(); i++) {
      if (i) j += ",";
      j += std::to_string(static_cast<int>(plan.los_mhz[i]));
    }
    j += "]}";
    to_page_event(j);
  }

  void close_device() {
    if (_rx) {
      _rx->close();
      _rx.reset();
    }
    {
      std::lock_guard<std::mutex> l(_dsp_m);
      _plan.active = false;
      _plan_epoch++;
      _dsp_q.clear();
    }
  }

  void on_bank(const uint8_t *bank, size_t n, const BankMeta &m) {
    _sink_banks++;
    const double now_ms = std::chrono::duration<double, std::milli>(Clock::now() - _t0).count();
    if (m.stale || m.step < 0) return;

    double hop_dead = -1.0;
    if (m.gen != _sink_step_gen) {
      if (_sink_step_gen != UINT32_MAX && _sink_last_step_ms > 0.0) {
        hop_dead = now_ms - _sink_last_step_ms;
      }
      _sink_step_gen = m.gen;
      _sink_step_count = 0;
    }
    _sink_last_step_ms = now_ms;
    if (_sink_step_count >= kMaxBanksPerStep) return;
    _sink_step_count++;

    BankJob job;
    job.meta = m;
    job.arrival_ms = now_ms;
    job.hop_dead_ms = hop_dead;
    job.data.assign(bank, bank + n);
    {
      std::lock_guard<std::mutex> l(_dsp_m);
      if (_dsp_q.size() >= 64) {
        _dsp_q.pop_front();
        _sink_drops++;
      }
      _dsp_q.push_back(std::move(job));
    }
    _dsp_cv.notify_one();
  }

  void dsp_loop() {
    uint64_t seen_epoch = 0;
    SweepPlan plan;

    std::vector<float> win;
    double win_norm = 1.0;
    int win_n = 0;
    std::vector<std::complex<float>> fft_buf;

    uint32_t cur_pass = UINT32_MAX;
    double pass_start_ms = 0.0;
    double last_pass_emit_ms = 0.0;
    std::vector<HopAccum> hops;
    std::vector<double> hop_deads_ms;

    auto ensure_win = [&](int nfft) {
      if (win_n == nfft) return;
      win_n = nfft;
      win.resize(nfft);
      double sum = 0.0;
      for (int i = 0; i < nfft; i++) {
        win[i] = 0.5f - 0.5f * std::cos(2.f * static_cast<float>(M_PI) * i / static_cast<float>(nfft));
        sum += win[i];
      }
      win_norm = sum * sum;
      fft_buf.resize(nfft);
    };

    auto process_bank_welch = [&](const BankJob &job, int nfft, int path_mode,
                                  std::vector<double> &psd_acc, int &seg_acc,
                                  uint64_t &clip_acc, uint64_t &tot_acc) {
      ensure_win(nfft);
      if (static_cast<int>(psd_acc.size()) != nfft) psd_acc.assign(nfft, 0.0);
      const int ns = static_cast<int>(job.data.size() / 8);
      if (ns < nfft) return;
      const uint8_t *raw = job.data.data();
      const bool cu = job.meta.cu;

      auto run_path = [&](int which) {
        std::vector<std::complex<float>> iq(ns);
        constexpr float inv = 1.0f / 2048.0f;
        for (int i = 0; i < ns; i++) {
          uint64_t w;
          std::memcpy(&w, raw + 8 * i, 8);
          const int16_t re = which == 0 ? la_i(w) : path_b_i(w, cu);
          const int16_t im = which == 0 ? la_q(w) : path_b_q(w, cu);
          if (std::abs(re) >= 2040 || std::abs(im) >= 2040) clip_acc++;
          iq[i] = std::complex<float>(re * inv, im * inv);
        }
        tot_acc += ns;
        const int stride = nfft / 2;
        for (int off = 0; off + nfft <= ns; off += stride) {
          std::complex<float> mean(0.f, 0.f);
          for (int k = 0; k < nfft; k++) mean += iq[off + k];
          mean /= static_cast<float>(nfft);
          for (int k = 0; k < nfft; k++) fft_buf[k] = (iq[off + k] - mean) * win[k];
          fft_inplace(fft_buf.data(), nfft);
          const int half = nfft >> 1;
          for (int k = 0; k < nfft; k++) {
            const auto v = fft_buf[(k + half) & (nfft - 1)];
            psd_acc[k] += static_cast<double>(v.real()) * v.real() + static_cast<double>(v.imag()) * v.imag();
          }
          seg_acc++;
        }
      };

      if (path_mode == 0) run_path(0);
      else if (path_mode == 1) run_path(1);
      else {
        run_path(0);
        run_path(1);
      }
    };

    auto emit_sweep = [&](uint32_t pass_num, double now_ms) {
      if (hops.empty()) return;
      int covered_hops = 0;
      int any_gapped = 0;
      uint64_t worst_clip_pm = 0;
      for (const auto &h : hops) {
        if (h.segments > 0) covered_hops++;
        if (h.gapped) any_gapped = 1;
        if (h.total_samples > 0) {
          const uint64_t pm = h.clip_samples * 1000 / h.total_samples;
          if (pm > worst_clip_pm) worst_clip_pm = pm;
        }
      }
      if (covered_hops == 0) return;

      std::vector<float> out(plan.nbins, std::numeric_limits<float>::quiet_NaN());
      const double dc_hz = plan.dc_khz * 1e3;
      const double usable_hz = plan.usable_mhz * kMHz;

      for (size_t hi = 0; hi < hops.size(); hi++) {
        const auto &h = hops[hi];
        if (h.segments == 0) continue;
        const double lo_hz = h.centre_mhz * kMHz;
        const double hop_bin_hz = h.fs / static_cast<double>(plan.nfft);
        const double denom = static_cast<double>(h.segments) * win_norm;
        const int half = plan.nfft / 2;

        for (int k = 0; k < plan.nbins; k++) {
          const double f_hz = plan.hz_low + (k + 0.5) * plan.bin_hz;
          const double off = f_hz - lo_hz;
          const double aoff = std::abs(off);
          if (aoff > usable_hz || aoff < dc_hz) continue;
          const int src = static_cast<int>(std::lround(off / hop_bin_hz)) + half;
          if (src < 0 || src >= plan.nfft) continue;
          const double pwr = std::max(h.psd[src] / denom, 1e-15);
          const float db = static_cast<float>(10.0 * std::log10(pwr));
          if (std::isnan(out[k]) || db < out[k]) out[k] = db;
        }
      }

      double dead_med = 0.0;
      if (!hop_deads_ms.empty()) {
        std::vector<double> d = hop_deads_ms;
        std::sort(d.begin(), d.end());
        dead_med = d[d.size() / 2];
      }
      const double sweep_ms = last_pass_emit_ms > 0.0 ? (now_ms - last_pass_emit_ms) : (now_ms - pass_start_ms);
      last_pass_emit_ms = now_ms;
      const double sweeps_per_s = sweep_ms > 1.0 ? 1000.0 / sweep_ms : 0.0;

      to_page_sweep(pass_num, plan.start_mhz, plan.bin_hz, out, sweep_ms, sweeps_per_s, dead_med,
                    static_cast<int>(worst_clip_pm), covered_hops, static_cast<int>(hops.size()), any_gapped);
    };

    for (;;) {
      BankJob job;
      bool reset = false;
      bool has_job = false;
      {
        std::unique_lock<std::mutex> l(_dsp_m);
        _dsp_cv.wait(l, [&] { return !_dsp_q.empty() || _plan_epoch != seen_epoch; });
        if (_plan_epoch != seen_epoch) {
          seen_epoch = _plan_epoch;
          plan = _plan;
          reset = true;
        }
        if (!_dsp_q.empty()) {
          job = std::move(_dsp_q.front());
          _dsp_q.pop_front();
          has_job = true;
        }
      }

      if (reset) {
        cur_pass = UINT32_MAX;
        pass_start_ms = 0.0;
        last_pass_emit_ms = 0.0;
        hops.assign(plan.los_mhz.size(), HopAccum{});
        hop_deads_ms.clear();
      }
      if (!has_job) continue;

      if (!plan.active || job.meta.step < 0 || static_cast<size_t>(job.meta.step) >= hops.size())
        continue;

      if (pass_start_ms == 0.0) pass_start_ms = job.arrival_ms;
      if (job.hop_dead_ms >= 0.0 && job.hop_dead_ms < 5000.0) {
        hop_deads_ms.push_back(job.hop_dead_ms);
      }

      if (cur_pass != UINT32_MAX && job.meta.pass != cur_pass) {
        emit_sweep(cur_pass, job.arrival_ms);
        hops.assign(plan.los_mhz.size(), HopAccum{});
        hop_deads_ms.clear();
        pass_start_ms = job.arrival_ms;
      }
      cur_pass = job.meta.pass;

      auto &h = hops[job.meta.step];
      h.centre_mhz = job.meta.centre_hz / kMHz;
      h.fs = job.meta.fs;
      h.gapped = job.meta.gapped;
      h.banks++;
      const int pm = _path_live.load(std::memory_order_relaxed);
      process_bank_welch(job, plan.nfft, pm, h.psd, h.segments, h.clip_samples, h.total_samples);
    }
  }

  void emit_status() {
    if (!_rx || !_rx->is_open()) return;
    const auto now = Clock::now();
    if (now - _last_status < std::chrono::seconds(1)) return;
    const double dt = std::chrono::duration<double>(now - _last_status).count();
    _last_status = now;
    const RxStatus r = _rx->status();
    const uint64_t banks = _sink_banks.load();
    const double msps = (banks - _last_banks) * Stream8822b::kBankSamples / dt / 1e6;
    _last_banks = banks;

    char buf[512];
    std::snprintf(buf, sizeof buf,
                  "{\"ev\":\"status\",\"state\":\"%s\",\"banks\":%llu,\"msps\":%.2f,"
                  "\"restarts\":%llu,\"drops\":%llu,\"stale\":%llu,\"dsp_drops\":%llu,"
                  "\"fs\":%.0f,\"centre\":%.0f,\"width\":%d,\"gapped\":%d,"
                  "\"step\":%d,\"pass\":%u,\"gave_up\":\"%s\",\"error\":\"",
                  rx_state_name(r.state), static_cast<unsigned long long>(banks), msps,
                  static_cast<unsigned long long>(r.restarts),
                  static_cast<unsigned long long>(r.drops),
                  static_cast<unsigned long long>(r.stale),
                  static_cast<unsigned long long>(_sink_drops.load()),
                  r.fs, r.centre_hz, r.width, r.gapped ? 1 : 0,
                  r.step, r.pass, rx_gave_up_name(r.gave_up));
    to_page_event(buf + esc(r.error) + "\"}");
  }

  std::mutex _cmd_m;
  std::condition_variable _cmd_cv;
  std::deque<std::string> _cmd_q;
  std::unique_ptr<Receiver> _rx;

  std::mutex _dsp_m;
  std::condition_variable _dsp_cv;
  std::deque<BankJob> _dsp_q;
  SweepPlan _plan;
  uint64_t _plan_epoch = 0;
  std::atomic<int> _path_live{0};

  Clock::time_point _t0{}, _last_status{};
  std::atomic<uint64_t> _sink_banks{0}, _sink_drops{0};
  uint64_t _last_banks = 0;
  uint32_t _sink_step_gen = UINT32_MAX;
  int _sink_step_count = 0;
  double _sink_last_step_ms = 0.0;

  std::thread _cmd_thread;
  std::thread _dsp_thread;
};

App *g_app = nullptr;

} // namespace

extern "C" {
EMSCRIPTEN_KEEPALIVE void wsdr_init() {
  if (!g_app) g_app = new App();
}
EMSCRIPTEN_KEEPALIVE void wsdr_cmd(const char *line) {
  if (g_app && line) g_app->cmd(line);
}
}
