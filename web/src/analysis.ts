// SPDX-License-Identifier: GPL-2.0-only
// Spectrum analysis, frequency grid, averaging, and deviation display helpers
// (ported from fpv-band-monitor-c5/analysis.py, sweep.py, gui.py).

import type { Channel } from './channels';

export const HZ = 1e6;

export class FrequencyGrid {
  readonly startHz: number;
  readonly binHz: number;
  readonly n: number;
  readonly freqsMhz: Float64Array;

  constructor(startMhz: number, stopMhz: number, binHz: number) {
    this.startHz = startMhz * HZ;
    this.binHz = binHz;
    this.n = Math.max(1, Math.round(((stopMhz - startMhz) * HZ) / this.binHz));
    this.freqsMhz = new Float64Array(this.n);
    for (let k = 0; k < this.n; k++) {
      this.freqsMhz[k] = (this.startHz + (k + 0.5) * this.binHz) / HZ;
    }
  }

  get startMhz(): number {
    return this.startHz / HZ;
  }

  get stopMhz(): number {
    return (this.startHz + this.n * this.binHz) / HZ;
  }

  indexOf(freqMhz: number): number {
    return Math.round((freqMhz * HZ - this.startHz) / this.binHz - 0.5);
  }

  window(centreMhz: number, halfwidthMhz: number): [number, number] {
    const lo = Math.max(0, this.indexOf(centreMhz - halfwidthMhz));
    const hi = Math.min(this.n, this.indexOf(centreMhz + halfwidthMhz) + 1);
    return [lo, hi];
  }
}

export class SweepAccumulator {
  readonly grid: FrequencyGrid;
  readonly powers: Float32Array;
  private sweeps = 0;

  constructor(grid: FrequencyGrid) {
    this.grid = grid;
    this.powers = new Float32Array(grid.n);
    this.powers.fill(NaN);
  }

  paint(hzLow: number, binWidth: number, powers: ArrayLike<number>): void {
    const start = this.grid.startHz;
    const gbin = this.grid.binHz;
    const hzHigh = hzLow + powers.length * binWidth;
    let k0 = Math.ceil((hzLow - start) / gbin - 0.5);
    let k1 = Math.floor((hzHigh - start) / gbin - 0.5);
    k0 = Math.max(k0, 0);
    k1 = Math.min(k1, this.grid.n - 1);
    for (let k = k0; k <= k1; k++) {
      const centre = start + (k + 0.5) * gbin;
      let src = Math.round((centre - hzLow) / binWidth - 0.5);
      if (src < 0) src = 0;
      else if (src >= powers.length) src = powers.length - 1;
      this.powers[k] = powers[src];
    }
  }

  flush(tSec: number): { t: number; powers: Float32Array; sweepIndex: number } {
    this.sweeps++;
    return { t: tSec, powers: this.powers.slice(), sweepIndex: this.sweeps };
  }
}

export interface Measurement {
  readonly name: string;
  readonly nominalMhz: number;
  readonly present: boolean;
  readonly centreMhz: number | null;
  readonly offsetMhz: number | null;
  readonly peakMhz: number | null;
  readonly peakDbm: number;
  readonly floorDbm: number;
  readonly snrDb: number;
  readonly bwDb3Mhz: number | null;
  readonly bwDb20Mhz: number | null;
  readonly reason: string;
}

export function noiseFloor(powers: ArrayLike<number>): number {
  const finite: number[] = [];
  for (let i = 0; i < powers.length; i++) {
    const v = powers[i];
    if (Number.isFinite(v)) finite.push(v);
  }
  if (finite.length === 0) return NaN;
  finite.sort((a, b) => a - b);
  const mid = finite.length >> 1;
  return finite.length % 2 === 1 ? finite[mid] : 0.5 * (finite[mid - 1] + finite[mid]);
}

function contiguousRun(powers: ArrayLike<number>, start: number, end: number, peakI: number, threshold: number): [number, number] {
  let lo = peakI;
  while (lo - 1 >= start && Number.isFinite(powers[lo - 1]) && powers[lo - 1] >= threshold) lo--;
  let hi = peakI;
  while (hi + 1 < end && Number.isFinite(powers[hi + 1]) && powers[hi + 1] >= threshold) hi++;
  return [lo, hi];
}

function edgeInterp(powers: ArrayLike<number>, start: number, end: number, inside: number, outside: number, threshold: number): number {
  if (outside < start || outside >= end || !Number.isFinite(powers[outside])) return 0;
  const pIn = powers[inside];
  const pOut = powers[outside];
  if (pIn <= pOut) return 0;
  const frac = (pIn - threshold) / (pIn - pOut);
  return Math.min(1, Math.max(0, frac));
}

