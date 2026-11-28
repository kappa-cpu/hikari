// 編集設定のデータモデル。値は UI と同じ単位（多くは -100〜100、露光量は EV）。

export const HSL_COLORS = [
  { key: 'red', label: 'レッド', color: '#e5484d' },
  { key: 'orange', label: 'オレンジ', color: '#f08c2e' },
  { key: 'yellow', label: 'イエロー', color: '#e8cf3a' },
  { key: 'green', label: 'グリーン', color: '#46a758' },
  { key: 'aqua', label: 'アクア', color: '#3bbfc4' },
  { key: 'blue', label: 'ブルー', color: '#3e7bfa' },
  { key: 'purple', label: 'パープル', color: '#8e4ec6' },
  { key: 'magenta', label: 'マゼンタ', color: '#d6409f' },
];

const zeros8 = () => [0, 0, 0, 0, 0, 0, 0, 0];
const line = () => [[0, 0], [1, 1]];

export function defaultGeometry() {
  return { rotate: 0, flipH: false, flipV: false, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, aspect: 'free' };
}

export function defaultAdjustments() {
  return {
    rawProfile: 1, // RAW の基準の見た目（1: 標準, 0: リニア）。JPEG などには影響しない
    temperature: 0, tint: 0,
    exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
    clarity: 0, vibrance: 0, saturation: 0,
    curve: { rgb: line(), r: line(), g: line(), b: line() },
    hue: zeros8(), sat: zeros8(), lum: zeros8(),
    sharpen: 0, noise: 0, colorNoise: 0,
    vignette: 0, vignetteMidpoint: 50, grain: 0,
  };
}

export function defaultSettings() {
  return { version: 1, ...defaultAdjustments(), geometry: defaultGeometry() };
}

export const ADJUSTMENT_KEYS = Object.keys(defaultAdjustments());

export function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/** 足りない項目を既定値で補い、型のおかしい値を捨てる（読み込んだ JSON 用） */
export function normalizeSettings(raw) {
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  for (const key of ADJUSTMENT_KEYS) {
    const def = base[key];
    const v = raw[key];
    if (typeof def === 'number' && Number.isFinite(v)) base[key] = v;
    else if (Array.isArray(def) && Array.isArray(v) && v.length === def.length && v.every(Number.isFinite)) base[key] = [...v];
    else if (key === 'curve' && v && typeof v === 'object') {
      for (const ch of ['rgb', 'r', 'g', 'b']) {
        const pts = v[ch];
        if (Array.isArray(pts) && pts.length >= 2 && pts.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) {
          base.curve[ch] = pts.map((p) => [p[0], p[1]]);
        }
      }
    }
  }
  if (raw.geometry && typeof raw.geometry === 'object') {
    const g = raw.geometry, bg = base.geometry;
    if ([0, 1, 2, 3].includes(g.rotate)) bg.rotate = g.rotate;
    bg.flipH = !!g.flipH;
    bg.flipV = !!g.flipV;
    if (Number.isFinite(g.angle)) bg.angle = Math.max(-45, Math.min(45, g.angle));
    if (g.crop && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(g.crop[k]))) bg.crop = { ...g.crop };
    if (typeof g.aspect === 'string') bg.aspect = g.aspect;
  }
  return base;
}

export function adjustmentsOf(settings) {
  const out = {};
  for (const key of ADJUSTMENT_KEYS) out[key] = clone(settings[key]);
  return out;
}

export function withAdjustments(settings, adj) {
  const next = clone(settings);
  for (const key of ADJUSTMENT_KEYS) if (key in adj) next[key] = clone(adj[key]);
  return next;
}

export function isEdited(settings) {
  return JSON.stringify(settings) !== JSON.stringify(defaultSettings());
}

/** シェーダーに渡す値へ変換 */
export function toShaderParams(s) {
  const t = s.temperature / 100, m = s.tint / 100;
  let wb = [2 ** (0.35 * t), 2 ** (-0.3 * m), 2 ** (-0.35 * t)];
  const lum = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2];
  wb = wb.map((v) => v / lum);
  const hsl = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    hsl[i * 3] = s.hue[i] / 100;
    hsl[i * 3 + 1] = s.sat[i] / 100;
    hsl[i * 3 + 2] = s.lum[i] / 100;
  }
  return {
    wb,
    exposure: s.exposure,
    contrast: s.contrast / 100,
    highlights: s.highlights / 100,
    shadows: s.shadows / 100,
    whites: s.whites / 100,
    blacks: s.blacks / 100,
    vibrance: s.vibrance / 100,
    saturation: s.saturation / 100,
    hsl,
    hslOn: [...s.hue, ...s.sat, ...s.lum].some((v) => v !== 0),
    clarity: s.clarity / 100,
    sharpen: s.sharpen / 100,
    noise: s.noise / 100,
    colorNoise: s.colorNoise / 100,
    vignette: s.vignette / 100,
    vignetteMidpoint: s.vignetteMidpoint / 100,
    grain: s.grain / 100,
    rawProfile: s.rawProfile,
  };
}
