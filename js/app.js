import { Viewer } from './viewer.js';
import { DEFAULTS } from './export/scene.js';
import { buildScene, countNodes, exportFile } from './export/index.js';

const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const MAX_BYTES = 30 * 1024 * 1024, MAX_PIXELS = 3_000_000;

const PRESETS = {
  auto: { segment: { colors: 0, denoise: 1, minArea: 5 }, trace: { tolerance: 0.3 } },
  logo: { segment: { colors: 0, denoise: 1, minArea: 12 }, trace: { tolerance: 0.45 } },
  line: { segment: { colors: 2, denoise: 2, minArea: 12 }, trace: { tolerance: 0.4 } },
  photo: { segment: { colors: 32, denoise: 2, minArea: 25 }, trace: { tolerance: 0.6 } },
};
const EXPORTS = {
  edit: { drawStyle: 'fill', stacking: 'cutouts', groupBy: 'none', gapFill: true, strokeOverride: false, strokeWidth: 1 },
  web: { drawStyle: 'fill', stacking: 'stacked', groupBy: 'color', gapFill: true, strokeOverride: false, strokeWidth: 1 },
  cut: { drawStyle: 'edges', stacking: 'cutouts', groupBy: 'none', gapFill: false, strokeOverride: true, strokeColor: '#ff0000', strokeWidth: 0.1 },
};
const noEdits = () => ({ palette: {}, regions: {}, merges: [], corners: {}, bg: 'keep' });
const fresh = () => ({ preset: 'auto', crop: null, segment: { ...PRESETS.auto.segment }, trace: { tolerance: 0.3, shapes: true, symmetry: true, cornerAngle: 48, cornerRadius: 0 }, edits: noEdits() });

let source = null; // { bitmap, width, height, name }
let work = null; // the cropped, size-limited image being traced
let st = fresh(), past = [], future = [], result = null, tab = 'trace';
let ex = structuredClone(DEFAULTS);

// ---- Worker -------------------------------------------------------------
class Tracer {
  constructor() { this.n = 0; this.start(); }
  start() {
    this.w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.w.onmessage = ({ data }) => { const p = this.wait; if (!p || data.id !== p.id) return; this.wait = null; data.error ? p.no(new Error(data.error)) : p.ok(data.result); };
    this.w.onerror = (e) => { const p = this.wait; this.wait = null; p?.no(new Error(e.message || 'The tracing engine could not start.')); };
  }
  /** Runs a trace. A newer call replaces an unfinished one, which then resolves to null. */
  run(image, segment, trace) {
    if (this.wait) { this.wait.ok(null); this.wait = null; this.w.terminate(); this.start(); this.sent = null; }
    return new Promise((ok, no) => {
      this.wait = { id: ++this.n, ok, no };
      this.w.postMessage({ id: this.n, image: this.sent === image ? undefined : image, segment, trace });
      this.sent = image;
    });
  }
}
const tracer = new Tracer();

// ---- Views --------------------------------------------------------------
const demo = new Viewer($('#demo'), { interactive: false });
demo.pad = 10;
demo.onSplit = (v) => { $('#demoSplit').value = v * 100; };
$('#demoSplit').addEventListener('input', (e) => demo.setSplit(e.target.value / 100));
const view = new Viewer($('#view'), { onPick: pick });
view.mode = 'vector';

let toastTimer;
function toast(text) { const t = $('#toast'); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 6000); }

function pixels(bitmap, sx, sy, sw, sh) {
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (sw * sh))), w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(bitmap, sx, sy, sw, sh, 0, 0, w, h);
  return { canvas: c, image: { data: x.getImageData(0, 0, w, h).data, width: w, height: h }, scaled: k < 1 };
}

