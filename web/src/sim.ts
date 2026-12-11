// SPDX-License-Identifier: GPL-2.0-only
// Built-in FM-ATV spectrum simulator so the monitor can be demonstrated & tested without hardware.

import type { Channel } from './channels';
import type { SweepPacket } from './radio';

interface SimCarrier {
  nominal: number;
  baseOffset: number;
  drift: number;
  rate: number;
  phase: number;
  ampDb: number;
  active: boolean;
}

export class SimulatorSource {
  private timer: number | null = null;
  private pass = 0;
  private t0 = 0;
  private carriers: SimCarrier[] = [];
  private startMhz = 5670;
  private stopMhz = 5835;
  private binHz = 78125;

  configure(channels: readonly Channel[], startMhz: number, stopMhz: number): void {
    this.startMhz = Math.floor(startMhz);
    this.stopMhz = Math.ceil(stopMhz);
    this.carriers = channels.map((ch, idx) => ({
      nominal: ch.freqMhz,
      baseOffset: idx === 0 ? 0.12 : idx === 1 ? -0.68 : idx === 2 ? 0.08 : 1.18,
      drift: 0.15 + idx * 0.05,
      rate: 0.12 + idx * 0.04,
      phase: idx * 1.4,
      ampDb: -42 + (idx % 2) * 4,
      active: idx !== 1 || channels.length <= 2, // leave 1 channel weaker/off sometimes? keep all 4 on with varied offset
    }));
    // Keep all channels active so blue / yellow / red deviation cards are all visible in demo
    for (const c of this.carriers) c.active = true;
  }

  start(onSweep: (pkt: SweepPacket) => void, onPlan: (los: number[]) => void): void {
    this.stop();
    this.t0 = performance.now() / 1000;
    this.pass = 0;
    const los: number[] = [];
    for (let f = Math.floor((this.startMhz - 7.5) / 5) * 5; f <= this.stopMhz + 10; f += 15) {
      los.push(f);
    }
    onPlan(los);

    const emit = () => {
      const now = performance.now() / 1000 - this.t0;
      const nbins = Math.max(1, Math.round(((this.stopMhz - this.startMhz) * 1e6) / this.binHz));
      const db = new Float32Array(nbins);
      const floorLin = 10 ** (-82 / 10);
      for (let i = 0; i < nbins; i++) {
        const fMhz = this.startMhz + ((i + 0.5) * this.binHz) / 1e6;
        // Mild thermal noise jitter
        const jitter = (Math.random() - 0.5) * 2.2;
        let lin = floorLin * 10 ** (jitter / 10);
        for (const c of this.carriers) {
          if (!c.active) continue;
          const fc = c.nominal + c.baseOffset + c.drift * Math.sin(c.rate * now + c.phase);
          const d = (fMhz - fc) / 4.5;
          if (Math.abs(d) > 3.5) continue;
          const tilt = (Math.random() - 0.5) * 0.35;
          lin += 10 ** (c.ampDb / 10) * Math.exp(-Math.LN2 * d ** 4 + tilt * d);
        }
        db[i] = 10 * Math.log10(Math.max(lin, 1e-15));
      }
      onSweep({
        pass: this.pass++,
        startMhz: this.startMhz,
        binHz: this.binHz,
        db,
        sweepMs: 250,
        sweepsPerS: 4.0,
        hopDeadMedMs: 18.0,
        clipPermille: 0,
        hops: los.length,
        hopsTotal: los.length,
        gapped: false,
      });
    };

    emit();
    this.timer = window.setInterval(emit, 250);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }
}
