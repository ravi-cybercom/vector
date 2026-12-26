import { Viewer } from './viewer.js';
import { calm, drawStrokes, paperOf } from './draw.js';
import { DEFAULTS } from './export/scene.js';
import { Tracer } from './tracer.js';
import { zip } from './zip.js';
import { startLanguages } from './i18n.js';
import { PIXEL, buildScene, countNodes, exportFile } from './export/index.js';

const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const MAX_BYTES = 30 * 1024 * 1024, PREF_KEY = 'pathloom-preferences';
const prefs = { detail: 'medium', max: '3', crop: true };
try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY)) || {}); } catch { /* Storage can be blocked; defaults still work. */ }

const PRESETS = {
  auto: { denoise: 1, colors: 0 }, photo: { denoise: 1, colors: 'unlimited' }, blended: { denoise: 1, colors: 0 }, hard: { denoise: 0, colors: 0 }, scan: { denoise: 2, colors: 2 }, ink: { denoise: 1, colors: 0 },
};
const EXPORTS = {
  edit: { drawStyle: 'fill', stacking: 'cutouts', groupBy: 'none', gapFill: true, strokeOverride: false, strokeWidth: 1 },
  web: { drawStyle: 'fill', stacking: 'stacked', groupBy: 'color', gapFill: true, strokeOverride: false, strokeWidth: 1 },
  cut: { drawStyle: 'edges', stacking: 'cutouts', groupBy: 'none', gapFill: false, strokeOverride: true, strokeColor: '#ff0000', strokeWidth: 0.1 },
};
const noEdits = () => ({ palette: {}, alpha: {}, regions: [], merges: [], retouch: [], corners: {}, bg: 'keep' });
const fresh = () => ({ type: 'auto', mode: 'auto', crop: null, drawing: [], segment: { type: 'auto', detail: prefs.detail, colors: 0, denoise: 1, minArea: null, palette: null, inkLevel: 50, gradients: true }, trace: { tolerance: 0.3, shapes: true, symmetry: true, cornerAngle: 48, cornerRadius: 0 }, edits: noEdits() });

let source = null; // { bitmap, width, height, name }
let work = null; // the cropped, size-limited image being traced
let st = fresh(), past = [], future = [], result = null, tab = 'trace';
let ex = structuredClone(DEFAULTS);

// ---- Worker -------------------------------------------------------------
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
  const k = Math.min(1, Math.sqrt((prefs.max * 1e6) / (sw * sh))), w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(bitmap, sx, sy, sw, sh, 0, 0, w, h);
  return { canvas: c, image: imageOf(c), scaled: k < 1 };
}
const imageOf = (c) => ({ data: c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height });

// ---- Opening images -----------------------------------------------------
async function open(blob, name) {
  if (blob.size > MAX_BYTES) return toast('That file is over 30 MB. Save a smaller copy and try again.');
  let bitmap;
  try { bitmap = await createImageBitmap(blob); } catch { return toast('That file could not be read as an image. Use a PNG, JPG, GIF, BMP or WebP file.'); }
  source = { bitmap, width: bitmap.width, height: bitmap.height, name: name.replace(/\.[^.]+$/, '') || 'image' };
  st = fresh(); penSet = false; pen = 'pen'; judged.clear(); past = []; future = []; result = null;
  $('#landing').hidden = true; $('.site-nav').hidden = true; $('#editor').hidden = false; $('.edit-nav').hidden = false;
  document.body.classList.add('editing');
  $('#fileName').textContent = name;
  scrollTo(0, 0);
  if (location.hash !== '#edit') history.pushState(null, '', '#edit');
  setTab('trace'); setView('vector');
  loadWork();
  sync();
  if (work.scaled && prefs.crop) { $('#crop').click(); toast(`This image is over ${prefs.max} megapixels. Crop it to keep full detail, or cancel to use a smaller copy.`); } else retrace();
}
function loadWork() {
  const c = st.crop || { x: 0, y: 0, w: source.width, h: source.height };
  work = pixels(source.bitmap, c.x, c.y, c.w, c.h);
  work.key = JSON.stringify(st.crop);
  work.base = work.canvas; work.at = { x: c.x, y: c.y, k: work.image.width / c.w }; work.drawing = [];
  work.paper = paperOf(work.image);
  result = null;
  redraw();
  view.setImage(work.canvas, work.image.width, work.image.height);
}
/** Puts the pencil and eraser strokes on the picture. Returns false when they are there already. */
function redraw() {
  const a = st.drawing, b = work.drawing;
  if (a.length === b.length && a.every((op, i) => op === b[i])) return false;
  // Added strokes go on top of what is there; anything else starts over from the opened picture.
  const more = a.length > b.length && b.every((op, i) => op === a[i]) && !a.slice(b.length).some((op) => op.k === 'restore');
  work.canvas = drawStrokes(more ? work.canvas : work.base, more ? a.slice(b.length) : a, work.at);
  work.image = imageOf(work.canvas); work.drawing = [...a];
  return true;
}
/** The whole opened picture with its strokes, for choosing a crop. */
function fullPicture() {
  if (!st.drawing.length) return source.bitmap;
  const c = document.createElement('canvas');
  c.width = source.width; c.height = source.height; c.getContext('2d').drawImage(source.bitmap, 0, 0);
  return drawStrokes(c, st.drawing, { x: 0, y: 0, k: 1 });
}
function close() {
  if (view.cropping) endCrop();
  $('#editor').hidden = true; $('.edit-nav').hidden = true; $('#landing').hidden = false; $('.site-nav').hidden = false;
  document.body.classList.remove('editing');
}
const choose = () => { $('#file').value = ''; $('#file').click(); };
$('#choose').onclick = $('#newImage').onclick = choose;
$('#file').onchange = (e) => openFiles(e.target.files);
$('#home').onclick = (e) => { e.preventDefault(); history.pushState(null, '', location.pathname); close(); };
addEventListener('popstate', () => { if (location.hash === '#edit' && source) { $('#landing').hidden = true; $('.site-nav').hidden = true; $('#editor').hidden = false; $('.edit-nav').hidden = false; document.body.classList.add('editing'); } else if (!$('#editor').hidden) close(); });
addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])].find((q) => q.type.startsWith('image/')); if (f) open(f, f.name || 'pasted.png'); });
let depth = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { depth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); openFiles(e.dataTransfer.files); });

