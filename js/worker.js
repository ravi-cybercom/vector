// Runs the engine off the main thread. Colour separation is cached, so moving a
// fitting slider only redoes the fitting.
import { segment, trace } from './engine/index.js';

let image = null, key = '', seg = null;
self.onmessage = ({ data: m }) => {
  if (m.image) { image = m.image; key = ''; }
  try {
    const k = JSON.stringify(m.segment);
    if (k !== key) { seg = segment(image, m.segment); key = k; }
    self.postMessage({ id: m.id, result: trace(seg, m.trace) });
  } catch (e) {
    key = '';
    self.postMessage({ id: m.id, error: e?.message || String(e) });
  }
};
