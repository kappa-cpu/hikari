// Hikari — アプリ本体（UI と状態管理）
import { Renderer } from './renderer.js';
import {
  Affine, buildView, orientedSize, cropToRect, rectToCrop, fitRect, croppedPixelSize,
} from './geometry.js';
import {
  HSL_COLORS, defaultSettings, defaultAdjustments, normalizeSettings, clone,
  adjustmentsOf, withAdjustments, isEdited,
} from './settings.js';
import { createSlider, formatValue } from './ui/slider.js';
import { CurveEditor } from './ui/curve-editor.js';
import { drawHistogram } from './ui/histogram.js';
import { CropTool, ASPECTS, aspectRatio, swapAspect, applyAspect, fullCrop } from './ui/crop-tool.js';
import { ExportDialog, downloadBlob } from './ui/export.js';
import { decodeFull, makeThumbnail, autoTone } from './images.js';
import {
  isRawFile, rawSupported, decodePreview, rawLumaHistogram, describeMeta, RAW_EXTENSIONS,
} from './raw.js';
import { loadEdit, saveEdit, loadUserPresets, saveUserPresets } from './storage.js';
import { BUILTIN_PRESETS, presetToAdjustments } from './presets.js';
import { createSampleFile } from './sample.js';
import { initMobile } from './ui/mobile.js';

const $ = (id) => document.getElementById(id);
const dpr = () => window.devicePixelRatio || 1;
const BG = [0.078, 0.082, 0.094];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ---------------------------------------------------------------------------
// スライダー定義
const GRAY = 'linear-gradient(90deg,#3a3c42,#3a3c42)';
const SLIDERS = {
  wb: [
    { id: 'temperature', label: '色温度', mtab: 'color', min: -100, max: 100, track: 'linear-gradient(90deg,#3d78d8,#9aa3b0 50%,#e0b13a)' },
    { id: 'tint', label: '色かぶり補正', mtab: 'color', min: -100, max: 100, track: 'linear-gradient(90deg,#3aa856,#9aa3b0 50%,#c64cbd)' },
  ],
  tone: [
    { id: 'exposure', label: '露光量', mtab: 'light', min: -5, max: 5, step: 0.01, digits: 2, track: 'linear-gradient(90deg,#16171a,#d9dadd)' },
    { id: 'contrast', label: 'コントラスト', mtab: 'light', min: -100, max: 100 },
    { id: 'highlights', label: 'ハイライト', mtab: 'light', min: -100, max: 100 },
    { id: 'shadows', label: 'シャドウ', mtab: 'light', min: -100, max: 100 },
    { id: 'whites', label: '白レベル', mtab: 'light', min: -100, max: 100 },
    { id: 'blacks', label: '黒レベル', mtab: 'light', min: -100, max: 100 },
  ],
  presence: [
    { id: 'clarity', label: '明瞭度', mtab: 'effects', min: -100, max: 100 },
    { id: 'vibrance', label: '自然な彩度', mtab: 'color', min: -100, max: 100, track: 'linear-gradient(90deg,#7d7f86,#c76b9e,#e0a73a,#4cb45f,#4a83e0)' },
    { id: 'saturation', label: '彩度', mtab: 'color', min: -100, max: 100, track: 'linear-gradient(90deg,#7d7f86,#e05050,#e0c23a,#46b45a,#3f7be0,#a44fd0)' },
  ],
  detail: [
    { id: 'sharpen', label: 'シャープ', mtab: 'detail', min: 0, max: 150, signed: false },
    { id: 'noise', label: 'ノイズ軽減', mtab: 'detail', min: 0, max: 100, signed: false },
    { id: 'colorNoise', label: 'カラーノイズ軽減', mtab: 'detail', min: 0, max: 100, signed: false },
  ],
  effects: [
    { id: 'vignette', label: '周辺光量', mtab: 'effects', min: -100, max: 100 },
    { id: 'vignetteMidpoint', label: '周辺光量の中心点', mtab: 'effects', min: 0, max: 100, default: 50, signed: false },
    { id: 'grain', label: '粒子', mtab: 'effects', min: 0, max: 100, signed: false },
  ],
};
const SECTION_KEYS = {
  basic: ['rawProfile', 'temperature', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'clarity', 'vibrance', 'saturation'],
  curve: ['curve'],
  hsl: ['hue', 'sat', 'lum'],
  detail: ['sharpen', 'noise', 'colorNoise'],
  effects: ['vignette', 'vignetteMidpoint', 'grain'],
};
const SECTION_LABELS = { basic: '基本補正', curve: 'トーンカーブ', hsl: 'カラー', detail: 'ディテール', effects: '効果' };
const HSL_MODE_LABELS = { hue: '色相', sat: '彩度', lum: '輝度' };
const HUE_DEG = [0, 30, 60, 120, 180, 240, 270, 300];
const BASIC_KEYS = ['rawProfile', 'temperature', 'tint', 'exposure', 'highlights', 'shadows', 'whites', 'blacks'];

// ---------------------------------------------------------------------------
// 状態
const state = {
  images: [],
  current: null,
  selected: new Set(),
  bitmap: null,
  loadToken: 0,
  tool: 'edit',
  compare: 'off',
  split: 0.5,
  zoom: 'fit',
  pan: { x: 0, y: 0 },
  clip: false,
  clipboard: null,
  hslMode: 'hue',
  view: null,
  cropBase: null,
  developing: false, // RAW を現像中（表示は埋め込みプレビュー）
  decodeAbort: null,
  holdBefore: false, // スマホで長押し中は補正前を表示
};
let nextId = 1;
let renderer;
let curveEditor;
let cropTool;
let exportDialog;
let userPresets = loadUserPresets();
const sliders = {};
const hslSliders = [];
let angleSlider;
let mobile = null;
const isMobile = () => !!mobile?.isMobile();
/** スマホでは大きな RAW を半分のサイズで現像してメモリを節約する */
const preferHalfRaw = (img) => isMobile() && img.raw && img.width * img.height > 20e6;

const app = {
  get renderer() { return renderer; },
  get current() { return state.current; },
  get bitmap() { return state.bitmap; },
  get images() { return state.images; },
  selectedImages,
  toast,
  requestRender,
  isMobile,
  preferHalfRaw,
};

// ---------------------------------------------------------------------------
// 共通の小物
let toastTimer = 0;
function toast(msg, error = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error', !!error);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), error ? 4200 : 2400);
}