// ---- Opening images -----------------------------------------------------
async function open(blob, name) {
  if (blob.size > MAX_BYTES) return toast('That file is over 30 MB. Save a smaller copy and try again.');
  let bitmap;
  try { bitmap = await createImageBitmap(blob); } catch { return toast('That file could not be read as an image. Use a PNG, JPG, GIF, BMP or WebP file.'); }
  source = { bitmap, width: bitmap.width, height: bitmap.height, name: name.replace(/\.[^.]+$/, '') || 'image' };
  st = fresh(); past = []; future = []; result = null;
  $('#landing').hidden = true; $('.site-nav').hidden = true; $('#editor').hidden = false; $('.edit-nav').hidden = false;
  document.body.classList.add('editing');
  $('#fileName').textContent = name;
  scrollTo(0, 0);
  if (location.hash !== '#edit') history.pushState(null, '', '#edit');
  setTab('trace'); setView('vector');
  loadWork();
  sync();
  retrace();
}
function loadWork() {
  const c = st.crop || { x: 0, y: 0, w: source.width, h: source.height };
  work = pixels(source.bitmap, c.x, c.y, c.w, c.h);
  work.key = JSON.stringify(st.crop);
  result = null;
  view.setImage(work.canvas, work.image.width, work.image.height);
}
function close() {
  if (view.cropping) endCrop();
  $('#editor').hidden = true; $('.edit-nav').hidden = true; $('#landing').hidden = false; $('.site-nav').hidden = false;
  document.body.classList.remove('editing');
}
const choose = () => { $('#file').value = ''; $('#file').click(); };
$('#choose').onclick = $('#newImage').onclick = choose;
$('#file').onchange = (e) => e.target.files[0] && open(e.target.files[0], e.target.files[0].name);
$('#home').onclick = (e) => { e.preventDefault(); history.pushState(null, '', location.pathname); close(); };
addEventListener('popstate', () => { if (location.hash === '#edit' && source) { $('#landing').hidden = true; $('.site-nav').hidden = true; $('#editor').hidden = false; $('.edit-nav').hidden = false; document.body.classList.add('editing'); } else if (!$('#editor').hidden) close(); });
addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])].find((q) => q.type.startsWith('image/')); if (f) open(f, f.name || 'pasted.png'); });
let depth = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { depth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); const f = e.dataTransfer.files[0]; if (f) open(f, f.name); });

const SAMPLES = [['lighthouse.png', 'Lighthouse badge'], ['teapot.png', 'Teapot'], ['cactus.png', 'Cactus, no background', 1], ['paper-plane.png', 'Paper plane sketch', 1], ['tiles.png', 'Tile pattern'], ['dunes.jpg', 'Desert dunes']];
for (const [file, label, fit] of SAMPLES) {
  const b = document.createElement('button'), i = new Image();
  i.src = `samples/${file}`; i.alt = '';
  if (fit) b.dataset.fit = '';
  b.append(i, label);
  b.onclick = async () => { const r = await fetch(`samples/${file}`); r.ok ? open(await r.blob(), file) : toast('The sample could not be loaded. Reload the page and try again.'); };
  $('#sampleList').append(b);
}

// ---- Tracing and history ------------------------------------------------
async function retrace() {
  if (work.key !== JSON.stringify(st.crop)) loadWork();
  $('#busy').hidden = false; $('#download').disabled = $('#copy').disabled = true;
  const t0 = performance.now();
  try {
    const r = await tracer.run(work.image, st.segment, { ...st.trace, corners: st.edits.corners, merges: st.edits.merges });
    if (!r) return;
    result = r; result.ms = performance.now() - t0;
    $('#busy').hidden = true;
    refresh();
  } catch (e) {
    $('#busy').hidden = true;
    toast(`This image could not be traced (${e.message}). Try cropping it or using fewer colours.`);
  }
}

/** Background removal is stored as a choice and turned into hidden shapes or colours here. */
function edits() {
  const e = st.edits, bg = result.background;
  if (e.bg === 'around') return { palette: e.palette, regions: { ...Object.fromEntries(bg.regions.map((id) => [id, null])), ...e.regions } };
  if (e.bg === 'all') return { palette: { ...e.palette, [bg.color]: null }, regions: e.regions };
  return e;
}