const SAMPLES = [['lighthouse.png', 'Lighthouse badge'], ['teapot.png', 'Teapot'], ['cactus.png', 'Cactus, no background', 1], ['paper-plane.png', 'Paper plane sketch', 1], ['tiles.png', 'Tile pattern'], ['dunes.jpg', 'Desert dunes']];
for (const [file, label, fit] of SAMPLES) {
  const b = document.createElement('button'), i = new Image();
  i.src = `samples/${file}`; i.alt = '';
  if (fit) b.dataset.fit = '';
  b.append(i, label);
  b.onclick = async () => { const r = await fetch(`samples/${file}`); r.ok ? open(await r.blob(), file) : toast('The sample could not be loaded. Reload the page and try again.'); };
  $('#sampleList').append(b);
}

const engineOpts = (s) => { const o = { ...s }; if (o.minArea === null) delete o.minArea; if (!o.palette?.length) delete o.palette; return o; };

// ---- Tracing and history ------------------------------------------------
const judged = new Map(); // what earlier traces found, by crop and settings
async function retrace() {
  if (work.key !== JSON.stringify(st.crop)) loadWork(); else if (redraw()) view.replaceImage(work.canvas);
  $('#busy').hidden = false; $('#download').disabled = $('#copy').disabled = true;
  const t0 = performance.now();
  try {
    // After drawing, the picture as a whole is still treated as it was before.
    const key = `${work.key} ${prefs.max} ${JSON.stringify(st.segment)}`, like = st.drawing.length ? judged.get(key) : undefined;
    const r = await tracer.run(work.image, engineOpts(like ? { ...st.segment, like } : st.segment), { ...st.trace, corners: st.edits.corners, merges: st.edits.merges, retouch: st.edits.retouch });
    if (!r) return;
    result = r; result.ms = performance.now() - t0;
    if (!judged.has(key)) judged.set(key, r.traits);
    keepColors();
    $('#busy').hidden = true;
    refresh();
  } catch (e) {
    $('#busy').hidden = true;
    toast(`This image could not be traced (${e.message}). Try cropping it or using fewer colours.`);
  }
}

/** Strokes can change the order of the colours, so colour changes are moved to where their colour is now. */
function keepColors() {
  const was = st.colors;
  if (!was) return;
  delete st.colors;
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)), moved = (map) => Object.fromEntries(Object.entries(map).flatMap(([i, v]) => {
    let best = -1, bd = 24;
    if (was[i]) result.palette.forEach((c, j) => { const d = Math.hypot(...rgb(c.hex).map((q, n) => q - rgb(was[i].hex)[n]), (c.alpha - was[i].alpha) * 255); if (d < bd) { bd = d; best = j; } });
    return best < 0 ? [] : [[best, v]];
  }));
  st.edits.palette = moved(st.edits.palette); st.edits.alpha = moved(st.edits.alpha);
}

/** Background removal is stored as a choice and turned into hidden shapes or colours here. */
function edits() {
  const e = st.edits, bg = result.background;
  if (e.bg === 'around') return { ...e, hidden: bg.regions };
  if (e.bg === 'all') return { ...e, palette: { ...e.palette, [bg.color]: null } };
  return e;
}

function refresh() {
  if (!result) return;
  view.selected = new Set([...view.selected].filter((id) => result.regions.some((r) => r.id === id)));
  view.setResult(result, ex, edits());
  const n = countNodes(view.scene);
  const extra = [result.stats.shapes && `${result.stats.shapes} exact shape${result.stats.shapes > 1 ? 's' : ''}`, result.stats.symmetric && `${result.stats.symmetric} mirrored`].filter(Boolean).join(', ');
  $('#status').textContent = `${work.image.width} × ${work.image.height} px${work.scaled ? ` (scaled down to ${prefs.max} megapixels)` : ''} · ${n.shapes} shapes · ${n.nodes} points${extra ? ` · ${extra}` : ''} · traced in ${(result.ms / 1000).toFixed(1)} s`;
  $('#download').disabled = $('#copy').disabled = false;
  drawPalette(); shapeButtons(); sizeNote(); describe();
}

const snap = () => { const { drawing, ...rest } = st; return { ...structuredClone(rest), drawing: [...drawing] }; }; // Strokes never change, so steps share them.
let grouping = null;
/** Changes the state with an undo step. Quick repeats with the same tag count as one step. */
function change(fn, { tag = null, trace = true, wait } = {}) {
  if (!tag || grouping !== tag) past.push(snap());
  grouping = tag;
  clearTimeout(change.t); change.t = setTimeout(() => { grouping = null; }, 900);
  future = [];
  fn(st);
  sync();
  if (trace) { clearTimeout(change.r); change.r = setTimeout(retrace, wait ?? (tag ? 140 : 0)); } else refresh();
}
function step(from, to) {
  if (!from.length || view.cropping) return;
  to.push(snap()); st = from.pop(); grouping = null;
  view.selected.clear(); view.corner = null;
  clearTimeout(change.r); sync(); retrace();
}
$('#undo').onclick = () => step(past, future);
$('#redo').onclick = () => step(future, past);
addEventListener('keydown', (e) => {
  if ($('#editor').hidden || document.querySelector('dialog[open]') || e.target.tagName === 'SELECT' || e.target.type === 'number') return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? step(future, past) : step(past, future); }
  else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); step(future, past); }
  else if (e.ctrlKey || e.metaKey || e.altKey) return;
  else if (k === ' ') { if (view.brush && e.target.tagName !== 'BUTTON') { e.preventDefault(); view.held = true; } }
  else if (tab === 'draw' && (k === 'b' || k === 'e')) setPen(k === 'b' ? 'pen' : 'erase');
  else if (tab === 'draw' && (k === '[' || k === ']')) { const s = $('#penSize'); s.value = +s.value + (k === ']' ? 1 : -1) * (+s.value < 10 ? 1 : 4); s.oninput(); }
  else if (k === 'o') { view.flip = true; view.draw(); }
  else if (k === '+' || k === '=') view.zoomAt(1.3); else if (k === '-') view.zoomAt(1 / 1.3); else if (k === '0') view.fit();
  else if (k === 'escape') { if (view.cropping) endCrop(); else { view.selected.clear(); view.draw(); shapeButtons(); } }
  else if ((k === 'delete' || k === 'backspace') && view.selected.size) { e.preventDefault(); $('#shapeRemove').click(); }
});