function setBusy(text) {
  $('busy').hidden = !text;
  if (text) $('busy-text').textContent = text;
}

function selectedImages() {
  return state.images.filter((i) => state.selected.has(i.id));
}

function settings() { return state.current?.settings; }

function orientedDims() {
  const b = state.bitmap;
  return orientedSize(b.width, b.height, settings().geometry.rotate);
}

// ---------------------------------------------------------------------------
// 履歴と保存
function pushHistory(img, label) {
  const json = JSON.stringify(img.settings);
  if (img.history[img.hIndex]?.json === json) return false;
  img.history = img.history.slice(0, img.hIndex + 1);
  img.history.push({ label, json });
  if (img.history.length > 300) img.history.splice(1, 1);
  img.hIndex = img.history.length - 1;
  saveEdit(img.file, img.settings, isEdited(img.settings));
  return true;
}

function commit(label) {
  const img = state.current;
  if (!img) return;
  if (pushHistory(img, label)) {
    scheduleThumb();
    updateUI();
  }
}

function goToHistory(index) {
  const img = state.current;
  if (!img || index < 0 || index >= img.history.length) return;
  img.hIndex = index;
  img.settings = normalizeSettings(JSON.parse(img.history[index].json));
  saveEdit(img.file, img.settings, isEdited(img.settings));
  state.cropBase = null;
  syncControls();
  scheduleThumb();
  updateUI();
  requestRender();
}
const undo = () => state.current && goToHistory(state.current.hIndex - 1);
const redo = () => state.current && goToHistory(state.current.hIndex + 1);

// ---------------------------------------------------------------------------
// パネル構築
function buildPanels() {
  const handlers = {
    onInput(def, v) {
      const s = settings();
      if (!s) return;
      s[def.id] = v;
      requestRender();
    },
    onCommit(def, v) { commit(`${def.label} ${formatValue(v, def)}`); },
  };
  for (const [group, defs] of Object.entries(SLIDERS)) {
    const host = document.querySelector(`[data-sliders="${group}"]`);
    for (const def of defs) {
      const sl = createSlider(def, handlers);
      sliders[def.id] = sl;
      host.append(sl.el);
    }
  }

  // HSL
  const hslHost = document.querySelector('[data-sliders="hsl"]');
  HSL_COLORS.forEach((c, i) => {
    const def = { id: 'hsl' + i, label: c.label, mtab: 'color', min: -100, max: 100 };
    const sl = createSlider(def, {
      onInput(_, v) {
        const s = settings();
        if (!s) return;
        s[state.hslMode][i] = v;
        requestRender();
      },
      onCommit(_, v) { commit(`${HSL_MODE_LABELS[state.hslMode]}: ${c.label} ${formatValue(v, def)}`); },
    });
    hslSliders.push(sl);
    hslHost.append(sl.el);
  });
  $('hsl-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-hsl]');
    if (!b) return;
    state.hslMode = b.dataset.hsl;
    $('hsl-tabs').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    updateHslTracks();
    syncControls();
  });
  updateHslTracks();

  // トーンカーブ
  curveEditor = new CurveEditor($('curve-editor'), {
    onInput(curve) {
      const s = settings();
      if (!s) return;
      s.curve = curve;
      requestRender();
    },
    onCommit() { commit('トーンカーブ'); },
  });

  // パネルごとのリセット
  document.querySelectorAll('details[data-section]').forEach((d) => {
    d.querySelector('.section-reset').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const s = settings();
      if (!s) return;
      const def = defaultAdjustments();
      for (const k of SECTION_KEYS[d.dataset.section]) s[k] = clone(def[k]);
      syncControls();
      commit(`リセット: ${SECTION_LABELS[d.dataset.section]}`);
      requestRender();
    });
  });

  $('btn-reset').addEventListener('click', () => {
    if (!settings()) return;
    state.current.settings = withAdjustments(settings(), defaultAdjustments());
    syncControls();
    commit('すべてリセット');
    requestRender();
  });
  $('btn-auto').addEventListener('click', () => {
    const img = state.current;
    if (!img) return;
    Object.assign(img.settings, autoTone(img.lumaHist));
    syncControls();
    commit('自動補正');
    requestRender();
  });

  $('raw-profile').addEventListener('change', (e) => {
    const s = settings();
    if (!s) return;
    s.rawProfile = Number(e.target.value);
    commit(`プロファイル: ${e.target.selectedOptions[0].textContent}`);
    requestRender();
  });

  buildCropPanel();
}

function updateHslTracks() {
  hslSliders.forEach((sl, i) => {
    const h = HUE_DEG[i];
    let track;
    if (state.hslMode === 'hue') track = `linear-gradient(90deg,hsl(${h - 30},75%,55%),hsl(${h},75%,55%),hsl(${h + 30},75%,55%))`;
    else if (state.hslMode === 'sat') track = `linear-gradient(90deg,hsl(${h},0%,55%),hsl(${h},90%,52%))`;
    else track = `linear-gradient(90deg,#000,hsl(${h},80%,50%),#fff)`;
    sl.el.querySelector('input[type=range]').style.setProperty('--track', track);
  });
}