function refresh() {
  if (!result) return;
  view.selected = new Set([...view.selected].filter((id) => result.regions.some((r) => r.id === id)));
  view.setResult(result, ex, edits());
  const n = countNodes(view.scene);
  const extra = [result.stats.shapes && `${result.stats.shapes} exact shape${result.stats.shapes > 1 ? 's' : ''}`, result.stats.symmetric && `${result.stats.symmetric} mirrored`].filter(Boolean).join(', ');
  $('#status').textContent = `${work.image.width} × ${work.image.height} px${work.scaled ? ' (scaled down to 3 megapixels)' : ''} · ${n.shapes} shapes · ${n.nodes} points${extra ? ` · ${extra}` : ''} · traced in ${(result.ms / 1000).toFixed(1)} s`;
  $('#download').disabled = $('#copy').disabled = false;
  drawPalette(); shapeButtons(); sizeNote();
}

const snap = () => structuredClone(st);
let grouping = null;
/** Changes the state with an undo step. Quick repeats with the same tag count as one step. */
function change(fn, { tag = null, trace = true } = {}) {
  if (!tag || grouping !== tag) past.push(snap());
  grouping = tag;
  clearTimeout(change.t); change.t = setTimeout(() => { grouping = null; }, 900);
  future = [];
  fn(st);
  sync();
  if (trace) { clearTimeout(change.r); change.r = setTimeout(retrace, tag ? 140 : 0); } else refresh();
}
function step(from, to) {
  if (!from.length || view.cropping) return;
  to.push(snap()); st = from.pop(); grouping = null;
  view.selected.clear(); view.corner = null;
  sync(); retrace();
}
$('#undo').onclick = () => step(past, future);
$('#redo').onclick = () => step(future, past);
addEventListener('keydown', (e) => {
  if ($('#editor').hidden || /^(INPUT|SELECT)$/.test(e.target.tagName) && e.target.type === 'number') return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? step(future, past) : step(past, future); }
  else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); step(future, past); }
  else if (e.ctrlKey || e.metaKey || e.altKey) return;
  else if (k === '+' || k === '=') view.zoomAt(1.3); else if (k === '-') view.zoomAt(1 / 1.3); else if (k === '0') view.fit();
  else if (k === 'escape') { if (view.cropping) endCrop(); else { view.selected.clear(); view.draw(); shapeButtons(); } }
  else if ((k === 'delete' || k === 'backspace') && view.selected.size) { e.preventDefault(); $('#shapeRemove').click(); }
});

// ---- Controls -----------------------------------------------------------
const LABEL = {
  colors: (v) => (v > 1 ? v : 'Automatic'), denoise: (v) => ['Off', 'Light', 'Medium', 'Strong'][v], minArea: (v) => (v ? `${v} px` : 'Keep all'),
  tolerance: (v) => `${(+v).toFixed(2)} px`, cornerAngle: (v) => `${v}°`, cornerRadius: (v) => (+v ? `${v} px` : 'Off'),
};
function sync() {
  $('#preset').value = st.preset;
  for (const i of $$('[data-seg]')) { const k = i.dataset.seg, v = k === 'colors' ? Math.max(1, st.segment.colors) : st.segment[k]; i.value = v; i.previousElementSibling.textContent = LABEL[k](v); }
  for (const i of $$('[data-trace]')) { const k = i.dataset.trace; if (i.type === 'checkbox') i.checked = st.trace[k]; else { i.value = st.trace[k]; i.previousElementSibling.textContent = LABEL[k](st.trace[k]); } }
  $(`[name=bg][value=${st.edits.bg}]`).checked = true;
  $('#undo').disabled = !past.length; $('#redo').disabled = !future.length;
  $('#uncrop').hidden = !st.crop; $('#cornerReset').disabled = !Object.keys(st.edits.corners).length;
}
/** New colour separation gives new shapes, so edits tied to the old ones are dropped. */
const reseg = (s) => { s.edits = { ...noEdits(), bg: s.edits.bg }; view.selected.clear(); view.corner = null; $('#oneCorner').hidden = true; };
$('#preset').onchange = (e) => change((s) => { const p = PRESETS[e.target.value]; s.preset = e.target.value; s.segment = { ...p.segment }; Object.assign(s.trace, p.trace); reseg(s); });
for (const i of $$('[data-seg]')) i.oninput = () => change((s) => { const k = i.dataset.seg; s.segment[k] = k === 'colors' && +i.value < 2 ? 0 : +i.value; reseg(s); }, { tag: i.dataset.seg });
for (const i of $$('[data-trace]')) i.oninput = () => change((s) => { s.trace[i.dataset.trace] = i.type === 'checkbox' ? i.checked : +i.value; }, { tag: i.type === 'checkbox' ? null : i.dataset.trace });