addEventListener('keyup', (e) => { if (e.key === ' ') view.held = false; if (e.key.toLowerCase() === 'o') { view.flip = false; view.draw(); } });

// ---- Controls -----------------------------------------------------------
const LABEL = {
  inkLevel: (v) => `${v}%`,
  minArea: (v) => (v === null ? 'Automatic' : `${v} px`),
  tolerance: (v) => `${(+v).toFixed(2)} px`, cornerAngle: (v) => `${v}°`, cornerRadius: (v) => (+v ? `${v} px` : 'Off'),
};
function sync() {
  $('[data-pick=type]').value = st.type; $('[data-pick=detail]').value = st.segment.detail; $('[data-pick=quality]').value = st.segment.denoise;
  $('#colorMode').value = st.mode; $('#colorRow').hidden = st.type === 'ink'; $('#inkRow').hidden = st.type !== 'ink'; $('#gradRow').hidden = !['auto', 'blended'].includes(st.segment.type) || !['auto', 'unlimited'].includes(st.mode); $('#ink').setAttribute('aria-pressed', st.type === 'ink'); $('#countRow').hidden = st.mode !== 'count'; $('#mine').hidden = st.mode !== 'mine';
  if (st.mode === 'count') { $('#count').value = st.segment.colors; $('#countRow output').textContent = st.segment.colors; }
  if (st.mode === 'mine') drawMine();
  for (const i of $$('[data-seg]')) { const k = i.dataset.seg, v = st.segment[k]; if (i.type === 'checkbox') { i.checked = v; continue; } i.value = v ?? 0; i.previousElementSibling.textContent = LABEL[k](v); }
  $('#retouchClear').disabled = !st.edits.retouch.length; $('#drawClear').disabled = !st.drawing.length;
  for (const i of $$('[data-trace]')) { const k = i.dataset.trace; if (i.type === 'checkbox') i.checked = st.trace[k]; else { i.value = st.trace[k]; i.previousElementSibling.textContent = LABEL[k](st.trace[k]); } }
  $(`[name=bg][value=${st.edits.bg}]`).checked = true;
  $('#undo').disabled = !past.length; $('#redo').disabled = !future.length;
  $('#uncrop').hidden = !st.crop; $('#cornerReset').disabled = !Object.keys(st.edits.corners).length;
}
/** New colour separation gives new shapes, so edits tied to the old ones are dropped. */
const reseg = (s) => { s.edits = { ...noEdits(), bg: s.edits.bg }; view.selected.clear(); view.corner = null; $('#oneCorner').hidden = true; };
function setType(s, type) {
  const p = PRESETS[type];
  s.type = type; s.segment.type = type === 'scan' ? 'blended' : type; s.segment.flatten = type === 'scan'; s.segment.denoise = p.denoise; s.segment.colors = p.colors; s.segment.palette = null;
  s.mode = p.colors === 'unlimited' ? 'unlimited' : p.colors ? 'count' : 'auto';
}
const hexes = () => result.palette.filter((c) => c.alpha).map((c) => c.hex);
/** The colours that cover most of the image, for a starting palette. */
function topColors(max) {
  if (!result.unlimited) return hexes().slice(0, max);
  const out = [], rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  for (const near of [60, 34, 18]) for (const r of [...result.regions].sort((a, b) => b.area - a.area)) {
    const c = result.palette[r.color];
    if (out.length < max && c.alpha && out.every((o) => Math.hypot(...rgb(o).map((v, i) => v - rgb(c.hex)[i])) > near)) out.push(c.hex);
  }
  return out;
}
const asPalette = (list) => { const p = list.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))); if (result?.palette.some((c) => !c.alpha)) p.push([0, 0, 0, 0]); return p; };
const isClear = (c) => c.length > 3 && c[3] === 0, hexOf = (c) => `#${c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
$('[data-pick=type]').onchange = (e) => change((s) => { setType(s, e.target.value); reseg(s); });
$('#ink').onclick = () => { if (result) change((s) => { setType(s, s.type === 'ink' ? 'auto' : 'ink'); reseg(s); }); };
$('[data-pick=detail]').onchange = (e) => change((s) => { s.segment.detail = e.target.value; reseg(s); });
$('[data-pick=quality]').onchange = (e) => change((s) => { s.segment.denoise = +e.target.value; reseg(s); });
$('#colorMode').onchange = (e) => {
  const m = e.target.value;
  if (!result) return sync();
  const count = Math.min(64, Math.max(2, result.unlimited ? 12 : hexes().length)), mine = asPalette(topColors(10));
  change((s) => { s.mode = m; s.segment.colors = m === 'unlimited' ? m : m === 'count' ? count : 0; s.segment.palette = m === 'mine' ? mine : null; reseg(s); });
};
$('#count').oninput = (e) => change((s) => { s.segment.colors = +e.target.value; reseg(s); }, { tag: 'count' });
function drawMine() {
  const list = st.segment.palette || [], shown = list.filter((c) => !isClear(c));
  $('#mineList').replaceChildren(...list.map((c, i) => {
    if (isClear(c)) return null;
    const li = document.createElement('li'), col = document.createElement('input'), x = document.createElement('button');
    col.type = 'color'; col.value = hexOf(c); col.setAttribute('aria-label', `Palette colour ${hexOf(c)}`);
    col.onchange = () => change((s) => { s.segment.palette[i] = asPalette([col.value])[0]; reseg(s); });
    x.textContent = '×'; x.setAttribute('aria-label', `Remove ${hexOf(c)}`); x.disabled = shown.length < 2;
    x.onclick = () => change((s) => { s.segment.palette.splice(i, 1); reseg(s); });
    li.append(col, x);
    return li;
  }).filter(Boolean));
}
function addMine(hex) {
  if (st.segment.palette.length >= 64) return toast('A palette can hold 64 colours.');
  if (st.segment.palette.some((c) => !isClear(c) && hexOf(c) === hex)) return toast(`${hex} is already in the palette.`);
  change((s) => { s.segment.palette.push(asPalette([hex])[0]); reseg(s); });
}
$('#mineAdd').onclick = () => { let v = 0; while (st.segment.palette.some((c) => c[0] === v && c[1] === v && c[2] === v)) v += 8; addMine(hexOf([v, v, v])); };
$('#suggest').append(...Array.from({ length: 11 }, (_, i) => new Option(`${i + 2} colours`, i + 2)));
$('#suggest').onchange = async (e) => {
  const n = +e.target.value;
  e.target.value = '';
  if (!n) return;
  // A fixed-number trace of the same image gives the suggestion.
  change((s) => { s.mode = 'count'; s.segment.colors = n; s.segment.palette = null; reseg(s); });
  clearTimeout(change.r);
  await retrace();
  if (!result || st.mode !== 'count') return;
  st.mode = 'mine'; st.segment.palette = asPalette(hexes()); st.segment.colors = 0;
  sync(); retrace();
};
const FIX = {
  missing: (s) => { s.segment.detail = 'high'; s.segment.denoise = 0; s.segment.minArea = 1; s.trace.tolerance = 0.2; },
  busy: (s) => { const less = { high: 'medium', medium: 'low', low: 'low' }; s.segment.detail = less[s.segment.detail]; s.segment.minArea = Math.min(100, Math.max(20, (s.segment.minArea || 0) * 2)); },
  spots: (s) => { setType(s, 'blended'); s.segment.denoise = 3; s.segment.minArea = 20; },
  jagged: (s) => { if (result.type === 'hard') s.trace.tolerance = Math.min(2, Math.max(0.9, s.trace.tolerance + 0.3)); else setType(s, 'hard'); },
  wobbly: (s) => { s.trace.tolerance = Math.min(2, +(s.trace.tolerance + 0.3).toFixed(2)); },
  colors: (s) => { s.mode = 'unlimited'; s.segment.colors = 'unlimited'; s.segment.palette = null; },
  scan: (s) => setType(s, 'scan'),
};
for (const b of $$('[data-fix]')) b.onclick = () => { if (!result) return; change((s) => { FIX[b.dataset.fix](s); reseg(s); }); toast('Settings changed. If it looks worse, press Undo.'); };
for (const i of $$('[data-pref]')) {
  const k = i.dataset.pref;
  if (i.type === 'checkbox') i.checked = prefs[k]; else i.value = prefs[k];
  i.onchange = () => { prefs[k] = i.type === 'checkbox' ? i.checked : i.value; try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { toast('The browser blocked saving. The setting lasts until you close this page.'); } };
}
$('#prefs').onclick = () => $('#prefsBox').showModal();
$('#prefsClose').onclick = () => $('#prefsBox').close();
$('#prefsBox').onclose = () => { if (source && !view.cropping) { loadWork(); retrace(); } };
let picking = false;
const setPicking = (on) => { picking = on; $('#minePick').setAttribute('aria-pressed', on); view.cursor = on ? 'crosshair' : null; if (on) { setView('source'); toast('Click a colour in the image.'); } };
$('#minePick').onclick = () => setPicking(!picking);
const sourceColor = (x, y) => hexOf([...work.canvas.getContext('2d').getImageData(Math.floor(x), Math.floor(y), 1, 1).data].slice(0, 3));

/** Says what automatic settings decided. */
function describe() {
  const kind = { photo: 'a photo', blended: 'artwork with soft edges', hard: 'artwork with hard edges' }[result.type];
  $('#found').hidden = st.type !== 'auto';
  $('#found').textContent = `Looks like ${kind}, traced with ${result.unlimited ? 'unlimited' : hexes().length} colour${!result.unlimited && hexes().length === 1 ? '' : 's'}.`;
  const n = result.weak.length;
  $('#weakText').textContent = n ? `${n}${n === 400 ? ' or more' : ''} place${n > 1 ? 's' : ''} where shapes of the same colour almost touch. Check whether a line broke there.` : result.type === 'photo' ? 'Not checked for photos.' : 'None found.';
  $('#weakNext').disabled = !n;
}

// Guided setup
const guide = { step: 0, pick: {} };
const GUIDE = [
  { title: 'What is in the image?', text: 'Zoom in on an edge if you are not sure.', key: 'type', options: () => [['photo', 'Photo or painting', 'Shading and many colours'], ['blended', 'Artwork with soft edges', 'Logos and drawings with smooth, slightly blurred edges'], ['hard', 'Artwork with hard edges', 'Pixel stair steps with no in-between colours, common in GIF files'], ['scan', 'Scan or line drawing', 'Ink or pencil on paper'], ['ink', 'Black lines only', 'Keeps the dark lines of any picture, drops the colours']] },
  { title: 'How good is the image?', text: 'Lower quality gets more cleanup, which can remove fine detail.', key: 'quality', options: () => [[0, 'Perfect', 'Straight from a design app'], [1, 'Good', 'Clean, perhaps lightly compressed'], [2, 'Fair', 'Visible JPG marks around edges'], [3, 'Poor', 'Noisy, blurry or heavily compressed']] },
  { title: 'How much detail do you want?', text: 'More detail means more shapes and a larger file.', key: 'detail', when: (p) => p.type === 'photo', options: () => [['low', 'Low', 'Bold shapes, like a poster'], ['medium', 'Medium', 'A good balance'], ['high', 'High', 'As close to the photo as possible']] },
  { title: 'Which colours should it use?', text: 'You can change single colours later.', key: 'colors', when: (p) => p.type !== 'photo' && p.type !== 'ink', options: () => [['auto', 'Choose for me', 'Pathloom counts the colours'], ...[2, 4, 8].map((n) => { const c = topColors(n); return c.length === n ? [n, `${n} colours`, '', c] : null; }).filter(Boolean), ['unlimited', 'Unlimited', 'Best for gradients and shading']] },
];
function showGuide() {
  while (GUIDE[guide.step]?.when && !GUIDE[guide.step].when(guide.pick)) guide.step++;
  const g = GUIDE[guide.step];
  if (!g) {
    $('#guideBox').close();
    const p = guide.pick;
    return change((s) => {
      setType(s, p.type); s.segment.denoise = p.quality; s.segment.detail = p.detail || 'medium';
      if (p.colors === 'unlimited') { s.mode = 'unlimited'; s.segment.colors = 'unlimited'; } else if (p.colors > 0) { s.mode = 'count'; s.segment.colors = p.colors; } else if (p.colors === 'auto') { s.mode = 'auto'; s.segment.colors = 0; }
      reseg(s);
    });
  }
  $('#gTitle').textContent = g.title; $('#gText').textContent = g.text; $('#gBack').hidden = !guide.step;
  $('#gOptions').replaceChildren(...g.options().map(([v, name, note, chips]) => {
    const b = document.createElement('button'), t = document.createElement('strong'), n = document.createElement('small');
    b.type = 'button'; t.textContent = name; n.textContent = note; b.append(t, n);
    if (chips) { const c = document.createElement('span'); c.className = 'chips'; c.append(...chips.map((h) => { const i = document.createElement('i'); i.style.background = h; return i; })); b.append(c); }
    b.onclick = () => { guide.pick[g.key] = v; guide.step++; showGuide(); };
    return b;
  }));
  $('#gOptions button').focus();
}
$('#guide').onclick = () => { if (!result) return; guide.step = 0; guide.pick = {}; $('#guideBox').showModal(); showGuide(); };
$('#gBack').onclick = () => { do guide.step--; while (guide.step > 0 && GUIDE[guide.step].when && !GUIDE[guide.step].when(guide.pick)); showGuide(); };
for (const i of $$('[data-seg]')) i.oninput = () => change((s) => { const k = i.dataset.seg; s.segment[k] = i.type === 'checkbox' ? i.checked : +i.value; reseg(s); }, { tag: i.type === 'checkbox' ? null : i.dataset.seg });
for (const i of $$('[data-trace]')) i.oninput = () => change((s) => { s.trace[i.dataset.trace] = i.type === 'checkbox' ? i.checked : +i.value; }, { tag: i.type === 'checkbox' ? null : i.dataset.trace });

function setTab(name) {
  tab = name;
  for (const b of $$('[role=tab]')) { const on = b.id === `t-${name}`; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; $(`#${b.getAttribute('aria-controls')}`).hidden = !on; }
  if (picking) setPicking(false);
  view.mark = null; view.showSpots = name === 'retouch'; view.showCorners = name === 'corners'; view.cursor = name === 'shapes' || name === 'corners' ? 'pointer' : null;
  if (name !== 'shapes') { view.selected.clear(); shapeButtons(); }
  if (name === 'retouch' && view.mode !== 'segments') setView('segments'); else if (name !== 'retouch' && view.mode === 'segments') setView('vector');
  if (name === 'draw') openDraw(); else setTool(tool);
  if ((name === 'shapes' || name === 'corners') && view.mode === 'source') setView('vector');
  view.draw();
}
for (const b of $$('[role=tab]')) {
  b.onclick = () => setTab(b.id.slice(2));
  b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const all = $$('[role=tab]'), n = all[(all.indexOf(b) + d + all.length) % all.length]; n.focus(); n.click(); };
}
function setView(v) { const was = view.mode; view.mode = v; if ((was === 'side') !== (v === 'side') && view.fitted) view.fit(); for (const b of $$('#views button')) { const on = b.dataset.view === v; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; } view.draw(); }
for (const b of $$('#views button')) {
  b.onclick = () => setView(b.dataset.view);
  b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const all = $$('#views button'), n = all[(all.indexOf(b) + d + all.length) % all.length]; n.focus(); n.click(); };
}
$('#zoomIn').onclick = () => view.zoomAt(1.4); $('#zoomOut').onclick = () => view.zoomAt(1 / 1.4); $('#zoomFit').onclick = () => view.fit();

