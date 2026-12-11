// SPDX-License-Identifier: GPL-2.0-only
// Hosts phase0_web.wasm and wsdr_bulkin.js in a dedicated module worker so
// libusb's proxied WebUSB calls and transferIn completions never block.
import createWsdr from './phase0_web.js';
import { wsdrBulkIn } from './wsdr_bulkin.js';

const queue = [];
let mod = null;
const log = (text) => self.postMessage({ t: 'log', text });
const handle = (m) => {
  if (m.t !== 'cmd') return;
  const p = mod.stringToNewUTF8(m.text);
  mod._wsdr_cmd(p);
  mod._free(p);
};
self.onmessage = ({ data }) => (mod ? handle(data) : queue.push(data));

try {
  let M = null;
  const m = await createWsdr({
    ...wsdrBulkIn(() => M, log),
    onEvent: (json) => self.postMessage({ t: 'ev', json }),
    print: log,
    printErr: log,
  });
  M = m;
  m._wsdr_init();
  mod = m;
  self.postMessage({ t: 'ready' });
  for (const q of queue.splice(0)) handle(q);
} catch (e) {
  self.postMessage({ t: 'fatal', msg: String(e?.message ?? e) });
}