function setTab(name) {
  tab = name;
  for (const b of $$('[role=tab]')) { const on = b.id === `t-${name}`; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; $(`#${b.getAttribute('aria-controls')}`).hidden = !on; }
  view.showCorners = name === 'corners'; view.cursor = name === 'shapes' || name === 'corners' ? 'pointer' : null;
  if (name !== 'shapes') { view.selected.clear(); shapeButtons(); }
  if ((name === 'shapes' || name === 'corners') && view.mode === 'source') setView('vector');
  view.draw();
}
for (const b of $$('[role=tab]')) {
  b.onclick = () => setTab(b.id.slice(2));
  b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const all = $$('[role=tab]'), n = all[(all.indexOf(b) + d + all.length) % all.length]; n.focus(); n.click(); };
}
function setView(v) { view.mode = v; for (const b of $$('#views button')) { const on = b.dataset.view === v; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; } view.draw(); }
for (const b of $$('#views button')) {
  b.onclick = () => setView(b.dataset.view);
  b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const all = $$('#views button'), n = all[(all.indexOf(b) + d + all.length) % all.length]; n.focus(); n.click(); };
}
$('#zoomIn').onclick = () => view.zoomAt(1.4); $('#zoomOut').onclick = () => view.zoomAt(1 / 1.4); $('#zoomFit').onclick = () => view.fit();

// Crop
$('#crop').onclick = () => {
  if (st.crop) { view.setImage(source.bitmap, source.width, source.height); }
  else if (work.scaled) view.setImage(source.bitmap, source.width, source.height);
  view.cropping = true; view.crop = null; $('#cropBar').hidden = false; view.fit();
};
function endCrop() { view.cropping = false; view.crop = null; $('#cropBar').hidden = true; if (view.w !== work.image.width || view.h !== work.image.height) { view.setImage(work.canvas, work.image.width, work.image.height); refresh(); } view.draw(); }
$('#cropCancel').onclick = endCrop;
$('#cropApply').onclick = () => {
  const c = view.crop;
  if (!c || c.w < 4 || c.h < 4) return toast('Drag a box on the image first.');
  view.cropping = false; view.crop = null; $('#cropBar').hidden = true;
  change((s) => { s.crop = c; reseg(s); });
};
$('#uncrop').onclick = () => change((s) => { s.crop = null; reseg(s); });

