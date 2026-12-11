// SPDX-License-Identifier: GPL-2.0-only
// WebUSB / WASM Worker bridge for TP-LINK Archer T3U Plus (RTL8822BU) & compatible adapters.

export const USB_FILTERS: USBDeviceFilter[] = [
  { vendorId: 0x2357, productId: 0x0138 }, // TP-Link Archer T3U Plus
  { vendorId: 0x2357, productId: 0x012d }, // TP-Link Archer T3U
  { vendorId: 0x2357, productId: 0x0115 }, // TP-Link Archer T4U v3
  { vendorId: 0x0bda, productId: 0xb812 }, // Realtek RTL8812BU
  { vendorId: 0x0bda, productId: 0xc812 }, // Realtek RTL8812CU
  { vendorId: 0x0bda, productId: 0xa81a }, // Realtek RTL8812EU
];

export type SweepMode = 'bw40' | 'bw80';
export type PathMode = 0 | 1 | 2; // 0=A, 1=B, 2=A+B

export interface OpenInfo {
  chip: string;
  mac: string;
  superspeed: boolean;
  minRateSel: number;
  gappedMinRateSel: number;
  paths: number;
  gainMax: number;
  gainStep: number;
  openMs: number;
}

export interface PlanInfo {
  startMhz: number;
  stopMhz: number;
  stepMhz: number;
  rateSel: number;
  dwellMs: number;
  binHz: number;
  nbins: number;
  los: number[];
}

export interface SweepPacket {
  pass: number;
  startMhz: number;
  binHz: number;
  db: Float32Array;
  sweepMs: number;
  sweepsPerS: number;
  hopDeadMedMs: number;
  clipPermille: number;
  hops: number;
  hopsTotal: number;
  gapped: boolean;
}

export interface RadioStatus {
  state: string;
  banks: number;
  msps: number;
  restarts: number;
  drops: number;
  stale: number;
  dspDrops: number;
  gapped: boolean;
  error: string;
}

export interface RadioCallbacks {
  onReady: () => void;
  onFatal: (msg: string) => void;
  onLog: (text: string) => void;
  onOpen: (info: OpenInfo) => void;
  onClosed: () => void;
  onPlan: (plan: PlanInfo) => void;
  onSweep: (pkt: SweepPacket) => void;
  onStatus: (st: RadioStatus) => void;
  onError: (msg: string) => void;
}

export class RadioClient {
  private worker: Worker | null = null;
  private ready = false;
  private readonly cb: RadioCallbacks;

  constructor(cb: RadioCallbacks) {
    this.cb = cb;
  }

  init(): void {
    if (this.worker) return;
    const w = new Worker(new URL('./worker.js', window.location.href), { type: 'module' });
    w.onmessage = ({ data: m }) => {
      if (m.t === 'ready') {
        this.ready = true;
        this.cb.onReady();
      } else if (m.t === 'fatal') {
        this.cb.onFatal(m.msg);
      } else if (m.t === 'log') {
        this.cb.onLog(m.text);
      } else if (m.t === 'sweep') {
        this.cb.onSweep(m.pkt as SweepPacket);
      } else if (m.t === 'ev') {
        const e = JSON.parse(m.json);
        if (e.ev === 'open') {
          this.cb.onOpen({
            chip: e.chip,
            mac: e.mac,
            superspeed: Boolean(e.superspeed),
            minRateSel: e.min_rate_sel,
            gappedMinRateSel: e.gapped_min_rate_sel,
            paths: e.paths,
            gainMax: e.gain_max,
            gainStep: e.gain_step,
            openMs: e.open_ms,
          });
        } else if (e.ev === 'closed') {
          this.cb.onClosed();
        } else if (e.ev === 'plan') {
          this.cb.onPlan({
            startMhz: e.start_mhz,
            stopMhz: e.stop_mhz,
            stepMhz: e.step_mhz,
            rateSel: e.rate_sel,
            dwellMs: e.dwell_ms,
            binHz: e.bin_hz,
            nbins: e.nbins,
            los: e.los,
          });
        } else if (e.ev === 'status') {
          this.cb.onStatus({
            state: e.state,
            banks: e.banks,
            msps: e.msps,
            restarts: e.restarts,
            drops: e.drops,
            stale: e.stale,
            dspDrops: e.dsp_drops,
            gapped: Boolean(e.gapped),
            error: e.error ?? '',
          });
        } else if (e.ev === 'error') {
          this.cb.onError(e.msg);
        }
      }
    };
    this.worker = w;
  }

  get isReady(): boolean {
    return this.ready;
  }

  private cmd(text: string): void {
    this.worker?.postMessage({ t: 'cmd', text });
  }

  open(gainDb: number): void {
    this.cmd(`open ${gainDb}`);
  }

  sweep(startMhz: number, stopMhz: number, mode: SweepMode, dwellMs: number, gainDb: number, path: PathMode): void {
    const rateSel = mode === 'bw80' ? 0 : 1;
    this.cmd(`sweep ${startMhz} ${stopMhz} ${rateSel} ${dwellMs} ${gainDb} ${path}`);
  }

  setGain(gainDb: number): void {
    this.cmd(`gain ${gainDb}`);
  }

  setPath(path: PathMode): void {
    this.cmd(`path ${path}`);
  }

  close(): void {
    this.cmd('close');
  }
}

export async function getGrantedAdapter(): Promise<USBDevice | null> {
  if (!navigator.usb) return null;
  const devices = await navigator.usb.getDevices();
  return (
    devices.find((d) =>
      USB_FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId),
    ) ?? null
  );
}

export async function requestAdapter(): Promise<USBDevice> {
  if (!navigator.usb) {
    throw new Error('WebUSB is not supported in this browser (use Chrome or Edge).');
  }
  return navigator.usb.requestDevice({ filters: USB_FILTERS });
}
