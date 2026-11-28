// トーンカーブ: 単調 3 次補間（Fritsch–Carlson）と LUT 生成。

/** 点列 [[x, y], ...]（x 昇順）を補間する関数を返す。範囲外は端点の値。 */
export function monotoneSpline(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  if (n === 0) return (x) => x;
  if (n === 1) return () => pts[0][1];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const dx = [], slope = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(1e-9, xs[i + 1] - xs[i]);
    slope[i] = (ys[i + 1] - ys[i]) / dx[i];
  }
  const m = new Array(n);
  m[0] = slope[0];
  m[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  }
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / slope[i], b = m[i + 1] / slope[i];
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * slope[i];
      m[i + 1] = t * b * slope[i];
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = dx[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i]
      + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

export const IDENTITY_CURVE = Object.freeze([[0, 0], [1, 1]]);

export function isIdentityCurve(points) {
  return points.length === 2 && points[0][0] === 0 && points[0][1] === 0
    && points[1][0] === 1 && points[1][1] === 1;
}

export function curvesAreIdentity(curve) {
  return ['rgb', 'r', 'g', 'b'].every((k) => isIdentityCurve(curve[k]));
}

/** RGB 合成カーブ → チャンネル別カーブの順に適用した 256 段の RGBA LUT */
export function buildCurveLUT(curve) {
  const master = monotoneSpline(curve.rgb);
  const ch = [monotoneSpline(curve.r), monotoneSpline(curve.g), monotoneSpline(curve.b)];
  const lut = new Uint8Array(256 * 4);
  const clamp = (v) => Math.min(1, Math.max(0, v));
  for (let i = 0; i < 256; i++) {
    const m = clamp(master(i / 255));
    for (let c = 0; c < 3; c++) lut[i * 4 + c] = Math.round(clamp(ch[c](m)) * 255);
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

export const CURVE_PRESETS = {
  linear: { label: '線形', points: [[0, 0], [1, 1]] },
  medium: { label: 'コントラスト（中）', points: [[0, 0], [0.25, 0.2], [0.75, 0.8], [1, 1]] },
  strong: { label: 'コントラスト（強）', points: [[0, 0], [0.25, 0.15], [0.75, 0.85], [1, 1]] },
  fade: { label: 'フェード', points: [[0, 0.08], [0.25, 0.26], [0.75, 0.76], [1, 0.95]] },
};
