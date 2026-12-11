// SPDX-License-Identifier: GPL-2.0-only
// Unit tests mirroring fpv-band-monitor-c5/tests/test_analysis.py.

import { describe, expect, it } from 'vitest';
import {
  DEV_BAD_COLOR,
  DEV_IDLE_COLOR,
  DEV_OK_COLOR,
  DEV_WARN_COLOR,
  FrequencyGrid,
  SpectrumAverager,
  SweepAccumulator,
  autoSearchHalfwidth,
  deviationColor,
  formatDeviation,
  measureAll,
  measureChannel,
} from '../analysis';
import { groupOf, nearestChannels, parseChannels, rankColors } from '../channels';

const CHANNELS = parseChannels('E2,E1,F3,F5');
const GRID = new FrequencyGrid(5670.0, 5836.0, 100_000);

function synth(centresMhz: number[], ampDbm = -40.0, floorDbm = -95.0, hw3db = 4.5): Float32Array {
  const floorLin = 10 ** (floorDbm / 10);
  const ampLin = 10 ** (ampDbm / 10);
  const out = new Float32Array(GRID.n);
  for (let i = 0; i < GRID.n; i++) {
    let lin = floorLin;
    const f = GRID.freqsMhz[i];
    for (const fc of centresMhz) {
      const d = Math.max(-3.5, Math.min(3.5, (f - fc) / hw3db));
      lin += ampLin * Math.exp(-Math.LN2 * d ** 4);
    }
    out[i] = 10 * Math.log10(lin);
  }
  return out;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randn(rng: () => number): number {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

describe('channels', () => {
  it('parses group channels and ranks colors by frequency', () => {
    expect(CHANNELS.map((c) => [c.name, c.freqMhz])).toEqual([
      ['E2', 5685],
      ['E1', 5705],
      ['F3', 5780],
      ['F5', 5820],
    ]);
    expect(groupOf(CHANNELS)).toBe('4CH');
    expect(rankColors(parseChannels('F5,E2'))).toEqual(['#45d97a', '#ff5f56']);
    const near = nearestChannels(5769.2);
    expect(near[0].name).toBe('R4');
    expect(Math.abs(near[0].offsetMhz - 0.2)).toBeLessThan(1e-6);
  });
});

describe('measureChannel & measureAll', () => {
  it('measures centre within 50 kHz', () => {
    const offsets = [0.0, +0.37, -0.62, +1.25];
    const centres = CHANNELS.map((c, i) => c.freqMhz + offsets[i]);
    const ms = measureAll(synth(centres), GRID, CHANNELS);
    expect(ms.every((m) => m.present)).toBe(true);
    ms.forEach((m, i) => {
      expect(Math.abs((m.centreMhz ?? 0) - centres[i])).toBeLessThan(0.05);
    });
  });

  it('measures -3 dB and -20 dB bandwidths accurately', () => {
    const ms = measureAll(synth(CHANNELS.map((c) => c.freqMhz)), GRID, CHANNELS);
    for (const m of ms) {
      expect(Math.abs((m.bwDb3Mhz ?? 0) - 9.0)).toBeLessThan(0.4);
      expect(Math.abs((m.bwDb20Mhz ?? 0) - 14.7)).toBeLessThan(0.7);
    }
  });

  it('reports absent channels as no signal', () => {
    const powers = synth([CHANNELS[0].freqMhz, CHANNELS[2].freqMhz]);
    const byName = Object.fromEntries(measureAll(powers, GRID, CHANNELS).map((m) => [m.name, m]));
    expect(byName.E2.present).toBe(true);
    expect(byName.F3.present).toBe(true);
    expect(byName.E1.present).toBe(false);
    expect(byName.F5.present).toBe(false);
    expect(byName.E1.centreMhz).toBeNull();
  });

  it('tracks off-frequency carriers up to +4 MHz without dragging towards nominal', () => {
    for (const off of [0.0, 2.0, 4.0]) {
      const fc = CHANNELS[1].freqMhz + off;
      const m = measureChannel(synth([fc]), GRID, CHANNELS[1]);
      expect(m.present).toBe(true);
      expect(Math.abs((m.centreMhz ?? 0) - fc)).toBeLessThan(0.05);
    }
  });

  it('is independent of absolute gain shift', () => {
    const powers = synth([CHANNELS[1].freqMhz + 0.3]);
    const base = measureChannel(powers, GRID, CHANNELS[1]);
    for (const gain of [-20, -6, 6, 20]) {
      const shifted = Float32Array.from(powers, (v) => v + gain);
      const m = measureChannel(shifted, GRID, CHANNELS[1]);
      expect(Math.abs((m.centreMhz ?? 0) - (base.centreMhz ?? 0))).toBeLessThan(0.002);
      expect(Math.abs(m.snrDb - base.snrDb)).toBeLessThan(0.01);
      expect(Math.abs((m.bwDb3Mhz ?? 0) - (base.bwDb3Mhz ?? 0))).toBeLessThan(0.002);
    }
  });

  it('never invents signals from pure noise', () => {
    const rng = mulberry32(3);
    const powers = new Float32Array(GRID.n);
    for (let i = 0; i < GRID.n; i++) powers[i] = -95 + randn(rng) * 1.5;
    for (const m of measureAll(powers, GRID, CHANNELS)) {
      expect(m.present).toBe(false);
    }
  });

  it('autoSearchHalfwidth prevents overlapping adjacent channels', () => {
    expect(autoSearchHalfwidth(CHANNELS, 20.0)).toBeLessThanOrEqual(10.0);
  });
});

describe('SpectrumAverager & SweepAccumulator', () => {
  it('peak hold preserves a single burst that mean averaging buries', () => {
    const quiet = new Float32Array(GRID.n).fill(-95);
    const burst = synth([CHANNELS[1].freqMhz], -72);
    const avg = new SpectrumAverager(1.0, 400, 'mean');
    const hold = new SpectrumAverager(1.0, 400, 'max');
    let a: Float32Array = quiet;
    let h: Float32Array = quiet;
    for (let k = 0; k < 50; k++) {
      const frame = k === 25 ? burst : quiet;
      a = avg.add(k * 0.02, frame);
      h = hold.add(k * 0.02, frame);
    }
    expect(measureChannel(a, GRID, CHANNELS[1]).present).toBe(false);
    const mh = measureChannel(h, GRID, CHANNELS[1]);
    expect(mh.present).toBe(true);
    expect(Math.abs((mh.centreMhz ?? 0) - CHANNELS[1].freqMhz)).toBeLessThan(0.05);
  });

  it('paints coarser spectrum onto finer grid without holes', () => {
    const grid = new FrequencyGrid(5670, 5690, 98_039.22);
    const acc = new SweepAccumulator(grid);
    acc.paint(5670e6, 100_000, new Float32Array(200).fill(-80));
    for (let i = 2; i < acc.powers.length - 2; i++) {
      expect(Number.isNaN(acc.powers[i])).toBe(false);
    }
  });
});

describe('deviation display', () => {
  it('classifies colour bands and formats MHz', () => {
    expect(deviationColor(0.0)).toBe(DEV_OK_COLOR);
    expect(deviationColor(-0.5)).toBe(DEV_OK_COLOR);
    expect(deviationColor(0.7)).toBe(DEV_WARN_COLOR);
    expect(deviationColor(-1.0)).toBe(DEV_BAD_COLOR);
    expect(deviationColor(null)).toBe(DEV_IDLE_COLOR);
    expect(formatDeviation(0.05)).toBe('+0.05 MHz');
    expect(formatDeviation(-0.52)).toBe('-0.52 MHz');
  });
});
