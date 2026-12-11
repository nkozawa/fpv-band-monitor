// SPDX-License-Identifier: GPL-2.0-only
// High-FPS Canvas 2D Spectrum + Waterfall renderer matching fpv-band-monitor-c5.

import { BANDS, nearestChannels, type Channel } from './channels';
import type { FrequencyGrid, Measurement } from './analysis';

// Viridis-like 256-entry RGB lookup table (dark navy -> teal -> yellow -> cream)
function buildLut(): Uint8ClampedArray {
  const stops: Array<[number, [number, number, number]]> = [
    [0.0, [10, 10, 28]],
    [0.25, [32, 48, 122]],
    [0.5, [28, 134, 142]],
    [0.75, [142, 206, 74]],
    [0.92, [246, 224, 52]],
    [1.0, [255, 255, 232]],
  ];
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s = 0;
    while (s + 1 < stops.length - 1 && t > stops[s + 1][0]) s++;
    const [t0, c0] = stops[s];
    const [t1, c1] = stops[s + 1];
    const a = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
    lut[i * 3] = Math.round(c0[0] + (c1[0] - c0[0]) * a);
    lut[i * 3 + 1] = Math.round(c0[1] + (c1[1] - c0[1]) * a);
    lut[i * 3 + 2] = Math.round(c0[2] + (c1[2] - c0[2]) * a);
  }
  return lut;
}

const LUT = buildLut();

export interface PlotConfig {
  bwMarksMhz: readonly number[];
  showHops: boolean;
  showPeakHold: boolean;
  yAuto: boolean;
  yMin: number;
  yMax: number;
  wfAuto: boolean;
  wfMin: number;
  wfMax: number;
}

export class SpectrumWaterfallView {
  private readonly specCanvas: HTMLCanvasElement;
  private readonly wfCanvas: HTMLCanvasElement;
  private readonly wfRows: number;
  private wfData: Float32Array;
  private wfCols = 0;
  private wfHead = 0;
  private wfFilled = 0;
  private offscreen: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D;
  private imgData: ImageData | null = null;
  private yRange: [number, number] = [-95, -25];
  private wfRange: [number, number] = [-95, -35];
  private sweepPeriodS = 0.8;
  private hoverMhz: number | null = null;

  constructor(specCanvas: HTMLCanvasElement, wfCanvas: HTMLCanvasElement, wfRows = 260) {
    this.specCanvas = specCanvas;
    this.wfCanvas = wfCanvas;
    this.wfRows = wfRows;
    this.wfData = new Float32Array(0);
    this.offscreen = document.createElement('canvas');
    const ctx = this.offscreen.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.offCtx = ctx;
  }

  resetGrid(cols: number): void {
    this.wfCols = Math.max(1, cols);
    this.wfData = new Float32Array(this.wfRows * this.wfCols);
    this.wfData.fill(-140);
    this.wfHead = 0;
    this.wfFilled = 0;
    this.offscreen.width = this.wfCols;
    this.offscreen.height = this.wfRows;
    this.imgData = this.offCtx.createImageData(this.wfCols, this.wfRows);
  }

  clearWaterfall(): void {
    this.wfData.fill(-140);
    this.wfHead = 0;
    this.wfFilled = 0;
  }

  setHoverMhz(mhz: number | null): void {
    this.hoverMhz = mhz;
  }

  clientXToMhz(canvas: HTMLCanvasElement, clientX: number, grid: FrequencyGrid): number | null {
    const rect = canvas.getBoundingClientRect();
    const padL = 50;
    const padR = 14;
    const pw = Math.max(1, rect.width - padL - padR);
    const rel = (clientX - rect.left - padL) / pw;
    if (rel < 0 || rel > 1) return null;
    return grid.startMhz + rel * (grid.stopMhz - grid.startMhz);
  }