// Crop
$('#crop').onclick = () => {
  if (st.crop) { view.setImage(fullPicture(), source.width, source.height); }
  else if (work.scaled) view.setImage(fullPicture(), source.width, source.height);
  view.cropping = true; view.crop = null; $('#cropBar').hidden = false; view.fit();
};
function endCrop() { view.cropping = false; view.crop = null; $('#cropBar').hidden = true; if (view.w !== work.image.width || view.h !== work.image.height) { view.setImage(work.canvas, work.image.width, work.image.height); refresh(); } view.draw(); if (!result) retrace(); }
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
  const many = 40;
  const area = new Map();
  for (const r of result.regions) area.set(r.color, (area.get(r.color) || 0) + r.area);
  const all = result.width * result.height;
  $('#palette').replaceChildren(...result.palette.map((c, i) => ({ c, i, a: area.get(i) || 0 })).filter((q) => q.a && q.c.alpha).sort((p, q) => q.a - p.a).slice(0, many).map(({ c, i, a }) => {
    const li = document.createElement('li'), on = document.createElement('input'), col = document.createElement('input'), name = document.createElement('span'), share = document.createElement('small');
    const set = st.edits.palette[i], hex = set || c.hex;
    on.type = 'checkbox'; on.checked = set !== null; on.setAttribute('aria-label', `Include ${hex}`);
    on.onchange = () => change((s) => { if (on.checked) delete s.edits.palette[i]; else s.edits.palette[i] = null; }, { trace: false });
    col.type = 'color'; col.value = hex; col.disabled = set === null; col.setAttribute('aria-label', `Change ${hex}`);
    col.oninput = () => { name.textContent = col.value; clearTimeout(drawPalette.t); };
    col.onchange = () => change((s) => { s.edits.palette[i] = col.value; }, { trace: false });
    name.textContent = hex; share.textContent = a / all < 0.001 ? 'under 0.1%' : `${((a / all) * 100).toFixed(1)}%`;
    const op = document.createElement('input');
    op.type = 'number'; op.min = 0; op.max = 100; op.value = Math.round((st.edits.alpha[i] ?? c.alpha) * 100); op.setAttribute('aria-label', `Opacity of ${hex} in percent`);
    op.onchange = () => change((s) => { s.edits.alpha[i] = Math.min(100, Math.max(0, +op.value || 0)) / 100; }, { trace: false });
    li.append(on, col, name, op, share);
    return li;
  }));
}
for (const r of $$('[name=bg]')) r.onchange = () => change((s) => { s.edits.bg = r.value; }, { trace: false });

