// RAW ファイルの読み込み（LibRaw の WebAssembly 版をワーカーで実行）。
// 出力は 16bit・リニア・sRGB 原色の RGB。ガンマや明るさの自動調整はかけず、補正はすべてシェーダーで行う。

export const RAW_EXTENSIONS = [
  '3fr', 'ari', 'arw', 'bay', 'cr2', 'cr3', 'crw', 'dcr', 'dcs', 'dng', 'erf', 'fff', 'iiq', 'k25', 'kdc',
  'mef', 'mos', 'mrw', 'nef', 'nrw', 'orf', 'ori', 'pef', 'raf', 'raw', 'rw2', 'rwl', 'sr2', 'srf', 'srw', 'x3f',
];
const RAW_RE = new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i');

export function isRawFile(file) {
  return RAW_RE.test(file.name);
}

export function rawSupported() {
  return typeof window !== 'undefined' && window.crossOriginIsolated === true && typeof WebAssembly === 'object';
}

let libPromise = null;
async function loadLibRaw() {
  if (!rawSupported()) {
    throw new Error('RAW の読み込みにはページの再読み込みが必要です（Service Worker が無効なブラウザでは RAW を開けません）');
  }
  libPromise ??= import('../vendor/libraw/index.js').then((m) => m.default);
  return libPromise;
}

const DECODE_SETTINGS = {
  outputBps: 16,
  gamm: [1, 1], // リニア出力
  noAutoBright: true,
  useCameraWb: true,
  outputColor: 1, // sRGB 原色
  highlight: 0, // 飽和部分は白にクリップ
  userQual: 3, // AHD デモザイク
};

/** LibRaw の flip 値（0, 3, 5, 6）を時計回りの 90° 回転数に */
function flipToQuarterTurns(flip) {
  return { 3: 2, 5: 3, 6: 1 }[flip] ?? 0;
}

function summarizeMeta(m) {
  if (!m) return null;
  const shutter = m.shutter > 0
    ? (m.shutter >= 0.5 ? `${Math.round(m.shutter * 10) / 10}秒` : `1/${Math.round(1 / m.shutter)}`)
    : '';
  return {
    camera: [m.camera_make, m.camera_model].filter(Boolean).join(' ').trim(),
    iso: m.iso_speed ? Math.round(m.iso_speed) : null,
    shutter,
    aperture: m.aperture ? `f/${Math.round(m.aperture * 10) / 10}` : '',
    focal: m.focal_len ? `${Math.round(m.focal_len)}mm` : '',
    flip: m.flip ?? 0,
    width: m.width,
    height: m.height,
  };
}

export function describeMeta(meta) {
  if (!meta) return '';
  return [meta.camera, meta.iso ? `ISO ${meta.iso}` : '', meta.shutter, meta.aperture, meta.focal].filter(Boolean).join('　');
}

async function withDecoder(file, settings, fn, signal) {
  const LibRaw = await loadLibRaw();
  const raw = new LibRaw();
  const abort = () => raw.dispose();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (signal?.aborted) throw new DOMException('中止しました', 'AbortError');
    await raw.open(buf, settings);
    return await fn(raw);
  } catch (err) {
    if (signal?.aborted) throw new DOMException('中止しました', 'AbortError');
    throw err;
  } finally {
    signal?.removeEventListener('abort', abort);
    raw.dispose();
  }
}

/**
 * 一覧用の情報: 埋め込みプレビュー（JPEG など）と撮影情報。
 * @returns {{ preview: ImageBitmap|null, previewBlob: Blob|null, meta }}
 */
export async function readRawPreview(file) {
  return withDecoder(file, DECODE_SETTINGS, async (raw) => {
    const meta = summarizeMeta(await raw.metadata());
    let preview = null, previewBlob = null;
    try {
      const th = await raw.thumbnailData();
      if (th && th.format === 'jpeg' && th.data?.length) {
        previewBlob = new Blob([th.data], { type: 'image/jpeg' });
        preview = await decodePreview(previewBlob, meta.flip);
      } else if (th && th.format === 'bitmap' && th.width && th.height) {
        const rgba = new Uint8ClampedArray(th.width * th.height * 4);
        for (let i = 0, j = 0; j < rgba.length; i += 3, j += 4) {
          rgba[j] = th.data[i]; rgba[j + 1] = th.data[i + 1]; rgba[j + 2] = th.data[i + 2]; rgba[j + 3] = 255;
        }
        preview = await rotateBitmap(await createImageBitmap(new ImageData(rgba, th.width, th.height)), meta.flip);
      }
    } catch (err) {
      console.warn('埋め込みプレビューを読めませんでした', err);
    }
    return { preview, previewBlob, meta };
  });
}

/** 埋め込み JPEG を、RAW の向きに合わせて回転した ImageBitmap にする */
export async function decodePreview(blob, flip) {
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: 'none' });
  } catch {
    bmp = await createImageBitmap(blob);
  }
  return rotateBitmap(bmp, flip);
}

async function rotateBitmap(bmp, flip) {
  const turns = flipToQuarterTurns(flip);
  if (!turns) return bmp;
  const swap = turns % 2 === 1;
  const c = document.createElement('canvas');
  c.width = swap ? bmp.height : bmp.width;
  c.height = swap ? bmp.width : bmp.height;
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((turns * Math.PI) / 2);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  bmp.close();
  const out = await createImageBitmap(c);
  c.width = c.height = 0;
  return out;
}

/**
 * RAW を現像する。
 * @returns {{ width, height, raw16: Uint16Array (RGB), linear: true, meta, close() }}
 */
export async function decodeRaw(file, { maxSize = Infinity, signal, half = false } = {}) {
  // まず全画素で現像し、GPU の上限を超えるなら半分のサイズで現像し直す
  const run = (half) => withDecoder(file, { ...DECODE_SETTINGS, halfSize: half }, async (raw) => {
    const meta = summarizeMeta(await raw.metadata());
    const img = await raw.imageData();
    if (!img || !img.data) throw new Error('RAW を現像できませんでした（未対応の形式の可能性があります）');
    return { img, meta };
  }, signal);

  let { img, meta } = await run(!!half);
  if (!half && Math.max(img.width, img.height) > maxSize) ({ img, meta } = await run(true));
  if (img.colors !== 3 || img.bits !== 16) throw new Error(`未対応の出力形式です（${img.colors}ch / ${img.bits}bit）`);
  const data = img.data instanceof Uint16Array ? img.data : new Uint16Array(img.data.buffer, img.data.byteOffset, img.data.byteLength / 2);
  return {
    width: img.width,
    height: img.height,
    raw16: data,
    linear: true,
    meta,
    close() { this.raw16 = null; },
  };
}

const lin2srgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

// シェーダーの baseCurve と同じ
const baseCurve = (x) => (x >= 1 ? x : x < 0.5 ? 0.5 * (2 * x) ** 1.35 : 1 - 0.5 * (2 * (1 - x)) ** 1.35);

/**
 * 自動補正用に、リニアの RAW データから輝度ヒストグラムを作る。
 * 既定の「標準」プロファイルを通した後の明るさで数える。
 */
export function rawLumaHistogram(src) {
  const hist = new Uint32Array(256);
  const { raw16: d, width, height } = src;
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 250000)));
  const lut = new Uint8Array(4097);
  for (let i = 0; i <= 4096; i++) lut[i] = Math.round(Math.min(1, baseCurve(Math.min(1, lin2srgb((i / 4096) * 1.25)))) * 255);
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 3;
      const l = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 65535;
      hist[lut[Math.min(4096, Math.round(l * 4096))]]++;
    }
  }
  return hist;
}