  pushWaterfallRow(powers: Float32Array, sweepPeriodS: number): void {
    if (powers.length !== this.wfCols) this.resetGrid(powers.length);
    if (Number.isFinite(sweepPeriodS) && sweepPeriodS > 0.02 && sweepPeriodS < 30) {
      this.sweepPeriodS = this.sweepPeriodS * 0.7 + sweepPeriodS * 0.3;
    }
    this.wfHead = (this.wfHead - 1 + this.wfRows) % this.wfRows;
    const base = this.wfHead * this.wfCols;
    for (let i = 0; i < this.wfCols; i++) {
      const v = powers[i];
      this.wfData[base + i] = Number.isFinite(v) ? v : -140;
    }
    if (this.wfFilled < this.wfRows) this.wfFilled++;
  }

  render(
    grid: FrequencyGrid,
    instant: Float32Array | null,
    averaged: Float32Array | null,
    peakHold: Float32Array | null,
    channels: readonly Channel[],
    colors: readonly string[],
    measurements: readonly Measurement[],
    hopLos: readonly number[],
    cfg: PlotConfig,
  ): void {
    // Compute Y & WF ranges
    const ref = averaged ?? instant;
    if (ref && cfg.yAuto) {
      const [lo, hi] = autoRange(ref, 8, 12);
      this.yRange = [lo, hi];
    } else if (!cfg.yAuto) {
      this.yRange = [Math.min(cfg.yMin, cfg.yMax - 5), Math.max(cfg.yMax, cfg.yMin + 5)];
    }

    if (ref && cfg.wfAuto) {
      const [lo, hi] = autoRange(ref, 4, 8);
      this.wfRange = [lo, hi];
    } else if (!cfg.wfAuto) {
      this.wfRange = [Math.min(cfg.wfMin, cfg.wfMax - 5), Math.max(cfg.wfMax, cfg.wfMin + 5)];
    }

    this.drawSpectrum(grid, instant, averaged, peakHold, channels, colors, measurements, hopLos, cfg);
    this.drawWaterfall(grid, channels, colors);
  }