// ---------------------------------------------------------------------------
// 切り抜きパネル
function buildCropPanel() {
  const host = $('aspect-buttons');
  host.classList.add('seg');
  for (const a of ASPECTS) {
    const b = document.createElement('button');
    b.textContent = a.label;
    b.dataset.aspect = a.id;
    b.addEventListener('click', () => {
      if (!settings()) return;
      const [wo, ho] = orientedDims();
      settings().geometry = applyAspect(settings().geometry, a.id, wo, ho);
      state.cropBase = null;
      commit(`縦横比 ${a.label}`);
      syncCropPanel();
      requestRender();
    });
    host.append(b);
  }

  $('btn-aspect-swap').addEventListener('click', () => {
    const s = settings();
    if (!s) return;
    const g = s.geometry;
    const [wo, ho] = orientedDims();
    if (!g.aspect || g.aspect === 'free') {
      const r = cropToRect(g.crop, wo, ho);
      const swapped = fitRect({ cx: r.cx, cy: r.cy, w: r.h, h: r.w }, wo, ho, g.angle);
      g.crop = rectToCrop(swapped, wo, ho);
    } else {
      s.geometry = applyAspectExact(g, swapAspect(g.aspect, wo, ho), wo, ho);
    }
    state.cropBase = null;
    commit('縦横を入れ替え');
    syncCropPanel();
    requestRender();
  });

  angleSlider = createSlider({ id: 'angle', label: '角度補正', min: -45, max: 45, step: 0.1, digits: 1 }, {
    onInput(_, v) {
      const s = settings();
      if (!s) return;
      const g = s.geometry;
      const [wo, ho] = orientedDims();
      if (!state.cropBase) state.cropBase = cropToRect(g.crop, wo, ho);
      g.angle = v;
      g.crop = rectToCrop(fitRect(state.cropBase, wo, ho, v), wo, ho);
      requestRender();
    },
    onCommit() { state.cropBase = null; commit('角度補正'); },
  });
  $('angle-slider').append(angleSlider.el);

  const rotate = (dir) => {
    const s = settings();
    if (!s) return;
    const g = s.geometry;
    const c = g.crop;
    g.rotate = (g.rotate + (dir > 0 ? 1 : 3)) % 4;
    if (g.flipH !== g.flipV) [g.flipH, g.flipV] = [g.flipV, g.flipH];
    g.crop = dir > 0 ? { x: -c.y, y: c.x, w: c.h, h: c.w } : { x: c.y, y: -c.x, w: c.h, h: c.w };
    if (g.aspect && g.aspect !== 'free' && g.aspect !== 'original') g.aspect = swapAspect(g.aspect);
    state.cropBase = null;
    commit(dir > 0 ? '右へ 90° 回転' : '左へ 90° 回転');
    syncCropPanel();
    requestRender();
  };
  $('btn-rot-left').addEventListener('click', () => rotate(-1));
  $('btn-rot-right').addEventListener('click', () => rotate(1));

  const flip = (axis) => {
    const s = settings();
    if (!s) return;
    const g = s.geometry;
    if (axis === 'h') { g.flipH = !g.flipH; g.crop.x = -g.crop.x; } else { g.flipV = !g.flipV; g.crop.y = -g.crop.y; }
    g.angle = -g.angle;
    state.cropBase = null;
    commit(axis === 'h' ? '左右反転' : '上下反転');
    syncCropPanel();
    requestRender();
  };
  $('btn-flip-h').addEventListener('click', () => flip('h'));
  $('btn-flip-v').addEventListener('click', () => flip('v'));

  $('btn-crop-reset').addEventListener('click', () => {
    const s = settings();
    if (!s) return;
    const [wo, ho] = orientedSize(state.bitmap.width, state.bitmap.height, 0);
    s.geometry = { rotate: 0, flipH: false, flipV: false, angle: 0, crop: fullCrop(wo, ho, 0), aspect: 'free' };
    state.cropBase = null;
    commit('切り抜きをリセット');
    syncCropPanel();
    requestRender();
  });
  $('btn-crop-done').addEventListener('click', () => setTool('edit'));

  cropTool = new CropTool({
    getView: () => state.view,
    getGeometry: () => settings().geometry,
    setGeometry(g, doCommit, label) {
      settings().geometry = clone(g);
      if (doCommit) { commit(label || '切り抜き'); syncCropPanel(); }
      requestRender();
    },
  });
}

function applyAspectExact(g, aspect, wo, ho) {
  const rect = cropToRect(g.crop, wo, ho);
  const ratio = aspectRatio(aspect, wo, ho);
  const big = Math.max(wo, ho) * 2;
  const cand = ratio >= 1 ? { cx: rect.cx, cy: rect.cy, w: big, h: big / ratio } : { cx: rect.cx, cy: rect.cy, w: big * ratio, h: big };
  return { ...g, aspect, crop: rectToCrop(fitRect(cand, wo, ho, g.angle), wo, ho) };
}

function syncCropPanel() {
  const s = settings();
  if (!s || !state.bitmap) return;
  const g = s.geometry;
  angleSlider.set(g.angle);
  const [wo, ho] = orientedDims();
  const r = aspectRatio(g.aspect, wo, ho);
  $('aspect-buttons').querySelectorAll('button').forEach((b) => {
    const id = b.dataset.aspect;
    let on;
    if (id === 'free') on = !r;
    else if (id === 'original') on = g.aspect === 'original';
    else {
      const br = aspectRatio(id, wo, ho);
      on = !!r && g.aspect !== 'original' && (Math.abs(br - r) < 1e-3 || Math.abs(1 / br - r) < 1e-3);
    }
    b.classList.toggle('active', on);
  });
  $('btn-flip-h').classList.toggle('on', g.flipH);
  $('btn-flip-v').classList.toggle('on', g.flipV);
}