// Colours
function drawPalette() {
  const area = new Map();
  for (const r of result.regions) area.set(r.color, (area.get(r.color) || 0) + r.area);
  const all = result.width * result.height;
  $('#palette').replaceChildren(...result.palette.map((c, i) => ({ c, i, a: area.get(i) || 0 })).filter((q) => q.a && q.c.alpha).sort((p, q) => q.a - p.a).map(({ c, i, a }) => {
    const li = document.createElement('li'), on = document.createElement('input'), col = document.createElement('input'), name = document.createElement('span'), share = document.createElement('small');
    const set = st.edits.palette[i], hex = set || c.hex;
    on.type = 'checkbox'; on.checked = set !== null; on.setAttribute('aria-label', `Include ${hex}`);
    on.onchange = () => change((s) => { if (on.checked) delete s.edits.palette[i]; else s.edits.palette[i] = null; }, { trace: false });
    col.type = 'color'; col.value = hex; col.disabled = set === null; col.setAttribute('aria-label', `Change ${hex}`);
    col.oninput = () => { name.textContent = col.value; clearTimeout(drawPalette.t); };
    col.onchange = () => change((s) => { s.edits.palette[i] = col.value; }, { trace: false });
    name.textContent = hex; share.textContent = a / all < 0.001 ? 'under 0.1%' : `${((a / all) * 100).toFixed(1)}%`;
    li.append(on, col, name, share);
    return li;
  }));
}
for (const r of $$('[name=bg]')) r.onchange = () => change((s) => { s.edits.bg = r.value; }, { trace: false });

// Shapes and corners
function pick([x, y], e) {
  if (!result) return;
  if (tab === 'corners') {
    let best = null, bd = 14 / view.zoom;
    for (const c of result.corners) { const d = Math.hypot(c.x - x, c.y - y); if (d < bd) { bd = d; best = c; } }
    view.corner = best?.key ?? null;
    $('#oneCorner').hidden = !best;
    if (best) { $('#cornerR').value = best.r; $('#oneCorner output').textContent = LABEL.cornerRadius(best.r); }
    return view.draw();
  }
  if (tab !== 'shapes') return;
  const id = view.regionAt(x, y);
  if (!(e.shiftKey || $('#multi').checked)) { const again = view.selected.size === 1 && view.selected.has(id); view.selected.clear(); if (again) { view.draw(); return shapeButtons(); } }
  if (id >= 0) view.selected.has(id) ? view.selected.delete(id) : view.selected.add(id);
  view.draw(); shapeButtons();
}
const colorOf = (id) => { const r = result.regions.find((q) => q.id === id), e = edits(); return e.regions[id] ?? e.palette[r.color] ?? result.palette[r.color].hex; };
function shapeButtons() {
  const n = view.selected.size;
  $('#shapeColor').disabled = $('#shapeRemove').disabled = $('#shapeClear').disabled = !n; $('#shapeMerge').disabled = n < 2;
  $('#shapeHint').textContent = n ? `${n} shape${n > 1 ? 's' : ''} selected.` : 'Click a shape in the image. Hold Shift, or turn on the box below, to select several.';
  if (n) $('#shapeColor').value = colorOf([...view.selected][0]);
}
$('#shapeColor').onchange = (e) => change((s) => { for (const id of view.selected) s.edits.regions[id] = e.target.value; }, { trace: false });
$('#shapeRemove').onclick = () => { change((s) => { for (const id of view.selected) s.edits.regions[id] = null; view.selected.clear(); }, { trace: false }); };
$('#shapeClear').onclick = () => { view.selected.clear(); view.draw(); shapeButtons(); };
$('#shapeMerge').onclick = () => {
  const ids = [...view.selected], set = new Set(ids);
  // Shapes that don't touch would only share a colour, so say so instead.
  const seen = new Set([ids[0]]), todo = [ids[0]];
  while (todo.length) { const a = todo.pop(); for (const c of result.chains) for (const [p, q] of [[c.left, c.right], [c.right, c.left]]) if (p === a && set.has(q) && !seen.has(q)) { seen.add(q); todo.push(q); } }
  if (seen.size < ids.length) return toast('Only shapes that touch each other can be merged. To match separate shapes, recolour them.');
  change((s) => { s.edits.merges.push(ids); view.selected = new Set([ids[0]]); });
};
$('#cornerR').oninput = (e) => { const k = view.corner, v = +e.target.value; if (!k) return; $('#oneCorner output').textContent = LABEL.cornerRadius(v); change((s) => { s.edits.corners[k] = v; }, { tag: `c${k}` }); };
$('#cornerReset').onclick = () => change((s) => { s.edits.corners = {}; view.corner = null; $('#oneCorner').hidden = true; });

