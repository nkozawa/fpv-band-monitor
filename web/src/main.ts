// SPDX-License-Identifier: GPL-2.0-only
// Main application controller for FPV Band Monitor (WebUSB + WASM).

import './style.css';
import {
  DEV_IDLE_COLOR,
  FrequencyGrid,
  Smoother,
  SpectrumAverager,
  SweepAccumulator,
  autoSearchHalfwidth,
  deviationColor,
  formatDeviation,
  measureAll,
  type Measurement,
} from './analysis';
import {
  DEFAULT_GROUP,
  FULL_LOW_SPAN_MHZ,
  FULL_SPAN_MHZ,
  GROUPS,
  groupSpan,
  parseChannels,
  rankColors,
  type Channel,
} from './channels';
import { SpectrumWaterfallView, type PlotConfig } from './plot';
import {
  RadioClient,
  getGrantedAdapter,
  requestAdapter,
  type OpenInfo,
  type PathMode,
  type SweepMode,
  type SweepPacket,
} from './radio';
import { SimulatorSource } from './sim';

const MARGIN_MHZ = 15.0;
const BIN_HZ = 78125.0;
const DEV_OK_MHZ = 0.5;
const DEV_WARN_MHZ = 1.0;
const PANEL_BG = '#16161d';

function blendHex(fg: string, bg: string, a: number): string {
  const fr = parseInt(fg.slice(1, 3), 16);
  const fgG = parseInt(fg.slice(3, 5), 16);
  const fb = parseInt(fg.slice(5, 7), 16);
  const br = parseInt(bg.slice(1, 3), 16);
  const bgG = parseInt(bg.slice(3, 5), 16);
  const bb = parseInt(bg.slice(5, 7), 16);
  const mix = (f: number, b: number) =>
    Math.round(b + a * (f - b))
      .toString(16)
      .padStart(2, '0');
  return `#${mix(fr, br)}${mix(fgG, bgG)}${mix(fb, bb)}`;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// App state
let groupName = DEFAULT_GROUP;
let channels: Channel[] = parseChannels(GROUPS[groupName]);
let colors: string[] = rankColors(channels);
let spanName = 'ALL'; // 'ALL' or channel.name
let spanRange: [number, number] = groupSpan(channels, MARGIN_MHZ);

let sweepMode: SweepMode = 'bw40';
let pathMode: PathMode = 0;
let gainDb = 10;
const dwellMs = 8;

let minSnrDb = 18;
let avgSec = 3.0;
let paused = false;

let grid = new FrequencyGrid(spanRange[0], spanRange[1], BIN_HZ);
let accumulator = new SweepAccumulator(grid);
let averager = new SpectrumAverager(avgSec);
let smoother = new Smoother(0.3);

let lastInstant: Float32Array | null = null;
let lastAveraged: Float32Array | null = null;
let peakHold: Float32Array | null = null;
let lastMeasurements: Measurement[] = [];
let hopLos: number[] = [];

let simActive = false;
let hwOpened = false;
let openInfo: OpenInfo | null = null;
let lastSweepT = 0;
let sweepCount = 0;

// CSV recording
let csvRecording = false;
let csvLines: string[] = [];
let csvT0 = 0;
let csvLastT = 0;

const plotConfig: PlotConfig = {
  bwMarksMhz: [9, 17],
  showHops: true,
  showPeakHold: false,
  yAuto: true,
  yMin: -95,
  yMax: -25,
  wfAuto: true,
  wfMin: -95,
  wfMax: -35,
};

const view = new SpectrumWaterfallView(
  $<HTMLCanvasElement>('spec-canvas'),
  $<HTMLCanvasElement>('wf-canvas'),
  240,
);
view.resetGrid(grid.n);

const sim = new SimulatorSource();

const radio = new RadioClient({
  onReady: () => {
    refreshControls();
    if (!navigator.usb) {
      setStatus('WebUSB unavailable in this browser (use Chrome/Edge) — click Sim to preview');
    } else if (!crossOriginIsolated) {
      setStatus('Cross-Origin Isolation not active yet — reloading or serve with COOP/COEP');
    } else {
      setStatus('WASM engine ready — connect Archer T3U Plus or click Sim');
    }
  },
  onFatal: (msg) => setStatus(`FATAL: ${msg}`),
  onLog: () => {
    // Keep console quiet in production UI; detailed logs stay in devtools if needed
  },
  onOpen: (info) => {
    hwOpened = true;
    openInfo = info;
    if (info.gappedMinRateSel > 0 && sweepMode === 'bw80') {
      sweepMode = 'bw40';
      document
        .querySelectorAll<HTMLButtonElement>('#mode-buttons button')
        .forEach((b) => b.classList.toggle('active', b.dataset.mode === 'bw40'));
    }
    const badge = $('conn-badge');
    badge.textContent = `${info.chip} · ${info.superspeed ? 'USB 3' : 'USB 2'}`;
    badge.className = 'badge ok';
    $('btn-toggle').textContent = 'Close';
    setStatus(
      `opened ${info.chip} (${info.superspeed ? 'USB 3' : 'USB 2'}, ${info.openMs.toFixed(0)} ms) — starting sweep…`,
    );
    refreshControls();
    startActiveSweep();
  },
  onClosed: () => {
    hwOpened = false;
    openInfo = null;
    updateSat(0);
    if (!simActive) {
      $('conn-badge').textContent = 'disconnected';
      $('conn-badge').className = 'badge';
      $('btn-toggle').textContent = 'Open';
      setStatus('adapter closed');
    }
    refreshControls();
  },
  onPlan: (plan) => {
    hopLos = plan.los;
    replanGrid(plan.startMhz, plan.stopMhz, plan.binHz);
  },
  onSweep: (pkt) => {
    if (!simActive) handleSweep(pkt);
  },
  onStatus: (st) => {
    if (st.error) setStatus(`radio: ${st.error}`);
  },
  onError: (msg) => {
    setStatus(`error: ${msg}`);
    hwOpened = false;
    refreshControls();
  },
});

function setStatus(text: string): void {
  $('status-text').textContent = text;
}

function updateSat(permille: number): void {
  const el = $('sat-badge');
  if (permille >= 1) {
    el.hidden = false;
    el.textContent = `SAT ${(permille / 10).toFixed(1)}%`;
  } else {
    el.hidden = true;
  }
}

function replanGrid(startMhz: number, stopMhz: number, binHz = BIN_HZ): void {
  grid = new FrequencyGrid(startMhz, stopMhz, binHz);
  accumulator = new SweepAccumulator(grid);
  averager.reset();
  smoother.reset();
  lastInstant = null;
  lastAveraged = null;
  peakHold = null;
  lastMeasurements = [];
  lastSweepT = 0;
  sweepCount = 0;
  view.resetGrid(grid.n);
  renderAll();
}

function activeSpan(): [number, number] {
  if (spanName === 'FULL') return [FULL_SPAN_MHZ[0], FULL_SPAN_MHZ[1]];
  if (spanName === 'FULL+L') return [FULL_LOW_SPAN_MHZ[0], FULL_LOW_SPAN_MHZ[1]];
  if (spanName !== 'ALL') {
    const ch = channels.find((c) => c.name === spanName);
    if (ch) return [ch.freqMhz - MARGIN_MHZ, ch.freqMhz + MARGIN_MHZ];
  }
  return groupSpan(channels, MARGIN_MHZ);
}

function startActiveSweep(): void {
  spanRange = activeSpan();
  replanGrid(spanRange[0], spanRange[1], BIN_HZ);
  if (simActive) {
    sim.configure(channels, spanRange[0], spanRange[1]);
    sim.start(
      (pkt) => handleSweep(pkt),
      (los) => {
        hopLos = los;
      },
    );
  } else if (hwOpened) {
    radio.sweep(spanRange[0], spanRange[1], sweepMode, dwellMs, gainDb, pathMode);
  }
}

function handleSweep(pkt: SweepPacket): void {
  if (paused) return;
  const nowSec = performance.now() / 1000;
  const periodS = lastSweepT > 0 ? nowSec - lastSweepT : pkt.sweepMs / 1000;
  lastSweepT = nowSec;
  sweepCount++;

  accumulator.paint(pkt.startMhz * 1e6, pkt.binHz, pkt.db);
  const frame = accumulator.flush(nowSec);
  lastInstant = frame.powers;
  lastAveraged = averager.add(nowSec, frame.powers);

  if (!peakHold || peakHold.length !== frame.powers.length) {
    peakHold = frame.powers.slice();
  } else {
    for (let i = 0; i < frame.powers.length; i++) {
      const v = frame.powers[i];
      if (Number.isFinite(v) && (!Number.isFinite(peakHold[i]) || v > peakHold[i])) {
        peakHold[i] = v;
      }
    }
  }

  view.pushWaterfallRow(frame.powers, periodS);
  updateSat(pkt.clipPermille);

  const searchHw = autoSearchHalfwidth(channels, 8.0);
  lastMeasurements = measureAll(lastAveraged, grid, channels, {
    searchMhz: searchHw,
    minSnrDb,
  });
  for (const m of lastMeasurements) smoother.update(m);

  if (csvRecording && nowSec - csvLastT >= 0.25) {
    csvLastT = nowSec;
    const elapsed = (nowSec - csvT0).toFixed(2);
    for (const m of lastMeasurements) {
      const c = m.present ? smoother.value(m.name) : null;
      const off = c !== null ? (c - m.nominalMhz).toFixed(3) : '';
      csvLines.push(
        [
          elapsed,
          m.name,
          m.nominalMhz.toFixed(1),
          c !== null ? c.toFixed(3) : '',
          off,
          Number.isFinite(m.peakDbm) ? m.peakDbm.toFixed(1) : '',
          Number.isFinite(m.snrDb) ? m.snrDb.toFixed(1) : '',
          m.bwDb3Mhz !== null ? m.bwDb3Mhz.toFixed(2) : '',
          m.bwDb20Mhz !== null ? m.bwDb20Mhz.toFixed(2) : '',
        ].join(','),
      );
    }
  }

  const modeLabel = simActive
    ? 'SIM'
    : `${sweepMode.toUpperCase()}${pkt.gapped ? ' gapped' : ''} · ${['A', 'B', 'A+B'][pathMode]}`;
  setStatus(
    `${modeLabel} | ${pkt.sweepsPerS.toFixed(2)} sw/s (${pkt.sweepMs.toFixed(0)} ms, ${pkt.hops} hops, dead ${pkt.hopDeadMedMs.toFixed(0)} ms) | #${sweepCount}`,
  );

  renderAll();
}

function renderAll(): void {
  view.render(
    grid,
    lastInstant,
    lastAveraged,
    peakHold,
    channels,
    colors,
    lastMeasurements,
    hopLos,
    plotConfig,
  );
  updateCards();
}

// --- Channel cards ---
interface CardRefs {
  root: HTMLDivElement;
  dev: HTMLDivElement;
  centre: HTMLDivElement;
  level: HTMLDivElement;
  bw: HTMLDivElement;
}
let cardMap = new Map<string, CardRefs>();

function rebuildCards(): void {
  const container = $('cards');
  container.innerHTML = '';
  cardMap = new Map();
  channels.forEach((ch, idx) => {
    const col = colors[idx];
    const root = document.createElement('div');
    root.className = 'ch-card' + (spanName === ch.name ? ' zoomed' : '');
    root.style.borderColor = col;
    root.title = 'Click: sweep only this channel (click again: ALL)';
    root.onclick = () => selectSpan(spanName === ch.name ? 'ALL' : ch.name);

    const title = document.createElement('div');
    title.className = 'ch-title';
    title.style.color = col;
    title.innerHTML = `<span>${ch.name}</span><span class="nom">${ch.freqMhz.toFixed(0)} MHz</span>`;

    const dev = document.createElement('div');
    dev.className = 'ch-dev';
    dev.style.color = DEV_IDLE_COLOR;
    dev.textContent = 'NO SIGNAL';

    const centre = document.createElement('div');
    centre.className = 'ch-centre';
    centre.textContent = '----.-- MHz';

    const level = document.createElement('div');
    level.className = 'ch-meta';
    level.textContent = 'peak --   SNR --';

    const bw = document.createElement('div');
    bw.className = 'ch-meta';
    bw.textContent = '-3 dB --   -20 dB --';

    root.append(title, dev, centre, level, bw);
    container.append(root);
    cardMap.set(ch.name, { root, dev, centre, level, bw });
  });
}

function updateCards(): void {
  const byName = new Map(lastMeasurements.map((m) => [m.name, m]));
  for (const ch of channels) {
    const refs = cardMap.get(ch.name);
    if (!refs) continue;
    refs.root.classList.toggle('zoomed', spanName === ch.name);
    const m = byName.get(ch.name);
    const sm = smoother.value(ch.name);
    if (m && m.present && sm !== null) {
      const off = sm - m.nominalMhz;
      const col = deviationColor(off, DEV_OK_MHZ, DEV_WARN_MHZ);
      refs.root.style.background = blendHex(col, PANEL_BG, 0.22);
      refs.dev.style.color = col;
      refs.dev.textContent = formatDeviation(off);
      refs.centre.textContent = `${sm.toFixed(2)} MHz`;
      refs.level.textContent = `peak ${m.peakDbm.toFixed(1)} dBFS   SNR ${m.snrDb.toFixed(1)} dB`;
      const b3 = m.bwDb3Mhz !== null ? m.bwDb3Mhz.toFixed(1) : '--';
      const b20 = m.bwDb20Mhz !== null ? m.bwDb20Mhz.toFixed(1) : '--';
      refs.bw.textContent = `-3 dB ${b3}   -20 dB ${b20} MHz`;
    } else {
      refs.root.style.background = PANEL_BG;
      const weak = Boolean(m && m.reason.startsWith('SNR') && Number.isFinite(m.snrDb) && m.snrDb >= 6);
      refs.dev.style.color = DEV_IDLE_COLOR;
      refs.dev.textContent = weak ? 'WEAK' : 'NO SIGNAL';
      refs.centre.textContent = sm !== null ? `${sm.toFixed(2)} MHz` : '----.-- MHz';
      if (m && m.peakMhz !== null && Number.isFinite(m.peakDbm)) {
        refs.level.textContent = `peak ${m.peakMhz.toFixed(2)} MHz ${m.peakDbm.toFixed(1)} dBFS`;
      } else {
        refs.level.textContent = 'peak --';
      }
      refs.bw.textContent = m ? m.reason : '';
    }
  }
}

// --- Toolbar builders ---
function rebuildGroupButtons(): void {
  const el = $('group-buttons');
  el.innerHTML = '';
  for (const [name, spec] of Object.entries(GROUPS)) {
    const b = document.createElement('button');
    b.className = 'btn' + (name === groupName ? ' active' : '');
    b.textContent = name;
    b.title = spec.replace(/,/g, ' ');
    b.onclick = () => selectGroup(name);
    el.append(b);
  }
}

function rebuildSpanButtons(): void {
  const el = $('span-buttons');
  el.innerHTML = '';

  const allBtn = document.createElement('button');
  allBtn.className = 'btn' + (spanName === 'ALL' ? ' active' : '');
  allBtn.textContent = 'ALL';
  allBtn.title = 'Sweep the current group span';
  allBtn.onclick = () => selectSpan('ALL');
  el.append(allBtn);

  channels.forEach((ch, idx) => {
    const b = document.createElement('button');
    b.className = 'btn' + (spanName === ch.name ? ' active' : '');
    b.textContent = ch.name;
    b.style.borderBottom = `2px solid ${colors[idx]}`;
    b.title = `Sweep ${ch.name} (${ch.freqMhz} MHz ±${MARGIN_MHZ} MHz)`;
    b.onclick = () => selectSpan(ch.name);
    el.append(b);
  });

  const fullBtn = document.createElement('button');
  fullBtn.className = 'btn' + (spanName === 'FULL' ? ' active' : '');
  fullBtn.textContent = 'FULL';
  fullBtn.title = `Full 5.8 GHz VTX bands A/B/E/F/R (${FULL_SPAN_MHZ[0]}–${FULL_SPAN_MHZ[1]} MHz)`;
  fullBtn.onclick = () => selectSpan('FULL');
  el.append(fullBtn);

  const fullLBtn = document.createElement('button');
  fullLBtn.className = 'btn' + (spanName === 'FULL+L' ? ' active' : '');
  fullLBtn.textContent = 'FULL+L';
  fullLBtn.title = `Full 5 GHz VTX bands including Lowband L1–L8 (${FULL_LOW_SPAN_MHZ[0]}–${FULL_LOW_SPAN_MHZ[1]} MHz)`;
  fullLBtn.onclick = () => selectSpan('FULL+L');
  el.append(fullLBtn);
}

function selectGroup(name: string): void {
  groupName = name;
  channels = parseChannels(GROUPS[name]);
  colors = rankColors(channels);
  spanName = 'ALL';
  rebuildGroupButtons();
  rebuildSpanButtons();
  rebuildCards();
  startActiveSweep();
}

function selectSpan(name: string): void {
  spanName = name;
  rebuildSpanButtons();
  startActiveSweep();
}

async function refreshControls(): Promise<void> {
  const dev = await getGrantedAdapter();
  const btnToggle = $<HTMLButtonElement>('btn-toggle');
  const btnGain = $<HTMLButtonElement>('btn-gain');
  const btnSim = $<HTMLButtonElement>('btn-sim');

  btnToggle.disabled = simActive || (!hwOpened && !(radio.isReady && dev));
  btnGain.disabled = !hwOpened;
  btnSim.classList.toggle('active', simActive);

  if (!hwOpened && !simActive) {
    const badge = $('conn-badge');
    badge.className = 'badge';
    badge.textContent = dev
      ? `USB ${dev.vendorId.toString(16).padStart(4, '0')}:${dev.productId.toString(16).padStart(4, '0')}`
      : 'disconnected';
  }
  if (openInfo) {
    $<HTMLInputElement>('inp-gain').max = String(Math.floor(openInfo.gainMax));
  }
  const bw80Btn = document.querySelector<HTMLButtonElement>('#mode-buttons button[data-mode="bw80"]');
  if (bw80Btn) {
    const unsupported = Boolean(openInfo && openInfo.gappedMinRateSel > 0);
    bw80Btn.disabled = unsupported;
    bw80Btn.title = unsupported
      ? 'BW80 (80 MS/s) is not supported on RTL8812CU/EU (use BW40)'
      : '80 MS/s BW80 Gapped (faster, works on USB 2/3)';
  }
}

// --- Event bindings ---
$('btn-usb').onclick = async () => {
  try {
    const dev = await requestAdapter();
    setStatus(
      `USB granted: ${dev.productName ?? 'Adapter'} (${dev.vendorId.toString(16)}:${dev.productId.toString(16)})`,
    );
    await refreshControls();
    if (!hwOpened && !simActive && radio.isReady) {
      setStatus('opening adapter (2–5 s)…');
      radio.open(gainDb);
    }
  } catch (e) {
    setStatus(`USB connect cancelled: ${String(e)}`);
  }
};

$('btn-toggle').onclick = () => {
  if (hwOpened) {
    radio.close();
  } else {
    setStatus('opening adapter (2–5 s)…');
    radio.open(gainDb);
  }
};

$('btn-sim').onclick = () => {
  if (simActive) {
    sim.stop();
    simActive = false;
    $('conn-badge').textContent = 'disconnected';
    $('conn-badge').className = 'badge';
    setStatus('simulator stopped');
  } else {
    if (hwOpened) radio.close();
    simActive = true;
    $('conn-badge').textContent = 'SIM';
    $('conn-badge').className = 'badge sim';
    startActiveSweep();
  }
  refreshControls();
};

document.querySelectorAll<HTMLButtonElement>('#mode-buttons button').forEach((btn) => {
  btn.onclick = () => {
    const next = btn.dataset.mode as SweepMode;
    if (next === sweepMode) return;
    sweepMode = next;
    document
      .querySelectorAll('#mode-buttons button')
      .forEach((b) => b.classList.toggle('active', b === btn));
    if (hwOpened) startActiveSweep();
  };
});

$<HTMLSelectElement>('sel-path').onchange = (ev) => {
  pathMode = Number((ev.target as HTMLSelectElement).value) as PathMode;
  if (hwOpened) radio.setPath(pathMode);
};

$('btn-gain').onclick = () => {
  gainDb = Number($<HTMLInputElement>('inp-gain').value);
  if (hwOpened) radio.setGain(gainDb);
};

$<HTMLInputElement>('inp-gain').onchange = () => {
  gainDb = Number($<HTMLInputElement>('inp-gain').value);
};

$('btn-pause').onclick = () => {
  paused = !paused;
  $('btn-pause').classList.toggle('active', paused);
};

$<HTMLInputElement>('chk-hold').onchange = (ev) => {
  plotConfig.showPeakHold = (ev.target as HTMLInputElement).checked;
  renderAll();
};

$('btn-clear').onclick = () => {
  averager.reset();
  smoother.reset();
  peakHold = null;
  view.clearWaterfall();
  renderAll();
};

$<HTMLInputElement>('chk-hops').onchange = (ev) => {
  plotConfig.showHops = (ev.target as HTMLInputElement).checked;
  renderAll();
};

$<HTMLInputElement>('inp-snr').onchange = (ev) => {
  minSnrDb = Number((ev.target as HTMLInputElement).value);
};

$<HTMLInputElement>('inp-avg').onchange = (ev) => {
  avgSec = Math.max(0, Number((ev.target as HTMLInputElement).value));
  averager.windowS = avgSec;
};

const syncRangeInputs = () => {
  const yAuto = $<HTMLInputElement>('chk-y-auto').checked;
  plotConfig.yAuto = yAuto;
  $<HTMLInputElement>('inp-y-min').disabled = yAuto;
  $<HTMLInputElement>('inp-y-max').disabled = yAuto;
  plotConfig.yMin = Number($<HTMLInputElement>('inp-y-min').value);
  plotConfig.yMax = Number($<HTMLInputElement>('inp-y-max').value);

  const wfAuto = $<HTMLInputElement>('chk-wf-auto').checked;
  plotConfig.wfAuto = wfAuto;
  $<HTMLInputElement>('inp-wf-min').disabled = wfAuto;
  $<HTMLInputElement>('inp-wf-max').disabled = wfAuto;
  plotConfig.wfMin = Number($<HTMLInputElement>('inp-wf-min').value);
  plotConfig.wfMax = Number($<HTMLInputElement>('inp-wf-max').value);
  renderAll();
};

for (const id of ['chk-y-auto', 'inp-y-min', 'inp-y-max', 'chk-wf-auto', 'inp-wf-min', 'inp-wf-max']) {
  $(id).onchange = syncRangeInputs;
}

$('btn-csv').onclick = () => {
  if (!csvRecording) {
    csvRecording = true;
    csvT0 = performance.now() / 1000;
    csvLastT = 0;
    csvLines = ['elapsed_s,channel,nominal_mhz,centre_mhz,offset_mhz,peak_dbfs,snr_db,bw3_mhz,bw20_mhz'];
    $('btn-csv').classList.add('recording');
    $('btn-csv').textContent = 'CSV Stop';
  } else {
    csvRecording = false;
    $('btn-csv').classList.remove('recording');
    $('btn-csv').textContent = 'CSV Rec';
    const blob = new Blob([csvLines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fpv-band-monitor-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
};

const modal = $<HTMLDialogElement>('guide-modal');
$('btn-guide').onclick = () => modal.showModal();
$('btn-guide-close').onclick = () => modal.close();
modal.onclick = (ev) => {
  if (ev.target === modal) modal.close();
};

window.addEventListener('resize', () => renderAll());

for (const canvasId of ['spec-canvas', 'wf-canvas']) {
  const cv = $<HTMLCanvasElement>(canvasId);
  cv.addEventListener('mousemove', (ev) => {
    view.setHoverMhz(view.clientXToMhz(cv, ev.clientX, grid));
    renderAll();
  });
  cv.addEventListener('mouseleave', () => {
    view.setHoverMhz(null);
    renderAll();
  });
}

navigator.usb?.addEventListener('connect', () => refreshControls());
navigator.usb?.addEventListener('disconnect', () => refreshControls());

// Boot
rebuildGroupButtons();
rebuildSpanButtons();
rebuildCards();
renderAll();
radio.init();
refreshControls();
