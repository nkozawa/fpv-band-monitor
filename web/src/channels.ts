// SPDX-License-Identifier: GPL-2.0-only
// 5.8 GHz FPV analog channel table & groups (ported from fpv-band-monitor-c5/channels.py).

export const BANDS: Record<string, readonly number[]> = {
  A: [5865, 5845, 5825, 5805, 5785, 5765, 5745, 5725],
  B: [5733, 5752, 5771, 5790, 5809, 5828, 5847, 5866],
  E: [5705, 5685, 5665, 5645, 5885, 5905, 5925, 5945],
  F: [5740, 5760, 5780, 5800, 5820, 5840, 5860, 5880],
  R: [5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917],
  L: [5362, 5399, 5436, 5473, 5510, 5547, 5584, 5621],
};

export const DEFAULT_GROUP = '4CH';

// Full 5.8 GHz VTX bands (A/B/E/F/R: 5645-5945 MHz with +-15 MHz margin)
export const FULL_SPAN_MHZ: readonly [number, number] = [5630, 5960];
// Including Lowband (L1 5362 - E8 5945 MHz with margin)
export const FULL_LOW_SPAN_MHZ: readonly [number, number] = [5345, 5960];

export const GROUPS: Record<string, string> = {
  '4CH': 'E2,E1,F3,F5',
  '4CH2': 'E1,A8,A5,F5',
  '4CH3': 'R2,F1,R4,R5',
  '3CH': 'E1,F1,F4',
};

// Channel colours by frequency, lowest first: red, green, blue, yellow (+ purple, cyan).
export const CH_COLORS = [
  '#ff5f56',
  '#45d97a',
  '#4aa8ff',
  '#ffbd2e',
  '#c678dd',
  '#00d0c0',
] as const;

export interface Channel {
  readonly name: string;
  readonly freqMhz: number;
}

export function channelFreq(name: string): number {
  const key = name.trim().toUpperCase();
  if (!key) throw new Error('empty channel name');
  const band = key[0];
  const rest = key.slice(1);
  if (band in BANDS && /^\d+$/.test(rest)) {
    const idx = Number(rest);
    if (idx >= 1 && idx <= 8) return BANDS[band][idx - 1];
    throw new Error(`channel index out of range (1-8): ${name}`);
  }
  const num = Number(key);
  if (Number.isFinite(num)) return num;
  throw new Error(`unknown channel: ${name}`);
}

export function parseChannels(spec: string): Channel[] {
  const out: Channel[] = [];
  for (const raw of spec.split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const at = item.indexOf('@');
    if (at >= 0) {
      const label = item.slice(0, at).trim();
      const freqStr = item.slice(at + 1).trim();
      const freq = Number(freqStr);
      if (!Number.isFinite(freq)) throw new Error(`invalid frequency: ${item}`);
      out.push({ name: label || freqStr, freqMhz: freq });
    } else {
      out.push({ name: item.toUpperCase(), freqMhz: channelFreq(item) });
    }
  }
  if (out.length === 0) throw new Error('no channels given');
  return out;
}

export function groupOf(channels: readonly Channel[]): string | null {
  const names = channels.map((c) => c.name).sort().join(',');
  for (const [name, spec] of Object.entries(GROUPS)) {
    if (spec.split(',').sort().join(',') === names) return name;
  }
  return null;
}

export function rankColors(channels: readonly Channel[]): string[] {
  const order = channels
    .map((c, i) => ({ f: c.freqMhz, i }))
    .sort((a, b) => a.f - b.f || a.i - b.i);
  const out = new Array<string>(channels.length);
  order.forEach((entry, rank) => {
    out[entry.i] = CH_COLORS[rank % CH_COLORS.length];
  });
  return out;
}

export function groupSpan(channels: readonly Channel[], marginMhz = 15): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of channels) {
    if (c.freqMhz < lo) lo = c.freqMhz;
    if (c.freqMhz > hi) hi = c.freqMhz;
  }
  return [lo - marginMhz, hi + marginMhz];
}

export interface NearestChannel {
  readonly name: string;
  readonly freqMhz: number;
  readonly offsetMhz: number;
}

export function nearestChannels(freqMhz: number, maxDeltaMhz = 12): NearestChannel[] {
  const hits: NearestChannel[] = [];
  for (const [band, freqs] of Object.entries(BANDS)) {
    for (let i = 0; i < freqs.length; i++) {
      const f = freqs[i];
      const off = freqMhz - f;
      if (Math.abs(off) <= maxDeltaMhz) {
        hits.push({ name: `${band}${i + 1}`, freqMhz: f, offsetMhz: off });
      }
    }
  }
  hits.sort((a, b) => Math.abs(a.offsetMhz) - Math.abs(b.offsetMhz));
  return hits;
}