// Shapes and corners
function pick([x, y], e) {
  if (!result) return;
  if (picking) { if (x >= 0 && y >= 0 && x < view.w && y < view.h) { const h = sourceColor(x, y); setPicking(false); setView('vector'); addMine(h); } return; }
  if (tab === 'draw') return pickPen(x, y);
  if (tab === 'retouch') return useTool(x, y);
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
const colorOf = (id) => { const r = result.regions.find((q) => q.id === id), e = edits(); return e.regions.findLast((q) => view.regionAt(q.x, q.y) === id)?.hex ?? e.palette[r.color] ?? result.palette[r.color].hex; };
/** A point inside a shape. Edits remember this instead of the shape's number, which changes with every trace. */
function spot(id) { const r = result, i = r.map.indexOf(id); return { x: ((i % r.mapWidth) + 0.5) * (r.width / r.mapWidth), y: (Math.floor(i / r.mapWidth) + 0.5) * (r.height / r.mapHeight) }; }
function shapeButtons() {
  const n = view.selected.size;
  $('#shapeColor').disabled = $('#shapeRemove').disabled = $('#shapeClear').disabled = !n; $('#shapeMerge').disabled = n < 2;
  $('#shapeHint').textContent = n ? `${n} shape${n > 1 ? 's' : ''} selected.` : 'Click a shape in the image. Hold Shift, or turn on the box below, to select several.';
  if (n) $('#shapeColor').value = colorOf([...view.selected][0]);
}
$('#shapeColor').onchange = (e) => change((s) => { for (const id of view.selected) s.edits.regions.push({ ...spot(id), hex: e.target.value }); }, { trace: false });
$('#shapeRemove').onclick = () => { change((s) => { for (const id of view.selected) s.edits.regions.push({ ...spot(id), hex: null }); view.selected.clear(); }, { trace: false }); };
$('#shapeClear').onclick = () => { view.selected.clear(); view.draw(); shapeButtons(); };
$('#shapeMerge').onclick = () => {
  const ids = [...view.selected], set = new Set(ids);
  // Shapes that don't touch would only share a colour, so say so instead.
  const seen = new Set([ids[0]]), todo = [ids[0]];
  while (todo.length) { const a = todo.pop(); for (const c of result.chains) for (const [p, q] of [[c.left, c.right], [c.right, c.left]]) if (p === a && set.has(q) && !seen.has(q)) { seen.add(q); todo.push(q); } }
  if (seen.size < ids.length) return toast('Only shapes that touch each other can be merged. To match separate shapes, recolour them.');
  change((s) => { s.edits.merges.push(ids.map((id) => { const p = spot(id); return [p.x, p.y]; })); view.selected.clear(); });
};
$('#cornerR').oninput = (e) => { const k = view.corner, v = +e.target.value; if (!k) return; $('#oneCorner output').textContent = LABEL.cornerRadius(v); change((s) => { s.edits.corners[k] = v; }, { tag: `c${k}` }); };
$('#cornerReset').onclick = () => change((s) => { s.edits.corners = {}; view.corner = null; $('#oneCorner').hidden = true; });

// ---- Retouching the colour map ------------------------------------------
let tool = 'paint', weak = -1;
const HINT = { paint: 'Draw on the image to add this colour.', fill: 'Click a segment to give it this colour. It joins neighbours that already have it.', dissolve: 'Click a segment to split it between the segments around it.', pick: 'Click a segment to use its colour for the brush.' };
const ink = () => ($('#brushClear').checked ? null : $('#brushColor').value);
function setTool(t) {
  tool = t;
  for (const b of $$('#tools2 button')) { const on = b.dataset.tool === t; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; }
  $('#toolHint').textContent = HINT[t]; $('#brushSizeRow').hidden = t !== 'paint'; $('#brushColorRow').hidden = $('#brushClearRow').hidden = t === 'dissolve' || t === 'pick';
  view.brush = tab === 'retouch' && t === 'paint' ? { size: +$('#brushSize').value, hex: ink() } : null;
  if (tab === 'retouch') view.cursor = 'crosshair';
  view.draw();
}
for (const b of $$('#tools2 button')) b.onclick = () => setTool(b.dataset.tool);
$('#brushSize').oninput = (e) => { e.target.previousElementSibling.textContent = `${e.target.value} px`; setTool(tool); };
$('#brushColor').oninput = () => { $('#brushClear').checked = false; setTool(tool); }; $('#brushClear').onchange = () => setTool(tool);
const retouchWith = (op) => { if (st.edits.retouch.length >= 1000) return toast('That is 1,000 retouches. Download the file and continue in a vector editor.'); view.mark = null; change((s) => { s.edits.retouch.push(op); }); };
view.onStroke = (pts) => tab === 'draw' ? drawWith(pts) : retouchWith({ k: 'paint', hex: ink(), size: +$('#brushSize').value, pts: pts.map((p) => p.map((v) => +v.toFixed(2))) });
function useTool(x, y) {
  const id = view.regionAt(x, y);
  if (id < 0) return;
  if (tool === 'pick') { const c = result.palette[result.regions.find((r) => r.id === id).color]; $('#brushClear').checked = !c.alpha; if (c.alpha) $('#brushColor').value = c.hex; return setTool('paint'); }
  retouchWith(tool === 'fill' ? { k: 'fill', hex: ink(), x, y } : { k: 'dissolve', x, y });
}
$('#weakNext').onclick = () => { weak = (weak + 1) % result.weak.length; view.goTo(...result.weak[weak]); $('#weakNext').textContent = `Show next (${weak + 1} of ${result.weak.length})`; };
$('#retouchClear').onclick = () => change((s) => { s.edits.retouch = []; });

// ---- Drawing on the picture ---------------------------------------------
let pen = 'pen', penSet = false;
const PEN = { pen: 'Draw on the image. Hold Shift for a straight line.', erase: 'Rub over what should go. It leaves the background behind.', restore: 'Rub over an edited place to bring the opened image back.', pick: 'Click the image to use its colour for the pencil.' };
const eraseTo = () => ({ paper: work.paper, clear: null, white: '#ffffff' })[$('#eraseTo').value];
function openDraw() {
  if (!penSet && result) {
    // Start with the darkest colour of the picture, which is usually its line colour.
    const dark = (h) => [1, 3, 5].reduce((s, i, n) => s + parseInt(h.slice(i, i + 2), 16) * [0.3, 0.59, 0.11][n], 0);
    if (st.type !== 'ink') $('#penColor').value = hexes().sort((a, b) => dark(a) - dark(b))[0] ?? '#000000';
    penSet = true;
  }
  if (view.mode === 'vector') setView($('.stage').clientWidth > 760 ? 'side' : 'source');
  setPen(pen);
}
function setPen(t) {
  pen = t;
  for (const b of $$('#pens button')) { const on = b.dataset.pen === t; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; }
  $('#penHint').textContent = PEN[t]; $('#penColorRow').hidden = $('#calmRow').hidden = t !== 'pen'; $('#eraseRow').hidden = t !== 'erase'; $('#penSizeRow').hidden = t === 'pick';
  $('#penSizeRow output').textContent = `${$('#penSize').value} px`;
  view.brush = tab === 'draw' && t !== 'pick' && work ? { size: +$('#penSize').value, hex: t === 'pen' ? $('#penColor').value : t === 'erase' ? eraseTo() : null, calm: t === 'pen' && $('#calm').checked } : null;
  view.cursor = 'crosshair';
  view.draw();
}
for (const b of $$('#pens button')) {
  b.onclick = () => setPen(b.dataset.pen);
  b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const all = $$('#pens button'), n = all[(all.indexOf(b) + d + all.length) % all.length]; n.focus(); n.click(); };
}
$('#penSize').oninput = $('#penColor').oninput = $('#calm').onchange = $('#eraseTo').onchange = () => setPen(pen);
function drawWith(pts) {
  if (st.drawing.length >= 2000) return toast('That is 2,000 strokes. Download the file and continue in a vector editor.');
  const { x, y, k } = work.at, size = +$('#penSize').value, reach = size / 2;
  if (!pts.some(([a, b]) => a > -reach && b > -reach && a < view.w + reach && b < view.h + reach)) return;
  const smooth = view.brush.calm ? calm(pts, size) : pts;
  const op = { k: pen, hex: pen === 'pen' ? $('#penColor').value : pen === 'erase' ? eraseTo() : null, size: size / k, hard: (result?.type ?? st.segment.type) === 'hard', pts: smooth.map(([a, b]) => [+(a / k + x).toFixed(2), +(b / k + y).toFixed(2)]) };
  // Wait a moment for the next stroke before tracing again.
  change((s) => { if (result) s.colors ??= result.palette.map(({ hex, alpha }) => ({ hex, alpha })); s.drawing.push(op); }, { wait: 500 });
  redraw(); view.replaceImage(work.canvas);
}
function pickPen(x, y) {
  if (pen !== 'pick' || x < 0 || y < 0 || x >= view.w || y >= view.h) return;
  const px = work.canvas.getContext('2d').getImageData(Math.floor(x), Math.floor(y), 1, 1).data, c = result && !result.unlimited && result.palette[result.regions.find((r) => r.id === view.regionAt(x, y))?.color];
  if (px[3] < 128) return toast('That place is see-through. Click a coloured place.');
  $('#penColor').value = c?.alpha ? c.hex : hexOf([...px].slice(0, 3)); setPen('pen');
}
$('#drawClear').onclick = () => change((s) => { s.drawing = []; });