  private drawSpectrum(
    grid: FrequencyGrid,
    instant: Float32Array | null,
    averaged: Float32Array | null,
    peakHold: Float32Array | null,
    channels: readonly Channel[],
    colors: readonly string[],
    measurements: readonly Measurement[],
    hopLos: readonly number[],
    cfg: PlotConfig,
  ): void {
    const c = this.specCanvas;
    const dpr = window.devicePixelRatio || 1;
    const w = (c.width = Math.max(1, Math.floor(c.clientWidth * dpr)));
    const h = (c.height = Math.max(1, Math.floor(c.clientHeight * dpr)));
    const g = c.getContext('2d');
    if (!g) return;

    const padL = 50 * dpr;
    const padR = 14 * dpr;
    const padT = 22 * dpr;
    const padB = 10 * dpr;
    const pw = Math.max(1, w - padL - padR);
    const ph = Math.max(1, h - padT - padB);
    const [yMin, yMax] = this.yRange;

    g.fillStyle = '#0e0e12';
    g.fillRect(0, 0, w, h);

    const startMhz = grid.startMhz;
    const stopMhz = grid.stopMhz;
    const span = Math.max(1e-6, stopMhz - startMhz);
    const fx = (mhz: number) => padL + ((mhz - startMhz) / span) * pw;
    const fy = (db: number) => padT + ph - ((Math.min(Math.max(db, yMin), yMax) - yMin) / (yMax - yMin)) * ph;

    // Bandwidth shades (outer 17 MHz, inner 9 MHz)
    const sortedMarks = [...cfg.bwMarksMhz].sort((a, b) => b - a);
    channels.forEach((ch, idx) => {
      const col = colors[idx] ?? '#4aa8ff';
      sortedMarks.forEach((bw, mi) => {
        const x0 = Math.max(padL, fx(ch.freqMhz - bw / 2));
        const x1 = Math.min(padL + pw, fx(ch.freqMhz + bw / 2));
        if (x1 > x0) {
          g.fillStyle = hexAlpha(col, mi === 0 ? 0.1 : 0.16);
          g.fillRect(x0, padT, x1 - x0, ph);
        }
      });
      // Nominal centre line
      const cx = fx(ch.freqMhz);
      if (cx >= padL && cx <= padL + pw) {
        g.strokeStyle = hexAlpha(col, 0.7);
        g.lineWidth = 1 * dpr;
        g.beginPath();
        g.moveTo(cx, padT);
        g.lineTo(cx, padT + ph);
        g.stroke();

        g.fillStyle = col;
        g.font = `bold ${11 * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        g.textAlign = 'center';
        g.fillText(`${ch.name} ${ch.freqMhz.toFixed(0)}`, cx, padT - 6 * dpr);
      }

      // Measured centre marker (small downward triangle at top)
      const m = measurements[idx];
      if (m && m.present && m.centreMhz !== null) {
        const mx = fx(m.centreMhz);
        if (mx >= padL && mx <= padL + pw) {
          g.strokeStyle = '#ffffff';
          g.lineWidth = 1.2 * dpr;
          g.setLineDash([4 * dpr, 3 * dpr]);
          g.beginPath();
          g.moveTo(mx, padT);
          g.lineTo(mx, padT + ph);
          g.stroke();
          g.setLineDash([]);
        }
      }
    });

    // Hop LO dotted lines
    if (cfg.showHops && hopLos.length > 0) {
      g.save();
      g.strokeStyle = 'rgba(130, 130, 165, 0.45)';
      g.lineWidth = 1 * dpr;
      g.setLineDash([2 * dpr, 4 * dpr]);
      for (const lo of hopLos) {
        const x = fx(lo);
        if (x < padL || x > padL + pw) continue;
        g.beginPath();
        g.moveTo(x, padT);
        g.lineTo(x, padT + ph);
        g.stroke();
      }
      g.restore();
    }

    // Horizontal + vertical grid
    g.strokeStyle = 'rgba(200, 200, 220, 0.14)';
    g.fillStyle = '#9a9aac';
    g.lineWidth = 1 * dpr;
    g.font = `${10 * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    g.textAlign = 'right';
    const yStep = yMax - yMin > 55 ? 10 : 5;
    const y0 = Math.ceil(yMin / yStep) * yStep;
    for (let db = y0; db <= yMax; db += yStep) {
      const y = fy(db);
      g.beginPath();
      g.moveTo(padL, y);
      g.lineTo(padL + pw, y);
      g.stroke();
      g.fillText(`${db}`, padL - 6 * dpr, y + 3.5 * dpr);
    }

    const xStep = freqTickStep(span);
    const x0 = Math.ceil(startMhz / xStep) * xStep;
    for (let f = x0; f <= stopMhz; f += xStep) {
      const x = fx(f);
      g.beginPath();
      g.moveTo(x, padT);
      g.lineTo(x, padT + ph);
      g.stroke();
    }

    // Subtle Raceband / Lowband reference ticks when viewing wide/full spans
    if (span >= 240) {
      g.save();
      g.font = `${9.5 * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      g.textAlign = 'center';
      const refBands: Array<[string, readonly number[]]> = [
        ['R', BANDS.R],
        ...(startMhz < 5625 ? ([['L', BANDS.L]] as Array<[string, readonly number[]]>) : []),
      ];
      for (const [bName, freqs] of refBands) {
        freqs.forEach((f, i) => {
          const x = fx(f);
          if (x < padL + 8 * dpr || x > padL + pw - 8 * dpr) return;
          g.strokeStyle = 'rgba(180, 180, 210, 0.18)';
          g.lineWidth = 1 * dpr;
          g.beginPath();
          g.moveTo(x, padT + ph - 14 * dpr);
          g.lineTo(x, padT + ph);
          g.stroke();
          g.fillStyle = 'rgba(180, 180, 210, 0.55)';
          g.fillText(`${bName}${i + 1}`, x, padT + ph - 16 * dpr);
        });
      }
      g.restore();
    }

    // Plot border
    g.strokeStyle = '#2a2a38';
    g.strokeRect(padL, padT, pw, ph);

    // Clip traces inside plot area
    g.save();
    g.beginPath();
    g.rect(padL, padT, pw, ph);
    g.clip();

    // Instant spectrum (thin muted)
    if (instant) {
      drawTrace(g, grid, instant, fx, fy, '#6e6e86', 1 * dpr, []);
    }
    // Peak hold (dashed)
    if (cfg.showPeakHold && peakHold) {
      drawTrace(g, grid, peakHold, fx, fy, '#8f8fb0', 1.1 * dpr, [5 * dpr, 4 * dpr]);
    }
    // Averaged spectrum (bright bold)
    if (averaged) {
      drawTrace(g, grid, averaged, fx, fy, '#f2f2f8', 2 * dpr, []);
    }
    g.restore();

    // Hover crosshair + frequency / nearest FPV channel readout
    if (this.hoverMhz !== null && this.hoverMhz >= startMhz && this.hoverMhz <= stopMhz) {
      const hx = fx(this.hoverMhz);
      g.save();
      g.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      g.lineWidth = 1 * dpr;
      g.beginPath();
      g.moveTo(hx, padT);
      g.lineTo(hx, padT + ph);
      g.stroke();

      const k = Math.max(0, Math.min(grid.n - 1, grid.indexOf(this.hoverMhz)));
      const src = averaged ?? instant;
      const val = src && Number.isFinite(src[k]) ? `${src[k].toFixed(1)} dBFS` : '--';
      const near = nearestChannels(this.hoverMhz, 10)
        .slice(0, 2)
        .map((n) => `${n.name}(${n.offsetMhz >= 0 ? '+' : ''}${n.offsetMhz.toFixed(1)})`)
        .join(' ');
      const label = `${this.hoverMhz.toFixed(1)} MHz  ${val}${near ? '  ' + near : ''}`;
      g.font = `600 ${10.5 * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const tw = g.measureText(label).width + 12 * dpr;
      const th = 18 * dpr;
      const bx = Math.min(padL + pw - tw - 4 * dpr, Math.max(padL + 4 * dpr, hx + 6 * dpr));
      const by = padT + 4 * dpr;
      g.fillStyle = 'rgba(14, 14, 22, 0.88)';
      g.strokeStyle = '#484862';
      g.fillRect(bx, by, tw, th);
      g.strokeRect(bx, by, tw, th);
      g.fillStyle = '#f2f2f8';
      g.textAlign = 'left';
      g.fillText(label, bx + 6 * dpr, by + 12.5 * dpr);
      g.restore();
    }

    // Y axis title
    g.save();
    g.fillStyle = '#8a8a9a';
    g.font = `${10 * dpr}px system-ui, sans-serif`;
    g.translate(12 * dpr, padT + ph / 2);
    g.rotate(-Math.PI / 2);
    g.textAlign = 'center';
    g.fillText('power (dBFS)', 0, 0);
    g.restore();
  }

  private drawWaterfall(grid: FrequencyGrid, channels: readonly Channel[], colors: readonly string[]): void {
    const c = this.wfCanvas;
    const dpr = window.devicePixelRatio || 1;
    const w = (c.width = Math.max(1, Math.floor(c.clientWidth * dpr)));
    const h = (c.height = Math.max(1, Math.floor(c.clientHeight * dpr)));
    const g = c.getContext('2d');
    if (!g) return;

    const padL = 50 * dpr;
    const padR = 14 * dpr;
    const padT = 6 * dpr;
    const padB = 26 * dpr;
    const pw = Math.max(1, w - padL - padR);
    const ph = Math.max(1, h - padT - padB);

    g.fillStyle = '#0e0e12';
    g.fillRect(0, 0, w, h);

    if (this.imgData && this.wfCols > 0) {
      const [lo, hi] = this.wfRange;
      const inv = 255 / Math.max(1, hi - lo);
      const px = this.imgData.data;
      for (let r = 0; r < this.wfRows; r++) {
        const srcRow = ((this.wfHead + r) % this.wfRows) * this.wfCols;
        const dstRow = r * this.wfCols * 4;
        for (let col = 0; col < this.wfCols; col++) {
          const v = this.wfData[srcRow + col];
          const idx = Math.max(0, Math.min(255, Math.round((v - lo) * inv))) * 3;
          const o = dstRow + col * 4;
          px[o] = LUT[idx];
          px[o + 1] = LUT[idx + 1];
          px[o + 2] = LUT[idx + 2];
          px[o + 3] = 255;
        }
      }
      this.offCtx.putImageData(this.imgData, 0, 0);
      g.imageSmoothingEnabled = false;
      g.drawImage(this.offscreen, padL, padT, pw, ph);
    }

    const startMhz = grid.startMhz;
    const stopMhz = grid.stopMhz;
    const span = Math.max(1e-6, stopMhz - startMhz);
    const fx = (mhz: number) => padL + ((mhz - startMhz) / span) * pw;

    // Subtle channel centre guide lines on waterfall
    channels.forEach((ch, idx) => {
      const cx = fx(ch.freqMhz);
      if (cx >= padL && cx <= padL + pw) {
        g.strokeStyle = hexAlpha(colors[idx] ?? '#4aa8ff', 0.45);
        g.lineWidth = 1 * dpr;
        g.beginPath();
        g.moveTo(cx, padT);
        g.lineTo(cx, padT + ph);
        g.stroke();
      }
    });

    if (this.hoverMhz !== null && this.hoverMhz >= startMhz && this.hoverMhz <= stopMhz) {
      const hx = fx(this.hoverMhz);
      g.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      g.lineWidth = 1 * dpr;
      g.beginPath();
      g.moveTo(hx, padT);
      g.lineTo(hx, padT + ph);
      g.stroke();
    }

    // Frequency X-axis ticks
    g.strokeStyle = '#2a2a38';
    g.strokeRect(padL, padT, pw, ph);
    g.fillStyle = '#9a9aac';
    g.font = `${10 * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    g.textAlign = 'center';
    const xStep = freqTickStep(span);
    const x0 = Math.ceil(startMhz / xStep) * xStep;
    for (let f = x0; f <= stopMhz; f += xStep) {
      const x = fx(f);
      g.beginPath();
      g.moveTo(x, padT + ph);
      g.lineTo(x, padT + ph + 4 * dpr);
      g.stroke();
      g.fillText(`${f}`, x, padT + ph + 16 * dpr);
    }

    // Age Y-axis ticks (top = 0s, bottom = -history)
    const totalSec = this.wfRows * this.sweepPeriodS;
    g.textAlign = 'right';
    const marks = 4;
    for (let i = 0; i <= marks; i++) {
      const frac = i / marks;
      const y = padT + frac * ph;
      const age = -(frac * totalSec);
      g.fillText(`${age.toFixed(0)}s`, padL - 6 * dpr, y + 3.5 * dpr);
    }

    // X axis label
    g.fillStyle = '#8a8a9a';
    g.font = `${10 * dpr}px system-ui, sans-serif`;
    g.textAlign = 'right';
    g.fillText('frequency (MHz)', padL + pw, h - 3 * dpr);
  }
}

function drawTrace(
  g: CanvasRenderingContext2D,
  grid: FrequencyGrid,
  powers: Float32Array,
  fx: (mhz: number) => number,
  fy: (db: number) => number,
  stroke: string,
  lineWidth: number,
  dash: number[],
): void {
  g.strokeStyle = stroke;
  g.lineWidth = lineWidth;
  g.setLineDash(dash);
  g.beginPath();
  let pen = false;
  const n = Math.min(grid.n, powers.length);
  for (let i = 0; i < n; i++) {
    const v = powers[i];
    if (!Number.isFinite(v)) {
      pen = false;
      continue;
    }
    const x = fx(grid.freqsMhz[i]);
    const y = fy(v);
    if (!pen) {
      g.moveTo(x, y);
      pen = true;
    } else {
      g.lineTo(x, y);
    }
  }
  g.stroke();
  g.setLineDash([]);
}

function autoRange(powers: Float32Array, padBelow: number, padAbove: number): [number, number] {
  const finite: number[] = [];
  let max = -Infinity;
  for (let i = 0; i < powers.length; i++) {
    const v = powers[i];
    if (Number.isFinite(v)) {
      finite.push(v);
      if (v > max) max = v;
    }
  }
  if (finite.length === 0) return [-95, -25];
  finite.sort((a, b) => a - b);
  const floor = finite[Math.floor(finite.length * 0.35)];
  const lo = Math.floor((floor - padBelow) / 5) * 5;
  const hi = Math.max(lo + 50, Math.ceil((max + padAbove) / 5) * 5);
  return [lo, hi];
}

function freqTickStep(spanMhz: number): number {
  if (spanMhz <= 40) return 5;
  if (spanMhz <= 100) return 10;
  if (spanMhz <= 220) return 20;
  return 50;
}

function hexAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
