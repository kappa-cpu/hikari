// 画像の読み込み、サムネイル、自動補正の計算。
import { isRawFile, decodeRaw, readRawPreview, rawLumaHistogram } from './raw.js';

const DECODE_OPTS = { imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'default' };

/**
 * 編集用のフル画像（GPU の上限を超える場合は縮小）。
 * RAW の場合は { width, height, raw16, linear, meta, close() } を返す。
 */
export async function decodeFull(file, maxSize, { signal, half = false } = {}) {
  if (isRawFile(file)) {
    const raw = await decodeRaw(file, { maxSize, signal, half });
    return { bitmap: raw, downscaled: false };
  }
  let bmp = await createImageBitmap(file, DECODE_OPTS);
  let downscaled = false;
  if (bmp.width > maxSize || bmp.height > maxSize) {
    const s = maxSize / Math.max(bmp.width, bmp.height);
    const resized = await createImageBitmap(bmp, {
      resizeWidth: Math.max(1, Math.floor(bmp.width * s)),
      resizeHeight: Math.max(1, Math.floor(bmp.height * s)),
      resizeQuality: 'high',
    });
    bmp.close();
    bmp = resized;
    downscaled = true;
  }
  return { bitmap: bmp, downscaled };
}

/**
 * サムネイル用キャンバスと、自動補正用の輝度ヒストグラム。
 * RAW は埋め込みプレビューから作る（なければ半分のサイズで現像）。
 */
export async function makeThumbnail(file, longEdge = 240) {
  if (isRawFile(file)) return makeRawThumbnail(file, longEdge);
  const full = await createImageBitmap(file, DECODE_OPTS);
  return thumbFromBitmap(full, longEdge, full.width, full.height);
}

async function makeRawThumbnail(file, longEdge) {
  const { preview, previewBlob, meta } = await readRawPreview(file);
  const swap = meta.flip === 5 || meta.flip === 6;
  const width = swap ? meta.height : meta.width;
  const height = swap ? meta.width : meta.height;
  if (preview) {
    const t = await thumbFromBitmap(preview, longEdge, width, height);
    return { ...t, raw: true, meta, previewBlob };
  }
  // 埋め込みプレビューがない RAW: 現像してから縮小
  const src = await decodeRaw(file);
  const t = rawToThumbnail(src, longEdge);
  return { ...t, width: src.width, height: src.height, raw: true, meta, previewBlob: null };
}

function rawToThumbnail(src, longEdge) {
  const { width, height, raw16: d } = src;
  const s = Math.min(1, longEdge / Math.max(width, height));
  const tw = Math.max(1, Math.round(width * s)), th = Math.max(1, Math.round(height * s));
  const canvas = document.createElement('canvas');
  canvas.width = tw;
  canvas.height = th;
  const img = new ImageData(tw, th);
  for (let y = 0; y < th; y++) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) / s));
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(width - 1, Math.floor((x + 0.5) / s));
      const i = (sy * width + sx) * 3, j = (y * tw + x) * 4;
      for (let c = 0; c < 3; c++) img.data[j + c] = Math.round(gam(d[i + c] / 65535) * 255);
      img.data[j + 3] = 255;
    }
  }
  canvas.getContext('2d').putImageData(img, 0, 0);
  return { canvas, lumaHist: rawLumaHistogram(src) };
}

async function thumbFromBitmap(full, longEdge, width, height) {
  const s = Math.min(1, longEdge / Math.max(full.width, full.height));
  const tw = Math.max(1, Math.round(full.width * s)), th = Math.max(1, Math.round(full.height * s));
  const small = await createImageBitmap(full, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'medium' });
  full.close();
  const canvas = document.createElement('canvas');
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(small, 0, 0);
  small.close();
  const data = ctx.getImageData(0, 0, tw, th).data;
  const lumaHist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    lumaHist[Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2])]++;
  }
  return { canvas, width, height, lumaHist };
}

const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gam = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 輝度ヒストグラムから露光量・白レベル・黒レベルなどを推定 */
export function autoTone(hist) {
  let total = 0;
  for (const v of hist) total += v;
  if (!total) return {};
  const pct = (p) => {
    const target = total * p;
    let acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= target) return i / 255; }
    return 1;
  };
  const lo = pct(0.005), mid = pct(0.5), hi = pct(0.995);

  const ev = clamp(Math.log2(lin(0.42) / Math.max(lin(mid), 1e-4)) * 0.75, -2, 2);
  const g = 2 ** ev;
  const hiAfter = gam(lin(hi) * g);
  const loAfter = gam(lin(lo) * g);

  const highlights = hiAfter > 1 ? -clamp((hiAfter - 1) * 150, 0, 80) : 0;
  const top = Math.min(hiAfter, 1);
  const wp = clamp(top / 0.98, 0.7, 1.1);
  // 白レベル・黒レベルは控えめに（全部を端まで広げるとどぎつくなる）
  const whites = clamp(((1 - wp) / 0.2) * 100 * 0.6, -30, 40);
  const bp = (loAfter - 0.02 * wp) / 0.98;
  const blacks = clamp((-bp / 0.08) * 100 * 0.6, -40, 30);
  const shadows = mid < 0.3 ? 20 : mid > 0.65 ? -10 : 0;

  return {
    exposure: Math.round(ev * 20) / 20,
    highlights: Math.round(highlights),
    shadows,
    whites: Math.round(whites),
    blacks: Math.round(blacks),
  };
}

export function baseName(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}