// ---- Several images -----------------------------------------------------
let batch = null;
function openFiles(files) {
  const list = [...files];
  if (list.length === 1) return open(list[0], list[0].name || 'pasted.png');
  if (list.length) runBatch(list);
}
async function runBatch(files) {
  const me = (batch = { tracer: new Tracer(), done: [] });
  const rows = files.map((f) => { const li = document.createElement('li'), a = document.createElement('span'), b = document.createElement('span'); a.textContent = f.name; b.textContent = 'Waiting'; li.append(a, b); return li; });
  $('#batchList').replaceChildren(...rows); $('#batchSave').disabled = true;
  if (!$('#batchBox').open) $('#batchBox').showModal();
  for (let i = 0; i < files.length && batch === me; i++) {
    const say = (t) => { rows[i].lastChild.textContent = t; };
    say('Tracing…');
    try {
      if (files[i].size > MAX_BYTES) throw new Error('Over 30 MB');
      const b = await createImageBitmap(files[i]).catch(() => { throw new Error('Not a readable image'); }), p = pixels(b, 0, 0, b.width, b.height), d = fresh();
      const r = await me.tracer.run(p.image, engineOpts(d.segment), d.trace);
      if (batch !== me) return;
      me.done.push({ name: files[i].name.replace(/\.[^.]+$/, ''), r });
      say(`${r.regions.length} shapes`);
    } catch (e) { say(e.message); }
  }
  $('#batchSave').disabled = !me.done.length;
}
$('#batchSave').onclick = async () => {
  const format = $('#batchFormat').value, used = new Map(), files = [];
  $('#batchSave').disabled = true;
  try {
    for (const { name, r } of batch.done) {
      const n = used.get(name) || 0;
      used.set(name, n + 1);
      files.push({ name: `${name}${n ? `-${n + 1}` : ''}.${format}`, data: new Uint8Array(await (await exportFile(r, { ...DEFAULTS, format }, {})).arrayBuffer()) });
    }
    save(zip(files), `pathloom-${format}.zip`);
  } catch (e) { toast(e.message); }
  $('#batchSave').disabled = false;
};
$('#batchClose').onclick = () => $('#batchBox').close();
$('#batchBox').onclose = () => { batch?.tracer.w.terminate(); batch = null; };