// ---- Export -------------------------------------------------------------
function syncExport() {
  $(`[name=format][value=${ex.format}]`).checked = true;
  for (const i of $$('[data-ex]')) i.type === 'checkbox' ? (i.checked = ex[i.dataset.ex]) : (i.value = ex[i.dataset.ex]);
  for (const i of $$('[data-curve]')) i.checked = ex.curves[i.dataset.curve];
  for (const d of $$('[data-for]')) d.hidden = d.dataset.for !== ex.format;
  for (const d of $$('[data-size]')) d.hidden = !d.dataset.size.split(' ').includes(ex.sizeMode);
  for (const d of $$('[data-draw]')) d.hidden = !d.dataset.draw.split(' ').includes(ex.drawStyle);
  $('#download').textContent = `Download ${ex.format.toUpperCase()}`; $('#copy').hidden = ex.format !== 'svg';
  if (result) { refresh(); }
}
function sizeNote() {
  const s = buildScene(result, { ...ex, drawStyle: 'edges' }, {}), k = { px: 1, in: ex.dpi, cm: ex.dpi / 2.54, mm: ex.dpi / 25.4 }[ex.unit], p = ex.format === 'png' ? ex.pngScale : 1;
  const f = (v) => +v.toFixed(2);
  $('#sizeNote').textContent = p > 1 || ex.format === 'png' ? `The PNG will be ${Math.round(s.width * p)} × ${Math.round(s.height * p)} pixels.` : `The file will be ${f(s.width / k)} × ${f(s.height / k)} ${ex.unit}.`;
}
for (const r of $$('[name=format]')) r.onchange = () => { ex.format = r.value; syncExport(); };
for (const i of $$('[data-ex]')) i.onchange = () => {
  const k = i.dataset.ex;
  if (i.type === 'checkbox') ex[k] = i.checked;
  else if ('num' in i.dataset) { const v = +i.value; if (!(v > 0) && !(v === 0 && ['gapWidth', 'width', 'height'].includes(k))) { i.value = ex[k]; return; } ex[k] = v; } else ex[k] = i.value;
  if (k === 'sizeMode' && result) {
    // Start boxes at the current size so the numbers mean something.
    const u = { px: 1, in: ex.dpi, cm: ex.dpi / 2.54, mm: ex.dpi / 25.4 }[ex.unit];
    if (!ex.width) ex.width = +(result.width / u).toFixed(2);
    if (!ex.height) ex.height = +(result.height / u).toFixed(2);
  }
  if (k in EXPORTS.edit) $('#exPreset').value = 'custom';
  syncExport();
};
for (const i of $$('[data-curve]')) i.onchange = () => { ex.curves[i.dataset.curve] = i.checked; syncExport(); };
$('#exPreset').onchange = (e) => { Object.assign(ex, EXPORTS[e.target.value]); syncExport(); };

$('#download').onclick = async () => {
  try {
    const blob = await exportFile(result, ex, edits()), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${source.name}.${ex.format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    const kb = blob.size / 1024;
    toast(`Saved ${a.download} (${kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`}).`);
  } catch (e) { toast(e.message); }
};
$('#copy').onclick = async () => {
  try { await navigator.clipboard.writeText(await (await exportFile(result, ex, edits())).text()); toast('SVG code copied.'); } catch { toast('The browser blocked copying. Download the SVG instead.'); }
};

sync(); syncExport();

// The front-page picture is traced live by the same engine.
(async () => {
  try {
    const b = await createImageBitmap(await (await fetch('samples/lighthouse.png')).blob()), p = pixels(b, 0, 0, b.width, b.height);
    demo.setImage(b, b.width, b.height);
    demo.showNodes = true;
    const r = await tracer.run(p.image, PRESETS.auto.segment, { tolerance: 0.3 });
    if (r) demo.setResult(r, DEFAULTS, {});
  } catch { /* The page works without the demo. */ }
})();
