// 2D アフィン変換と、切り抜き・回転・反転のジオメトリ計算。
// アフィン行列は [a, b, c, d, e, f] で x' = a*x + c*y + e, y' = b*x + d*y + f を表す。
// 座標系はすべて「左上原点・y 下向き」。

export const Affine = {
  identity: () => [1, 0, 0, 1, 0, 0],
  translate: (x, y) => [1, 0, 0, 1, x, y],
  scale: (sx, sy = sx) => [sx, 0, 0, sy, 0, 0],
  rotate(rad) {
    const c = Math.cos(rad), s = Math.sin(rad);
    return [c, s, -s, c, 0, 0];
  },
  /** m ∘ n（先に n、次に m を適用） */
  mul(m, n) {
    return [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5],
    ];
  },
  /** 右から順に適用される合成: chain(A, B, C) = A ∘ B ∘ C */
  chain(...ms) {
    return ms.reduce((acc, m) => Affine.mul(acc, m), Affine.identity());
  },
  invert(m) {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-12) throw new Error('非可逆な行列です');
    const ia = m[3] / det, ib = -m[1] / det, ic = -m[2] / det, id = m[0] / det;
    return [ia, ib, ic, id, -(ia * m[4] + ic * m[5]), -(ib * m[4] + id * m[5])];
  },
  apply(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  },
  /** WebGL の mat3（列優先）へ変換 */
  toMat3(m) {
    return new Float32Array([m[0], m[1], 0, m[2], m[3], 0, m[4], m[5], 1]);
  },
};

/** 90° 回転を反映した画像サイズ */
export function orientedSize(width, height, rotate) {
  return rotate % 2 === 1 ? [height, width] : [width, height];
}

/**
 * 「向き補正後の画像のピクセル座標」→「元画像の UV(0..1)」の変換。
 * rotate: 時計回りの 90° 単位回転数 (0..3)。反転は向き補正後の画像に対して適用。
 */
export function orientToSourceUV(width, height, { rotate = 0, flipH = false, flipV = false }) {
  const [wo, ho] = orientedSize(width, height, rotate);
  const norm = Affine.scale(1 / wo, 1 / ho);
  const flip = [flipH ? -1 : 1, 0, 0, flipV ? -1 : 1, flipH ? 1 : 0, flipV ? 1 : 0];
  const rot = [
    [1, 0, 0, 1, 0, 0],
    [0, -1, 1, 0, 0, 1],
    [-1, 0, 0, -1, 1, 1],
    [0, 1, -1, 0, 1, 0],
  ][((rotate % 4) + 4) % 4];
  return Affine.chain(rot, flip, norm);
}

/**
 * 「切り抜き空間 q」→「向き補正後の画像ピクセル p」の変換。
 * q は画像中心を原点とし、傾き補正の角度だけ回転した座標系。切り抜き枠は q 空間で軸に平行。
 * angle(度) が正のとき、画像は画面上で時計回りに回る。
 */
export function cropSpaceToOriented(wo, ho, angleDeg) {
  const rad = (-angleDeg * Math.PI) / 180;
  return Affine.chain(Affine.translate(wo / 2, ho / 2), Affine.rotate(rad));
}

/** 正規化された切り抜き（中心オフセットとサイズを画像サイズ比で保持）を q 空間のピクセル矩形へ */
export function cropToRect(crop, wo, ho) {
  return { cx: crop.x * wo, cy: crop.y * ho, w: crop.w * wo, h: crop.h * ho };
}

export function rectToCrop(rect, wo, ho) {
  return { x: rect.cx / wo, y: rect.cy / ho, w: rect.w / wo, h: rect.h / ho };
}

/** q 空間での回転後画像の外接矩形（原点中心） */
export function rotatedBounds(wo, ho, angleDeg) {
  const r = (angleDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  return { cx: 0, cy: 0, w: wo * c + ho * s, h: wo * s + ho * c };
}

/** 矩形の 4 隅が画像内に収まっているか */
export function rectInsideImage(rect, wo, ho, angleDeg, eps = 0.5) {
  const m = cropSpaceToOriented(wo, ho, angleDeg);
  const hw = rect.w / 2, hh = rect.h / 2;
  for (const [dx, dy] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) {
    const [px, py] = Affine.apply(m, rect.cx + dx, rect.cy + dy);
    if (px < -eps || py < -eps || px > wo + eps || py > ho + eps) return false;
  }
  return true;
}

function lerpRect(a, b, t) {
  return {
    cx: a.cx + (b.cx - a.cx) * t,
    cy: a.cy + (b.cy - a.cy) * t,
    w: a.w + (b.w - a.w) * t,
    h: a.h + (b.h - a.h) * t,
  };
}

/** from（有効）から to へ向かって、画像内に収まる最も遠い矩形を返す */
export function constrainRectMove(from, to, wo, ho, angleDeg) {
  if (rectInsideImage(to, wo, ho, angleDeg)) return to;
  if (!rectInsideImage(from, wo, ho, angleDeg)) return fitRect(to, wo, ho, angleDeg);
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (rectInsideImage(lerpRect(from, to, mid), wo, ho, angleDeg)) lo = mid;
    else hi = mid;
  }
  return lerpRect(from, to, lo);
}