function save(blob, name) {
  const a = document.createElement('a'), kb = blob.size / 1024;
  a.href = URL.createObjectURL(blob); a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  toast(`Saved ${name} (${kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`}).`);
}

// ---- Export -------------------------------------------------------------
function syncExport() {
  $(`[name=format][value=${ex.format}]`).checked = true;
  for (const i of $$('[data-ex]')) i.type === 'checkbox' ? (i.checked = ex[i.dataset.ex]) : (i.value = ex[i.dataset.ex]);
  for (const i of $$('[data-curve]')) i.checked = ex.curves[i.dataset.curve];
  for (const d of $$('[data-for]')) d.hidden = !d.dataset.for.split(' ').includes(ex.format);
  for (const d of $$('[data-size]')) d.hidden = !d.dataset.size.split(' ').includes(ex.sizeMode);
  for (const d of $$('[data-draw]')) d.hidden = !d.dataset.draw.split(' ').includes(ex.drawStyle);
  $('#download').textContent = `Download ${ex.format.toUpperCase()}`; $('#copy').hidden = ex.format !== 'svg';
  if (result) { refresh(); }
}
function sizeNote() {
  const s = buildScene(result, { ...ex, drawStyle: 'edges' }, {}), k = { px: 1, in: ex.dpi, cm: ex.dpi / 2.54, mm: ex.dpi / 25.4 }[ex.unit], pixel = PIXEL.includes(ex.format), p = pixel ? ex.pngScale : 1;
  const f = (v) => +v.toFixed(2);
  $('#sizeNote').textContent = pixel ? `The image will be ${Math.round(s.width * p)} × ${Math.round(s.height * p)} pixels.` : `The file will be ${f(s.width / k)} × ${f(s.height / k)} ${ex.unit}.`;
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
    save(await exportFile(result, ex, edits()), `${source.name}.${ex.format}`);
  } catch (e) { toast(e.message); }
};
// The button can also be dragged into a folder or another app, in browsers that support it.
let ready = null;
$('#download').onpointerenter = async (e) => {
  if (e.pointerType !== 'mouse' || !result || result.regions.length > 3000) return;
  const f = ex.format, name = `${source.name}.${f}`;
  try { const b = await exportFile(result, ex, edits()); if (ready) URL.revokeObjectURL(ready.url); ready = { url: URL.createObjectURL(b), type: b.type, name, f }; } catch { ready = null; }
};
$('#download').ondragstart = (e) => { if (!ready || ready.f !== ex.format) return e.preventDefault(); e.dataTransfer.setData('DownloadURL', `${ready.type}:${ready.name.replaceAll(':', '-')}:${ready.url}`); e.dataTransfer.effectAllowed = 'copy'; };
$('#copy').onclick = async () => {
  try { await navigator.clipboard.writeText(await (await exportFile(result, ex, edits())).text()); toast('SVG code copied.'); } catch { toast('The browser blocked copying. Download the SVG instead.'); }
};

startLanguages($('#lang'));
sync(); syncExport();

// The front-page picture is traced live by the same engine.
(async () => {
  try {
    const b = await createImageBitmap(await (await fetch('samples/lighthouse.png')).blob()), p = pixels(b, 0, 0, b.width, b.height);
    demo.setImage(b, b.width, b.height);
    demo.showNodes = true;
    const r = await tracer.run(p.image, engineOpts(fresh().segment), { tolerance: 0.3 });
    if (r) demo.setResult(r, DEFAULTS, {});
  } catch { /* The page works without the demo. */ }
})();