function setTool(tool) {
  if (tool === 'crop' && !state.current) return;
  state.tool = tool;
  document.querySelectorAll('.tool-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  $('crop-panel').hidden = tool !== 'crop';
  $('edit-panel').hidden = tool === 'crop';
  state.cropBase = null;
  $('overlay').style.cursor = '';
  if (tool === 'crop') syncCropPanel();
  else { state.zoom = 'fit'; state.pan = { x: 0, y: 0 }; }
  mobile?.onToolChange(tool);
  requestRender();
}

// ---------------------------------------------------------------------------
// UI へ設定を反映
function syncControls() {
  const s = settings() || defaultSettings();
  for (const [id, sl] of Object.entries(sliders)) sl.set(s[id]);
  hslSliders.forEach((sl, i) => sl.set(s[state.hslMode][i]));
  curveEditor.setCurve(s.curve);
  $('raw-profile-row').hidden = !state.current?.raw;
  $('raw-profile').value = String(s.rawProfile);
  if (state.current && state.bitmap) syncCropPanel();
}

function updateUI() {
  const img = state.current;
  const has = !!img;
  $('btn-undo').disabled = !has || img.hIndex <= 0;
  $('btn-redo').disabled = !has || img.hIndex >= img.history.length - 1;
  $('btn-export').disabled = !has || state.developing;
  $('btn-export').title = state.developing ? 'RAW の現像が終わると書き出せます' : '書き出し (Ctrl+E)';
  const n = state.images.length;
  const sel = state.selected.size;
  $('film-count').textContent = sel > 1 ? `${sel} / ${n} 枚選択` : `${n} 枚`;
  $('btn-copy').disabled = !has;
  $('btn-paste').disabled = !state.clipboard || sel === 0;
  $('btn-sync').disabled = !has || sel < 2;
  $('btn-select-all').disabled = n < 2;
  $('btn-remove').disabled = sel === 0;
  $('image-info').textContent = has
    ? [img.name, `${img.width} × ${img.height}`, describeMeta(img.meta)].filter(Boolean).join('　')
    : '';
  $('image-info').title = $('image-info').textContent;
  $('right-panel').classList.toggle('disabled', !has);
  document.body.classList.toggle('no-image', !has);

  for (const im of state.images) {
    im.el.classList.toggle('current', im === img);
    im.el.classList.toggle('selected', state.selected.has(im.id));
    im.el.querySelector('.badge').hidden = !isEdited(im.settings);
  }

  const list = $('history-list');
  list.innerHTML = '';
  if (img) {
    for (let i = img.history.length - 1; i >= 0; i--) {
      const li = document.createElement('li');
      li.textContent = img.history[i].label;
      if (i === img.hIndex) li.className = 'current';
      else if (i > img.hIndex) li.className = 'future';
      li.addEventListener('click', () => goToHistory(i));
      list.append(li);
    }
  }
  updateHistInfo();
}

function updateHistInfo(pixel) {
  const el = $('hist-info');
  if (pixel) {
    const p = (v) => String(Math.round((v / 255) * 100)).padStart(3, ' ');
    el.textContent = `R ${p(pixel[0])}%　G ${p(pixel[1])}%　B ${p(pixel[2])}%`;
    return;
  }
  const img = state.current;
  if (!img || !state.bitmap) { el.textContent = ''; return; }
  const [w, h] = croppedPixelSize(img.width, img.height, img.settings.geometry);
  el.textContent = `書き出しサイズ ${w} × ${h} px`;
}

// ---------------------------------------------------------------------------
// 描画
let raf = 0;
function requestRender() {
  if (!raf) raf = requestAnimationFrame(renderNow);
}

function renderNow() {
  raf = 0;
  const vp = $('viewport');
  const gl = $('gl'), ov = $('overlay');
  const W = Math.max(1, Math.round(vp.clientWidth * dpr()));
  const H = Math.max(1, Math.round(vp.clientHeight * dpr()));
  if (gl.width !== W || gl.height !== H) { gl.width = W; gl.height = H; }
  if (ov.width !== W || ov.height !== H) { ov.width = W; ov.height = H; }
  $('empty').hidden = !!state.current;
  const octx = ov.getContext('2d');
  octx.clearRect(0, 0, W, H);
  if (!state.current || !state.bitmap) {
    state.view = null;
    return;
  }
  const cropMode = state.tool === 'crop';
  const view = buildView({
    width: state.bitmap.width,
    height: state.bitmap.height,
    geometry: settings().geometry,
    canvasW: W,
    canvasH: H,
    cropMode,
    scale: cropMode ? 'fit' : state.zoom,
    pan: cropMode ? { x: 0, y: 0 } : state.pan,
    padding: (cropMode ? 40 : 14) * dpr(),
  });
  state.view = view;
  const compare = state.holdBefore ? 'before' : state.compare;
  let split = -1;
  if (!cropMode && compare === 'split') split = state.split * W;
  if (!cropMode && compare === 'before') split = W + 1;
  renderer.render(settings(), view, {
    key: 'view', width: W, height: H, split, bg: BG, toScreen: true, clip: state.clip, showOutsideCrop: cropMode,
  });

  if (cropMode) cropTool.draw(octx, view, W, H, dpr());
  else if (compare !== 'off') drawCompareOverlay(octx, W, H, compare);

  const zoomed = !cropMode && view.scale > view.fitScale * 1.001;
  vp.classList.toggle('pannable', zoomed);
  $('zoom-label').textContent = `${Math.round(view.scale * 100)}%`;
  document.querySelectorAll('#zoom-seg button').forEach((b) => {
    b.classList.toggle('active', b.dataset.zoom === 'fit' ? state.zoom === 'fit' : state.zoom === 1);
  });
  scheduleHistogram();
}

function drawCompareOverlay(ctx, W, H, compare = state.compare) {
  const d = dpr();
  const label = (text, x, align) => {
    ctx.font = `600 ${11 * d}px system-ui, sans-serif`;
    const tw = ctx.measureText(text).width + 14 * d;
    const lx = align === 'right' ? x - tw : x;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.roundRect(lx, 10 * d, tw, 20 * d, 10 * d);
    ctx.fill();
    ctx.fillStyle = '#eee';
    ctx.fillText(text, lx + 7 * d, 24 * d);
  };
  if (compare === 'before') { label('補正前', 12 * d, 'left'); return; }
  const x = Math.round(state.split * W);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(x - d / 2, 0, d, H);
  ctx.beginPath();
  ctx.arc(x, H / 2, 11 * d, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(20,20,22,0.8)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 1.5 * d;
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = `${11 * d}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('◀▶', x, H / 2 + 4 * d);
  ctx.textAlign = 'left';
  label('補正前', x - 10 * d, 'right');
  label('補正後', x + 10 * d, 'left');
}

let histTimer = 0;
function scheduleHistogram() {
  clearTimeout(histTimer);
  histTimer = setTimeout(() => {
    if (!state.current) return;
    const h = renderer.histogram('view');
    drawHistogram($('histogram'), h);
    curveEditor.setHistogram(h);
  }, 90);
}

let thumbTimer = 0;
function scheduleThumb() {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(() => renderThumb(state.current), 350);
}

function renderThumb(img) {
  if (!img || img !== state.current || !state.bitmap) return;
  const b = state.bitmap;
  const g = img.settings.geometry;
  const [cw, ch] = croppedPixelSize(b.width, b.height, g);
  const s = 240 / Math.max(cw, ch);
  const w = Math.max(1, Math.round(cw * s)), h = Math.max(1, Math.round(ch * s));
  const view = buildView({ width: b.width, height: b.height, geometry: g, canvasW: w, canvasH: h, scale: 'fit' });
  renderer.render(img.settings, view, { key: 'thumb', width: w, height: h, bg: BG });
  const px = renderer.readPixels('thumb');
  img.thumb.width = w;
  img.thumb.height = h;
  img.thumb.getContext('2d').putImageData(new ImageData(px.data, w, h), 0, 0);
}

// ---------------------------------------------------------------------------
// ズーム・パン
function setZoom(scale, x, y) {
  const v = state.view;
  if (!v) return;
  const W = $('gl').width, H = $('gl').height;
  if (x == null) { x = W / 2; y = H / 2; }
  if (scale === 'fit' || scale <= v.fitScale * 1.0001) {
    state.zoom = 'fit';
    state.pan = { x: 0, y: 0 };
    requestRender();
    return;
  }
  scale = Math.min(scale, 16);
  const [qx, qy] = Affine.apply(v.canvasToQ, x, y);
  state.pan = { x: qx - v.frame.cx - (x - W / 2) / scale, y: qy - v.frame.cy - (y - H / 2) / scale };
  state.zoom = scale;
  clampPan(scale);
  requestRender();
}

function clampPan(scale) {
  const v = state.view;
  if (!v) return;
  const W = $('gl').width, H = $('gl').height;
  const mx = Math.max(0, (v.frame.w * scale - W) / 2 / scale);
  const my = Math.max(0, (v.frame.h * scale - H) / 2 / scale);
  state.pan.x = clamp(state.pan.x, -mx, mx);
  state.pan.y = clamp(state.pan.y, -my, my);
}

function toggleZoom(x, y) {
  if (state.zoom === 'fit') setZoom(1, x, y);
  else setZoom('fit');
}

// ---------------------------------------------------------------------------
// ビューポートの操作
function bindViewport() {
  const ov = $('overlay');
  const vp = $('viewport');
  const pointers = new Map(); // pointerId -> {x, y}
  let drag = null;   // { type: 'crop' | 'split' | 'pan' | 'swipe', ... }
  let pinch = null;  // 2 本指の拡大縮小
  let press = null;  // 長押し・タップ判定
  let lastTap = null;
  let lastPointerType = 'mouse';
  let pixelRaf = 0;
  const pt = (e) => {
    const r = ov.getBoundingClientRect();
    return [(e.clientX - r.left) * dpr(), (e.clientY - r.top) * dpr()];
  };
  // 指で触るときは切り抜き枠のつかみ判定を広くする
  const hitScale = (e) => dpr() * (e.pointerType === 'mouse' ? 1 : 2);
  const nearSplit = (x, e) => state.compare === 'split' && Math.abs(x - state.split * ov.width) < (e.pointerType === 'mouse' ? 12 : 24) * dpr();

  const endHold = () => {
    if (press) clearTimeout(press.timer);
    if (state.holdBefore) { state.holdBefore = false; requestRender(); }
  };

  ov.addEventListener('pointerdown', (e) => {
    if (!state.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    lastPointerType = e.pointerType;
    const [x, y] = pt(e);
    pointers.set(e.pointerId, { x, y });
    try { ov.setPointerCapture(e.pointerId); } catch { /* noop */ }

    if (state.tool === 'crop') {
      if (pointers.size === 1) {
        cropTool.down(x, y, hitScale(e));
        drag = { type: 'crop', id: e.pointerId };
      }
      return;
    }

    if (pointers.size === 2 && state.view) {
      // 2 本指: 拡大縮小（指の中点を基準に）
      endHold();
      press = null;
      drag = null;
      const [a, b] = [...pointers.values()];
      const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      pinch = {
        d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        s0: state.view.scale,
        q: Affine.apply(state.view.canvasToQ, mid[0], mid[1]),
      };
      return;
    }
    if (pointers.size > 2) return;

    if (nearSplit(x, e)) {
      drag = { type: 'split' };
      return;
    }
    const v = state.view;
    if (v && v.scale > v.fitScale * 1.001) {
      drag = { type: 'pan', x, y, pan: { ...state.pan }, scale: v.scale };
      vp.classList.add('panning');
    } else if (e.pointerType !== 'mouse') {
      drag = { type: 'swipe', x, y, t: performance.now() };
    }
    if (e.pointerType !== 'mouse') {
      // 長押しで補正前を表示
      press = { id: e.pointerId, x, y, t: performance.now(), moved: false };
      press.timer = setTimeout(() => {
        if (press && !press.moved && pointers.size === 1 && !state.holdBefore) {
          state.holdBefore = true;
          press.held = true;
          requestRender();
        }
      }, 450);
    }
  });

  ov.addEventListener('pointermove', (e) => {
    if (!state.current) return;
    const [x, y] = pt(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x, y });

    if (state.tool === 'crop') {
      if (!drag || (drag.type === 'crop' && drag.id === e.pointerId && pointers.size === 1)) {
        const cursor = cropTool.move(x, y, hitScale(e));
        if (e.pointerType === 'mouse') ov.style.cursor = cursor;
      }
      return;
    }

    if (press && e.pointerId === press.id && Math.hypot(x - press.x, y - press.y) > 10 * dpr()) {
      press.moved = true;
      clearTimeout(press.timer);
    }

    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      const v = state.view;
      const s = pinch.s0 * (d / pinch.d0);
      if (s <= v.fitScale * 1.0001) {
        state.zoom = 'fit';
        state.pan = { x: 0, y: 0 };
      } else {
        const sc = Math.min(s, 16);
        state.zoom = sc;
        state.pan = {
          x: pinch.q[0] - v.frame.cx - (mid[0] - ov.width / 2) / sc,
          y: pinch.q[1] - v.frame.cy - (mid[1] - ov.height / 2) / sc,
        };
        clampPan(sc);
      }
      requestRender();
      return;
    }

    if (state.holdBefore) return;
    if (drag?.type === 'split') {
      state.split = clamp(x / ov.width, 0.02, 0.98);
      requestRender();
      return;
    }
    if (drag?.type === 'pan') {
      state.pan = { x: drag.pan.x - (x - drag.x) / drag.scale, y: drag.pan.y - (y - drag.y) / drag.scale };
      clampPan(drag.scale);
      requestRender();
      return;
    }
    if (e.pointerType !== 'mouse') return;
    ov.style.cursor = nearSplit(x, e) ? 'ew-resize' : '';
    if (!pixelRaf) {
      pixelRaf = requestAnimationFrame(() => {
        pixelRaf = 0;
        updateHistInfo(renderer.readPixel('view', Math.floor(x), Math.floor(y)));
      });
    }
  });

  const end = (e, cancelled = false) => {
    const [x, y] = pt(e);
    pointers.delete(e.pointerId);
    try { ov.releasePointerCapture(e.pointerId); } catch { /* noop */ }

    if (state.tool === 'crop') {
      if (drag?.type === 'crop' && drag.id === e.pointerId) {
        cropTool.up();
        drag = null;
      }
      return;
    }
    if (pinch) {
      if (pointers.size < 2) pinch = null;
      drag = null;
      press = null;
      return;
    }

    const myPress = press && press.id === e.pointerId ? press : null;
    if (myPress) clearTimeout(myPress.timer);
    if (myPress?.held) {
      endHold();
      press = null;
      drag = null;
      return;
    }

    if (!cancelled && drag?.type === 'swipe') {
      // 横にすばやくスワイプで前後の写真へ
      const dx = x - drag.x, dy = y - drag.y;
      if (Math.abs(dx) > 70 * dpr() && Math.abs(dx) > 2 * Math.abs(dy) && performance.now() - drag.t < 600) {
        navigate(dx < 0 ? 1 : -1);
      }
    }
    if (!cancelled && myPress && !myPress.moved && performance.now() - myPress.t < 300) {
      // ダブルタップで全体表示 ⇔ 100%
      const now = performance.now();
      if (lastTap && now - lastTap.t < 320 && Math.hypot(x - lastTap.x, y - lastTap.y) < 40 * dpr()) {
        toggleZoom(x, y);
        lastTap = null;
      } else {
        lastTap = { t: now, x, y };
      }
    }
    press = null;
    drag = null;
    vp.classList.remove('panning');
  };
  ov.addEventListener('pointerup', (e) => end(e));
  ov.addEventListener('pointercancel', (e) => { end(e, true); endHold(); });
  ov.addEventListener('pointerleave', (e) => { if (!drag && e.pointerType === 'mouse') updateHistInfo(); });
  ov.addEventListener('contextmenu', (e) => { if (lastPointerType !== 'mouse') e.preventDefault(); });

  ov.addEventListener('dblclick', (e) => {
    if (!state.current || state.tool === 'crop' || lastPointerType !== 'mouse') return;
    const [x, y] = pt(e);
    toggleZoom(x, y);
  });

  ov.addEventListener('wheel', (e) => {
    if (!state.current || state.tool === 'crop' || !state.view) return;
    e.preventDefault();
    const [x, y] = pt(e);
    const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018));
    setZoom(state.view.scale * factor, x, y);
  }, { passive: false });

  new ResizeObserver(() => requestRender()).observe(vp);
  window.addEventListener('resize', requestRender);

  $('gl').addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    toast('GPU がリセットされました。ページを再読み込みしてください。', true);
  });
}

// ---------------------------------------------------------------------------
// 画像の読み込みとフィルムストリップ
const IMAGE_RE = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif|tiff?)$/i;

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/') || IMAGE_RE.test(f.name) || isRawFile(f));
  if (!files.length) { toast('画像ファイルが見つかりませんでした', true); return; }
  if (files.some(isRawFile) && !rawSupported()) {
    toast('RAW を開くにはページを再読み込みしてください（プライベートブラウズなど Service Worker が使えない環境では RAW は開けません）', true);
  }
  let first = null;
  let i = 0;
  for (const file of files) {
    const raw = isRawFile(file);
    if (raw && !rawSupported()) continue;
    setBusy(files.length > 1 ? `読み込み中… ${++i} / ${files.length}` : '読み込み中…');
    try {
      const th = await makeThumbnail(file);
      const stored = loadEdit(file);
      const s = stored ? normalizeSettings(stored) : defaultSettings();
      const img = {
        id: nextId++, file, name: file.name, width: th.width, height: th.height,
        thumb: th.canvas, lumaHist: th.lumaHist, settings: s,
        raw, meta: th.meta ?? null, previewBlob: th.previewBlob ?? null,
        history: [{ label: stored ? '保存されていた編集' : '読み込み', json: JSON.stringify(s) }], hIndex: 0, el: null,
      };
      state.images.push(img);
      addThumbEl(img);
      if (!first) first = img;
    } catch (err) {
      console.error(err);
      toast(`${file.name} を読み込めませんでした（このブラウザが対応していない形式の可能性があります）`, true);
    }
  }
  setBusy(null);
  if (first) await selectImage(first);
  updateUI();
}

function addThumbEl(img) {
  const el = document.createElement('div');
  el.className = 'thumb';
  el.title = img.name;
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.title = '編集済み';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = img.name;
  el.append(img.thumb, badge, name);
  if (img.raw) {
    const tag = document.createElement('span');
    tag.className = 'raw-tag';
    tag.textContent = 'RAW';
    el.append(tag);
  }
  el.addEventListener('click', (e) => onThumbClick(img, e));
  img.el = el;
  $('film-list').append(el);
}

function onThumbClick(img, e) {
  if (e.shiftKey && state.current) {
    const a = state.images.indexOf(state.current), b = state.images.indexOf(img);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    state.selected = new Set(state.images.slice(lo, hi + 1).map((i) => i.id));
    updateUI();
  } else if (e.ctrlKey || e.metaKey) {
    if (state.selected.has(img.id) && img !== state.current) state.selected.delete(img.id);
    else state.selected.add(img.id);
    updateUI();
  } else {
    selectImage(img);
  }
}

async function selectImage(img, { keepSelection = false } = {}) {
  if (!img) return;
  if (state.tool === 'crop') setTool('edit');
  const token = ++state.loadToken;
  state.current = img;
  if (!keepSelection) state.selected = new Set([img.id]);
  else state.selected.add(img.id);
  state.zoom = 'fit';
  state.pan = { x: 0, y: 0 };
  state.cropBase = null;
  img.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  state.decodeAbort?.abort();
  state.decodeAbort = null;
  state.developing = false;
  updateUI();

  if (img.raw) {
    await openRaw(img, token);
    return;
  }

  setBusy('読み込み中…');
  try {
    const { bitmap, downscaled } = await decodeFull(img.file, renderer.maxSize);
    if (token !== state.loadToken) { bitmap.close(); return; }
    setCurrentSource(bitmap);
    if (downscaled) toast(`GPU の上限のため ${bitmap.width} × ${bitmap.height} に縮小して編集します`);
  } catch (err) {
    console.error(err);
    toast('画像を開けませんでした', true);
  } finally {
    if (token === state.loadToken) setBusy(null);
  }
  syncControls();
  updateUI();
  requestRender();
  if (isEdited(img.settings)) scheduleThumb();
}

function setCurrentSource(src) {
  state.bitmap?.close();
  state.bitmap = src;
  renderer.setSource(src);
}

/** RAW: 埋め込みプレビューをすぐ表示し、裏で現像が終わったら差し替える */
async function openRaw(img, token) {
  state.developing = true;
  const controller = new AbortController();
  state.decodeAbort = controller;
  if (img.previewBlob) {
    try {
      const preview = await decodePreview(img.previewBlob, img.meta?.flip ?? 0);
      if (token !== state.loadToken) { preview.close(); return; }
      setCurrentSource(preview);
      syncControls();
      requestRender();
    } catch (err) {
      console.warn(err);
    }
  }
  updateUI();
  setBusy('RAW を現像中…（数秒かかります）');
  try {
    const t0 = performance.now();
    const half = preferHalfRaw(img);
    if (half) toast('スマホでは負荷を抑えるため、RAW を半分のサイズで現像します');
    const { bitmap } = await decodeFull(img.file, renderer.maxSize, { signal: controller.signal, half });
    if (token !== state.loadToken) { bitmap.close(); return; }
    setCurrentSource(bitmap);
    img.width = bitmap.width;
    img.height = bitmap.height;
    img.lumaHist = rawLumaHistogram(bitmap);
    console.info(`RAW 現像 ${Math.round(performance.now() - t0)} ms (${bitmap.width} × ${bitmap.height})`);
  } catch (err) {
    if (err.name === 'AbortError' || token !== state.loadToken) return;
    console.error(err);
    toast(`RAW を現像できませんでした: ${err.message}`, true);
  } finally {
    if (token === state.loadToken) {
      state.developing = false;
      state.decodeAbort = null;
      setBusy(null);
    }
  }
  syncControls();
  updateUI();
  requestRender();
  scheduleThumb();
}

function removeSelected() {
  if (!state.selected.size) return;
  const idx = state.images.indexOf(state.current);
  const removed = new Set(state.selected);
  for (const img of state.images) if (removed.has(img.id)) img.el.remove();
  state.images = state.images.filter((i) => !removed.has(i.id));
  state.selected.clear();
  if (state.current && removed.has(state.current.id)) {
    state.current = null;
    state.loadToken++;
    state.decodeAbort?.abort();
    state.decodeAbort = null;
    state.developing = false;
    setBusy(null);
    state.bitmap?.close();
    state.bitmap = null;
    const next = state.images[Math.min(idx, state.images.length - 1)];
    if (next) selectImage(next);
    else { syncControls(); drawHistogram($('histogram'), null); }
  } else if (state.current) state.selected.add(state.current.id);
  updateUI();
  requestRender();
}

function navigate(delta) {
  if (!state.images.length) return;
  const i = state.images.indexOf(state.current);
  const next = state.images[clamp(i + delta, 0, state.images.length - 1)];
  if (next && next !== state.current) selectImage(next);
}

function copySettings() {
  if (!state.current) return;
  state.clipboard = adjustmentsOf(state.current.settings);
  toast('補正設定をコピーしました（切り抜きは含みません）');
  updateUI();
}

function applyToImages(images, adj, label) {
  let n = 0;
  for (const img of images) {
    img.settings = withAdjustments(img.settings, adj);
    if (pushHistory(img, label)) n++;
  }
  if (images.includes(state.current)) { syncControls(); scheduleThumb(); requestRender(); }
  updateUI();
  return n;
}

function pasteSettings() {
  if (!state.clipboard) return;
  const targets = selectedImages();
  const n = applyToImages(targets, state.clipboard, '設定を貼り付け');
  toast(`${targets.length} 枚に貼り付けました`);
  return n;
}

function syncSettings() {
  if (!state.current) return;
  const adj = adjustmentsOf(state.current.settings);
  const targets = selectedImages().filter((i) => i !== state.current);
  applyToImages(targets, adj, `${state.current.name} から同期`);
  toast(`${targets.length} 枚に同期しました`);
}

function bindFilmstrip() {
  $('btn-copy').addEventListener('click', copySettings);
  $('btn-paste').addEventListener('click', pasteSettings);
  $('btn-sync').addEventListener('click', syncSettings);
  $('btn-select-all').addEventListener('click', selectAll);
  $('btn-remove').addEventListener('click', removeSelected);
  $('film-list').addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { $('film-list').scrollLeft += e.deltaY; e.preventDefault(); }
  }, { passive: false });
}

function selectAll() {
  state.selected = new Set(state.images.map((i) => i.id));
  updateUI();
}

// ---------------------------------------------------------------------------
// プリセット
function renderPresets() {
  const list = $('preset-list');
  list.innerHTML = '';
  const group = (label) => {
    const g = document.createElement('div');
    g.className = 'preset-group';
    g.textContent = label;
    list.append(g);
  };
  const item = (p, removable) => {
    const b = document.createElement('div');
    b.className = 'preset-item';
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    const name = document.createElement('span');
    name.textContent = p.name;
    b.append(name);
    if (removable) {
      const del = document.createElement('button');
      del.className = 'del';
      del.title = '削除';
      del.textContent = '×';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        userPresets = userPresets.filter((x) => x.id !== p.id);
        saveUserPresets(userPresets);
        renderPresets();
        toast(`プリセット「${p.name}」を削除しました`);
      });
      b.append(del);
    }
    const apply = () => applyPreset(p);
    b.addEventListener('click', apply);
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); apply(); } });
    list.append(b);
  };
  group('標準');
  BUILTIN_PRESETS.forEach((p) => item(p, false));
  group('ユーザー');
  if (!userPresets.length) {
    const empty = document.createElement('div');
    empty.className = 'preset-group';
    empty.style.paddingTop = '0';
    empty.textContent = 'まだありません';
    list.append(empty);
  }
  userPresets.forEach((p) => item(p, true));
}

function applyPreset(p) {
  if (!state.current) { toast('先に写真を開いてください'); return; }
  const adj = p.user ? clone(p.values) : presetToAdjustments(p);
  const targets = state.selected.size > 1 ? selectedImages() : [state.current];
  applyToImages(targets, adj, `プリセット: ${p.name}`);
  if (targets.length > 1) toast(`${targets.length} 枚に「${p.name}」を適用しました`);
}

function bindPresets() {
  $('preset-save').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!state.current) { toast('先に写真を開いてください'); return; }
    const name = $('preset-name').value.trim();
    if (!name) { $('preset-name').focus(); return; }
    const values = adjustmentsOf(state.current.settings);
    if (!$('preset-include-basic').checked) for (const k of BASIC_KEYS) delete values[k];
    const existing = userPresets.find((p) => p.name === name);
    if (existing) existing.values = values;
    else userPresets.push({ id: 'u-' + Date.now().toString(36), name, values, user: true });
    if (!saveUserPresets(userPresets)) toast('保存できませんでした（ブラウザの保存領域がいっぱいです）', true);
    $('preset-name').value = '';
    renderPresets();
    toast(`プリセット「${name}」を保存しました`);
  });
  $('btn-preset-export').addEventListener('click', () => {
    if (!userPresets.length) { toast('書き出すユーザープリセットがありません'); return; }
    const blob = new Blob([JSON.stringify({ app: 'hikari', version: 1, presets: userPresets }, null, 2)], { type: 'application/json' });
    downloadBlob(blob, 'hikari-presets.json');
  });
  $('btn-preset-import').addEventListener('click', () => $('preset-file').click());
  $('preset-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const list = Array.isArray(data) ? data : data.presets;
      if (!Array.isArray(list)) throw new Error('形式が違います');
      let n = 0;
      for (const p of list) {
        if (!p || typeof p.name !== 'string' || !p.values || typeof p.values !== 'object') continue;
        const full = normalizeSettings(p.values);
        const values = {};
        for (const k of Object.keys(p.values)) if (k in full && k !== 'geometry' && k !== 'version') values[k] = full[k];
        userPresets.push({ id: 'u-' + Date.now().toString(36) + n, name: p.name.slice(0, 40), values, user: true });
        n++;
      }
      saveUserPresets(userPresets);
      renderPresets();
      toast(`${n} 件のプリセットを読み込みました`);
    } catch (err) {
      toast('プリセットを読み込めませんでした: ' + err.message, true);
    }
  });
}

// ---------------------------------------------------------------------------
// 上部バー・キーボード・ドロップ
function setCompare(mode) {
  state.compare = mode;
  document.querySelectorAll('#compare-seg button').forEach((b) => b.classList.toggle('active', b.dataset.compare === mode));
  requestRender();
}

function bindTopbar() {
  const open = () => $('file-input').click();
  $('btn-open').addEventListener('click', open);
  $('btn-open-2').addEventListener('click', open);
  $('file-input').addEventListener('change', (e) => {
    const files = e.target.files;
    if (files?.length) addFiles(files);
    e.target.value = '';
  });
  $('btn-sample').addEventListener('click', async () => {
    setBusy('サンプル画像を作成中…');
    try { await addFiles([await createSampleFile()]); } finally { setBusy(null); }
  });
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);
  $('compare-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-compare]');
    if (b) setCompare(b.dataset.compare);
  });
  $('zoom-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-zoom]');
    if (!b) return;
    if (state.tool === 'crop') setTool('edit');
    setZoom(b.dataset.zoom === 'fit' ? 'fit' : 1);
  });
  $('btn-clip').addEventListener('click', toggleClip);
  $('histogram').addEventListener('click', toggleClip);
  $('btn-export').addEventListener('click', () => state.current && exportDialog.open());
  $('btn-help').addEventListener('click', () => $('help-dialog').showModal());
  document.querySelector('.tool-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tool]');
    if (b) setTool(b.dataset.tool);
  });
}

function toggleClip() {
  state.clip = !state.clip;
  $('btn-clip').classList.toggle('on', state.clip);
  requestRender();
}

function bindKeyboard() {
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const tag = e.target.tagName;
    const typing = (tag === 'INPUT' && !['range', 'checkbox', 'button'].includes(e.target.type)) || tag === 'TEXTAREA' || tag === 'SELECT';
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod && k === 'o') { e.preventDefault(); $('file-input').click(); return; }
    if (mod && k === 'e') { e.preventDefault(); if (state.current) exportDialog.open(); return; }
    if (mod && k === 'a') { e.preventDefault(); selectAll(); return; }
    if (mod && e.shiftKey && k === 'c') { e.preventDefault(); copySettings(); return; }
    if (mod && e.shiftKey && k === 'v') { e.preventDefault(); pasteSettings(); return; }
    if (mod || e.altKey) return;
    // スライダーにフォーカスがあるときは矢印キーをスライダーに任せる
    if (tag === 'INPUT' && e.target.type === 'range' && e.key.startsWith('Arrow')) return;
    switch (e.key) {
      case '\\': setCompare(state.compare === 'before' ? 'off' : 'before'); break;
      case 'y': case 'Y': setCompare(state.compare === 'split' ? 'off' : 'split'); break;
      case 'z': case 'Z': if (state.tool !== 'crop') toggleZoom(); break;
      case 'r': case 'R': setTool(state.tool === 'crop' ? 'edit' : 'crop'); break;
      case 'j': case 'J': toggleClip(); break;
      case 'Enter': case 'Escape': if (state.tool === 'crop') { e.preventDefault(); setTool('edit'); } break;
      case 'ArrowLeft': e.preventDefault(); navigate(-1); break;
      case 'ArrowRight': e.preventDefault(); navigate(1); break;
      case 'Delete': case 'Backspace': removeSelected(); break;
      case '?': $('help-dialog').showModal(); break;
      default: return;
    }
  });
}

function bindDrop() {
  const vp = $('viewport');
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; vp.classList.add('dragover'); } });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) vp.classList.remove('dragover'); });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    vp.classList.remove('dragover');
    addFiles(e.dataTransfer.files);
  });
  window.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
}

// ---------------------------------------------------------------------------
function init() {
  try {
    renderer = new Renderer($('gl'));
  } catch (err) {
    console.error(err);
    document.querySelector('.empty-inner').innerHTML = `<h1>このブラウザでは動作しません</h1><p>${err.message}。最新の Chrome・Edge・Firefox・Safari をお使いください。</p>`;
    return;
  }
  buildPanels();
  bindTopbar();
  bindViewport();
  bindFilmstrip();
  bindPresets();
  bindKeyboard();
  bindDrop();
  renderPresets();
  exportDialog = new ExportDialog(app);
  mobile = initMobile({ getTool: () => state.tool, setTool, requestRender });
  $('file-input').accept = ['image/*', ...RAW_EXTENSIONS.map((e) => '.' + e)].join(',');
  syncControls();
  updateUI();
  requestRender();
  // テストやデバッグ用
  window.hikari = { state, addFiles, selectImage, commit, setTool, setZoom, renderer: () => renderer };
}

init();