function bandwidth(powers: ArrayLike<number>, freqs: Float64Array, start: number, end: number, peakI: number, peak: number, dropDb: number): number | null {
  if (end - start <= 1) return null;
  const binMhz = freqs[start + 1] - freqs[start];
  if (binMhz <= 0) return null;
  const threshold = peak - dropDb;
  const [lo, hi] = contiguousRun(powers, start, end, peakI, threshold);
  const left = edgeInterp(powers, start, end, lo, lo - 1, threshold);
  const right = edgeInterp(powers, start, end, hi, hi + 1, threshold);
  return (hi - lo + left + right) * binMhz;
}

function windowCentroid(
  powers: ArrayLike<number>,
  freqs: Float64Array,
  centreMhz: number,
  halfMhz: number,
  floorDbm: number,
  noiseMarginDb: number,
): number | null {
  const fLo = centreMhz - halfMhz;
  const fHi = centreMhz + halfMhz;
  const minP = floorDbm + noiseMarginDb;
  const floorLin = 10 ** (floorDbm / 10);
  let wSum = 0;
  let wfSum = 0;
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    if (f <= fLo || f >= fHi) continue;
    const p = powers[i];
    if (!Number.isFinite(p) || p <= minP) continue;
    const w = Math.max(10 ** (p / 10) - floorLin, 0);
    wSum += w;
    wfSum += f * w;
  }
  return wSum > 0 ? wfSum / wSum : null;
}

export interface MeasureOptions {
  searchMhz?: number;
  minSnrDb?: number;
  noiseMarginDb?: number;
  floorDbm?: number;
  minBwMhz?: number;
  centroidHalfMhz?: number;
}

export function measureChannel(
  powers: ArrayLike<number>,
  grid: FrequencyGrid,
  ch: Channel,
  opts: MeasureOptions = {},
): Measurement {
  const searchMhz = opts.searchMhz ?? 8.0;
  const minSnrDb = opts.minSnrDb ?? 18.0;
  const noiseMarginDb = opts.noiseMarginDb ?? 3.0;
  const minBwMhz = opts.minBwMhz ?? 0.0;
  const centroidHalfMhz = opts.centroidHalfMhz ?? 7.5;
  const floor = opts.floorDbm ?? noiseFloor(powers);

  const [lo, hi] = grid.window(ch.freqMhz, searchMhz);
  let peakI = -1;
  let peak = -Infinity;
  for (let i = lo; i < hi; i++) {
    const v = powers[i];
    if (Number.isFinite(v) && v > peak) {
      peak = v;
      peakI = i;
    }
  }
  if (peakI < 0) {
    return {
      name: ch.name,
      nominalMhz: ch.freqMhz,
      present: false,
      centreMhz: null,
      offsetMhz: null,
      peakMhz: null,
      peakDbm: NaN,
      floorDbm: floor,
      snrDb: NaN,
      bwDb3Mhz: null,
      bwDb20Mhz: null,
      reason: 'no data in this window',
    };
  }

  const peakFreq = grid.freqsMhz[peakI];
  const snr = peak - floor;
  if (!Number.isFinite(snr) || snr < minSnrDb) {
    return {
      name: ch.name,
      nominalMhz: ch.freqMhz,
      present: false,
      centreMhz: null,
      offsetMhz: null,
      peakMhz: peakFreq,
      peakDbm: peak,
      floorDbm: floor,
      snrDb: snr,
      bwDb3Mhz: null,
      bwDb20Mhz: null,
      reason: `SNR ${snr.toFixed(1)} < ${minSnrDb.toFixed(0)} dB`,
    };
  }

  const bw3 = bandwidth(powers, grid.freqsMhz, lo, hi, peakI, peak, 3.0);
  if (minBwMhz > 0 && (bw3 === null || bw3 < minBwMhz)) {
    return {
      name: ch.name,
      nominalMhz: ch.freqMhz,
      present: false,
      centreMhz: null,
      offsetMhz: null,
      peakMhz: peakFreq,
      peakDbm: peak,
      floorDbm: floor,
      snrDb: snr,
      bwDb3Mhz: bw3,
      bwDb20Mhz: null,
      reason: `-3 dB width ${bw3 === null ? 'n/a' : bw3.toFixed(1)} < ${minBwMhz.toFixed(1)} MHz`,
    };
  }

  // Two-pass power-weighted centroid: re-centre once so an off-frequency VTX isn't dragged back.
  const half = Math.min(centroidHalfMhz, searchMhz);
  let centre = windowCentroid(powers, grid.freqsMhz, ch.freqMhz, searchMhz, floor, noiseMarginDb);
  if (centre !== null) {
    centre = Math.min(Math.max(centre, ch.freqMhz - searchMhz), ch.freqMhz + searchMhz);
    const refined = windowCentroid(powers, grid.freqsMhz, centre, half, floor, noiseMarginDb);
    if (refined !== null) centre = refined;
  }
  if (centre === null) centre = peakFreq;

  return {
    name: ch.name,
    nominalMhz: ch.freqMhz,
    present: true,
    centreMhz: centre,
    offsetMhz: centre - ch.freqMhz,
    peakMhz: peakFreq,
    peakDbm: peak,
    floorDbm: floor,
    snrDb: snr,
    bwDb3Mhz: bw3,
    bwDb20Mhz: bandwidth(powers, grid.freqsMhz, lo, hi, peakI, peak, 20.0),
    reason: '',
  };
}

