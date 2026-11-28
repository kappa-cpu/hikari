// 組み込みプリセット。ここに含まれない項目（露光量など）は、適用しても今の値のまま。
// ただし「ルック」系の項目は、プリセットを切り替えたときに前のプリセットの影響が残らないよう既定値に戻す。

const line = () => [[0, 0], [1, 1]];
const zeros8 = () => [0, 0, 0, 0, 0, 0, 0, 0];

export const LOOK_DEFAULTS = {
  contrast: 0, clarity: 0, vibrance: 0, saturation: 0,
  curve: { rgb: line(), r: line(), g: line(), b: line() },
  hue: zeros8(), sat: zeros8(), lum: zeros8(),
  vignette: 0, vignetteMidpoint: 50, grain: 0,
};

// HSL 配列の並び: レッド, オレンジ, イエロー, グリーン, アクア, ブルー, パープル, マゼンタ
export const BUILTIN_PRESETS = [
  { id: 'b-none', name: 'ルックなし', values: {} },
  {
    id: 'b-vivid', name: 'ビビッド',
    values: { contrast: 18, clarity: 12, vibrance: 35, saturation: 8 },
  },
  {
    id: 'b-soft', name: 'ソフト',
    values: {
      contrast: -12, clarity: -18, vibrance: 8,
      curve: { rgb: [[0, 0.04], [0.5, 0.52], [1, 0.97]], r: line(), g: line(), b: line() },
    },
  },
  {
    id: 'b-film', name: 'フィルム風',
    values: {
      contrast: -6, saturation: -12, vibrance: 10, grain: 28, vignette: -14,
      curve: {
        rgb: [[0, 0.06], [0.25, 0.24], [0.75, 0.8], [1, 0.96]],
        r: [[0, 0.02], [0.5, 0.51], [1, 1]],
        g: line(),
        b: [[0, 0.07], [0.5, 0.49], [1, 0.93]],
      },
    },
  },
  {
    id: 'b-matte', name: 'マット',
    values: {
      contrast: -4, saturation: -10, clarity: 6,
      curve: { rgb: [[0, 0.1], [0.2, 0.2], [0.8, 0.82], [1, 0.94]], r: line(), g: line(), b: line() },
    },
  },
  {
    id: 'b-teal-orange', name: 'ティール＆オレンジ',
    values: {
      contrast: 12, vibrance: 15,
      hue: [0, -6, -12, 22, -8, -14, 0, 0],
      sat: [5, 18, -10, -25, 10, 12, -15, -10],
      curve: {
        rgb: line(),
        r: [[0, 0], [0.25, 0.22], [0.75, 0.79], [1, 1]],
        g: line(),
        b: [[0, 0.05], [0.25, 0.28], [0.75, 0.71], [1, 0.95]],
      },
    },
  },
  {
    id: 'b-warm', name: 'ウォーム',
    values: { temperature: 18, tint: 4, vibrance: 10 },
  },
  {
    id: 'b-cool', name: 'クール',
    values: { temperature: -16, tint: -2, contrast: 6 },
  },
  {
    id: 'b-mono', name: 'モノクロ',
    values: { saturation: -100, contrast: 15, clarity: 10 },
  },
  {
    id: 'b-mono-hc', name: 'モノクロ（硬調）',
    values: {
      saturation: -100, contrast: 40, clarity: 25, vignette: -20, grain: 15,
      lum: [10, 15, 10, -10, -20, -40, -20, 0],
      curve: { rgb: [[0, 0], [0.25, 0.17], [0.75, 0.84], [1, 1]], r: line(), g: line(), b: line() },
    },
  },
];

export function presetToAdjustments(preset) {
  if (preset.builtin === false || preset.user) return JSON.parse(JSON.stringify(preset.values));
  return JSON.parse(JSON.stringify({ ...LOOK_DEFAULTS, ...preset.values }));
}