/** 縦横比を保ったまま矩形を縮小（必要なら中心も原点側へ寄せる）して画像内に収める */
export function fitRect(rect, wo, ho, angleDeg) {
  if (rectInsideImage(rect, wo, ho, angleDeg)) return rect;
  let center = { cx: rect.cx, cy: rect.cy };
  // 中心点自体が画像外なら、原点（画像中心）方向へ寄せる
  const centerOk = (cx, cy) => rectInsideImage({ cx, cy, w: 2, h: 2 }, wo, ho, angleDeg, 0);
  if (!centerOk(center.cx, center.cy)) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (centerOk(rect.cx * mid, rect.cy * mid)) lo = mid; else hi = mid;
    }
    center = { cx: rect.cx * lo * 0.98, cy: rect.cy * lo * 0.98 };
  }
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const r = { ...center, w: rect.w * mid, h: rect.h * mid };
    if (rectInsideImage(r, wo, ho, angleDeg)) lo = mid; else hi = mid;
  }
  return { ...center, w: rect.w * lo, h: rect.h * lo };
}

/** 指定した縦横比（w/h）で、中心を保ったまま画像内に入る最大の矩形 */
export function maxRectWithAspect(ratio, center, wo, ho, angleDeg) {
  const big = Math.max(wo, ho) * 2;
  const rect = ratio >= 1
    ? { cx: center.cx, cy: center.cy, w: big, h: big / ratio }
    : { cx: center.cx, cy: center.cy, w: big * ratio, h: big };
  return fitRect(rect, wo, ho, angleDeg);
}

/**
 * 表示（またはレンダリング先）のための変換一式を作る。
 * opts:
 *   width, height     : 元画像サイズ
 *   geometry          : 設定の geometry
 *   canvasW, canvasH  : レンダリング先のピクセルサイズ
 *   cropMode          : true なら回転後の画像全体を表示
 *   scale             : 'fit' または 数値（キャンバス px / 画像 px）
 *   pan               : {x, y}（q 空間の px）
 *   padding           : fit 時の余白（キャンバス px）
 */
export function buildView(opts) {
  const { width, height, geometry: g, canvasW, canvasH } = opts;
  const cropMode = !!opts.cropMode;
  const padding = opts.padding ?? 0;
  const pan = opts.pan ?? { x: 0, y: 0 };
  const [wo, ho] = orientedSize(width, height, g.rotate);
  const cropRect = cropToRect(g.crop, wo, ho);
  const frame = cropMode ? rotatedBounds(wo, ho, g.angle) : cropRect;

  const fitScale = Math.max(1e-6, Math.min(
    (canvasW - padding * 2) / frame.w,
    (canvasH - padding * 2) / frame.h,
  ));
  const scale = opts.scale === 'fit' || opts.scale == null ? fitScale : opts.scale;

  const canvasToQ = Affine.chain(
    Affine.translate(frame.cx + pan.x, frame.cy + pan.y),
    Affine.scale(1 / scale),
    Affine.translate(-canvasW / 2, -canvasH / 2),
  );
  const qToCanvas = Affine.invert(canvasToQ);
  const qToOriented = cropSpaceToOriented(wo, ho, g.angle);
  const toSrc = Affine.chain(orientToSourceUV(width, height, g), qToOriented, canvasToQ);
  const toCrop = Affine.chain(
    Affine.scale(1 / cropRect.w, 1 / cropRect.h),
    Affine.translate(-(cropRect.cx - cropRect.w / 2), -(cropRect.cy - cropRect.h / 2)),
    canvasToQ,
  );
  return { wo, ho, frame, cropRect, scale, fitScale, canvasToQ, qToCanvas, toSrc, toCrop };
}

/** 切り抜き後の出力サイズ（元画像ピクセル単位） */
export function croppedPixelSize(width, height, geometry) {
  const [wo, ho] = orientedSize(width, height, geometry.rotate);
  return [Math.max(1, Math.round(geometry.crop.w * wo)), Math.max(1, Math.round(geometry.crop.h * ho))];
}