export function measureAll(
  powers: ArrayLike<number>,
  grid: FrequencyGrid,
  channels: readonly Channel[],
  opts: MeasureOptions = {},
): Measurement[] {
  const floor = opts.floorDbm ?? noiseFloor(powers);
  return channels.map((ch) => measureChannel(powers, grid, ch, { ...opts, floorDbm: floor }));
}

export function autoSearchHalfwidth(channels: readonly Channel[], requested: number): number {
  if (channels.length < 2) return requested;
  const freqs = channels.map((c) => c.freqMhz).sort((a, b) => a - b);
  let minGap = Infinity;
  for (let i = 1; i < freqs.length; i++) {
    const gap = freqs[i] - freqs[i - 1];
    if (gap < minGap) minGap = gap;
  }
  return Math.min(requested, Math.max(1.0, minGap / 2.0));
}

export class SpectrumAverager {
  windowS: number;
  mode: 'mean' | 'max';
  private readonly maxFrames: number;
  private buf: Array<{ t: number; lin: Float64Array }> = [];

  constructor(windowS = 3.0, maxFrames = 400, mode: 'mean' | 'max' = 'mean') {
    this.windowS = windowS;
    this.maxFrames = maxFrames;
    this.mode = mode;
  }

  add(tSec: number, powersDb: Float32Array): Float32Array {
    if (this.windowS <= 0) return powersDb;
    const n = powersDb.length;
    const lin = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const v = powersDb[i];
      lin[i] = Number.isFinite(v) ? 10 ** (v / 10) : NaN;
    }
    this.buf.push({ t: tSec, lin });
    while (this.buf.length > this.maxFrames) this.buf.shift();
    while (this.buf.length > 1 && tSec - this.buf[0].t > this.windowS) this.buf.shift();
    if (this.buf.length === 1) return powersDb;

    const out = new Float32Array(n);
    if (this.mode === 'max') {
      for (let i = 0; i < n; i++) {
        let best = -Infinity;
        for (let b = 0; b < this.buf.length; b++) {
          const v = this.buf[b].lin[i];
          if (Number.isFinite(v) && v > best) best = v;
        }
        out[i] = Number.isFinite(best) ? 10 * Math.log10(Math.max(best, 1e-20)) : NaN;
      }
      return out;
    }

    for (let i = 0; i < n; i++) {
      let sum = 0;
      let count = 0;
      for (let b = 0; b < this.buf.length; b++) {
        const v = this.buf[b].lin[i];
        if (Number.isFinite(v)) {
          sum += v;
          count++;
        }
      }
      out[i] = count > 0 ? 10 * Math.log10(Math.max(sum / count, 1e-20)) : NaN;
    }
    return out;
  }

  reset(): void {
    this.buf = [];
  }

  get nFrames(): number {
    return this.buf.length;
  }
}

export class Smoother {
  alpha: number;
  private values = new Map<string, number>();

  constructor(alpha = 0.3) {
    this.alpha = alpha;
  }

  update(m: Measurement): number | null {
    if (m.present && m.centreMhz !== null) {
      const prev = this.values.get(m.name);
      const next = prev === undefined ? m.centreMhz : prev + this.alpha * (m.centreMhz - prev);
      this.values.set(m.name, next);
      return next;
    }
    return this.values.get(m.name) ?? null;
  }

  value(name: string): number | null {
    return this.values.get(name) ?? null;
  }

  reset(): void {
    this.values.clear();
  }
}

export const DEV_OK_COLOR = '#4aa8ff';
export const DEV_WARN_COLOR = '#ffd23f';
export const DEV_BAD_COLOR = '#ff5f56';
export const DEV_IDLE_COLOR = '#5a5a68';

export function deviationColor(offsetMhz: number | null, okMhz = 0.5, warnMhz = 1.0): string {
  if (offsetMhz === null) return DEV_IDLE_COLOR;
  const d = Math.abs(offsetMhz);
  if (d <= okMhz) return DEV_OK_COLOR;
  if (d < warnMhz) return DEV_WARN_COLOR;
  return DEV_BAD_COLOR;
}

export function formatDeviation(offsetMhz: number): string {
  const sign = offsetMhz >= 0 ? '+' : '';
  return `${sign}${offsetMhz.toFixed(2)} MHz`;
}
