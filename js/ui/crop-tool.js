// 切り抜きツール（オーバーレイ上の操作と描画）。座標はキャンバスのデバイス px。
import {
  Affine, cropToRect, rectToCrop, constrainRectMove, fitRect, maxRectWithAspect, rectInsideImage,
} from '../geometry.js';

export const ASPECTS = [
  { id: 'free', label: '自由' },
  { id: 'original', label: '元画像' },
  { id: '1:1', label: '1:1' },
  { id: '4:3', label: '4:3' },
  { id: '3:2', label: '3:2' },
  { id: '5:4', label: '5:4' },
  { id: '16:9', label: '16:9' },
];

/** 縦横比（w/h）。自由なら null */
export function aspectRatio(aspect, wo, ho) {
  if (!aspect || aspect === 'free') return null;
  if (aspect === 'original') return wo / ho;
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspect);
  return m ? Number(m[1]) / Number(m[2]) : null;
}

export function swapAspect(aspect, wo, ho) {
  if (aspect === 'original') return `${ho}:${wo}`;
  const m = /^(.+):(.+)$/.exec(aspect || '');
  return m ? `${m[2]}:${m[1]}` : aspect;
}

const MIN_SIZE = 24; // 画像 px

export class CropTool {
  /**
   * @param ctx.getView()      現在の表示変換（buildView の結果）
   * @param ctx.getGeometry()  現在の geometry
   * @param ctx.setGeometry(g, commit)
   */
  constructor(ctx) {
    this.ctx = ctx;
    this.drag = null;
    this.hoverMode = null;
  }

  rectOnCanvas(view) {
    const r = view.cropRect;
    const [x0, y0] = Affine.apply(view.qToCanvas, r.cx - r.w / 2, r.cy - r.h / 2);
    const [x1, y1] = Affine.apply(view.qToCanvas, r.cx + r.w / 2, r.cy + r.h / 2);
    return { x0, y0, x1, y1 };
  }

  hit(view, x, y, dpr) {
    const { x0, y0, x1, y1 } = this.rectOnCanvas(view);
    const tol = 10 * dpr;
    const nearL = Math.abs(x - x0) < tol, nearR = Math.abs(x - x1) < tol;
    const nearT = Math.abs(y - y0) < tol, nearB = Math.abs(y - y1) < tol;
    const inX = x > x0 - tol && x < x1 + tol, inY = y > y0 - tol && y < y1 + tol;
    if (nearT && nearL) return 'nw';
    if (nearT && nearR) return 'ne';
    if (nearB && nearL) return 'sw';
    if (nearB && nearR) return 'se';
    if (nearT && inX) return 'n';
    if (nearB && inX) return 's';
    if (nearL && inY) return 'w';
    if (nearR && inY) return 'e';
    if (x > x0 && x < x1 && y > y0 && y < y1) return 'move';
    return 'rotate';
  }

  static cursor(mode) {
    return {
      nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
      n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', move: 'move', rotate: 'alias',
    }[mode] || 'default';
  }

  down(x, y, dpr) {
    const view = this.ctx.getView();
    const g = this.ctx.getGeometry();
    const mode = this.hit(view, x, y, dpr);
    const rect = cropToRect(g.crop, view.wo, view.ho);
    const [qx, qy] = Affine.apply(view.canvasToQ, x, y);
    const [ccx, ccy] = Affine.apply(view.qToCanvas, rect.cx, rect.cy);
    this.drag = {
      mode, view, g: JSON.parse(JSON.stringify(g)), start: rect, last: rect, q0: [qx, qy],
      a0: Math.atan2(y - ccy, x - ccx), center: [ccx, ccy],
    };
    return mode;
  }

  move(x, y, dpr) {
    if (!this.drag) {
      this.hoverMode = this.hit(this.ctx.getView(), x, y, dpr);
      return CropTool.cursor(this.hoverMode);
    }
    const d = this.drag;
    const { view, g } = d;
    const { wo, ho } = view;
    // ドラッグ開始時の表示変換で座標を解釈する（回転中に表示が変わってもぶれないように）
    const [qx, qy] = Affine.apply(view.canvasToQ, x, y);
    const s = d.start;
    const ratio = aspectRatio(g.aspect, wo, ho);
    let geo = { ...g };

    if (d.mode === 'rotate') {
      const a = Math.atan2(y - d.center[1], x - d.center[0]);
      let delta = ((a - d.a0) * 180) / Math.PI;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      const angle = Math.max(-45, Math.min(45, Math.round((g.angle + delta) * 10) / 10));
      const rect = fitRect(s, wo, ho, angle);
      geo = { ...g, angle, crop: rectToCrop(rect, wo, ho) };
    } else {
      let cand;
      if (d.mode === 'move') {
        cand = { ...s, cx: s.cx + (qx - d.q0[0]), cy: s.cy + (qy - d.q0[1]) };
      } else {
        const left = s.cx - s.w / 2, right = s.cx + s.w / 2, top = s.cy - s.h / 2, bottom = s.cy + s.h / 2;
        const m = d.mode;
        if (m.length === 2) {
          const sx = m.includes('e') ? 1 : -1, sy = m.includes('s') ? 1 : -1;
          const ax = sx > 0 ? left : right, ay = sy > 0 ? top : bottom;
          let w = Math.max(MIN_SIZE, sx * (qx - ax));
          let h = Math.max(MIN_SIZE, sy * (qy - ay));
          if (ratio) { if (w / h > ratio) w = h * ratio; else h = w / ratio; }
          cand = { cx: ax + (sx * w) / 2, cy: ay + (sy * h) / 2, w, h };
        } else if (m === 'e' || m === 'w') {
          const sx = m === 'e' ? 1 : -1, ax = sx > 0 ? left : right;
          const w = Math.max(MIN_SIZE, sx * (qx - ax));
          const h = ratio ? w / ratio : s.h;
          cand = { cx: ax + (sx * w) / 2, cy: s.cy, w, h };
        } else {
          const sy = m === 's' ? 1 : -1, ay = sy > 0 ? top : bottom;
          const h = Math.max(MIN_SIZE, sy * (qy - ay));
          const w = ratio ? h * ratio : s.w;
          cand = { cx: s.cx, cy: ay + (sy * h) / 2, w, h };
        }
      }
      const rect = constrainRectMove(d.last, cand, wo, ho, g.angle);
      d.last = rect;
      geo = { ...g, crop: rectToCrop(rect, wo, ho) };
    }
    this.ctx.setGeometry(geo, false);
    return CropTool.cursor(d.mode);
  }

  up() {
    if (!this.drag) return false;
    const mode = this.drag.mode;
    this.drag = null;
    this.ctx.setGeometry(this.ctx.getGeometry(), true, mode === 'rotate' ? '角度補正' : '切り抜き');
    return true;
  }

  draw(ctx, view, w, h, dpr) {
    const { x0, y0, x1, y1 } = this.rectOnCanvas(view);
    ctx.save();
    ctx.fillStyle = 'rgba(10,10,12,0.62)';
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.fill('evenodd');

    const rw = x1 - x0, rh = y1 - y0;
    const fine = this.drag && this.drag.mode === 'rotate';
    const n = fine ? 9 : 3;
    ctx.strokeStyle = fine ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.4)';
    ctx.lineWidth = dpr;
    ctx.beginPath();
    for (let i = 1; i < n; i++) {
      ctx.moveTo(x0 + (rw * i) / n, y0); ctx.lineTo(x0 + (rw * i) / n, y1);
      ctx.moveTo(x0, y0 + (rh * i) / n); ctx.lineTo(x1, y0 + (rh * i) / n);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.2 * dpr;
    ctx.strokeRect(x0, y0, rw, rh);

    const L = Math.min(18 * dpr, rw / 3, rh / 3);
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = '#fff';
    ctx.beginPath();
    for (const [cx, cy, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
      ctx.moveTo(cx, cy + sy * L); ctx.lineTo(cx, cy); ctx.lineTo(cx + sx * L, cy);
    }
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, M = L * 0.6;
    ctx.moveTo(mx - M, y0); ctx.lineTo(mx + M, y0);
    ctx.moveTo(mx - M, y1); ctx.lineTo(mx + M, y1);
    ctx.moveTo(x0, my - M); ctx.lineTo(x0, my + M);
    ctx.moveTo(x1, my - M); ctx.lineTo(x1, my + M);
    ctx.stroke();

    // サイズ表示
    const label = `${Math.round(view.cropRect.w)} × ${Math.round(view.cropRect.h)}`;
    ctx.font = `${11 * dpr}px system-ui, sans-serif`;
    const tw = ctx.measureText(label).width + 12 * dpr;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(x0, y1 + 6 * dpr, tw, 18 * dpr);
    ctx.fillStyle = '#ddd';
    ctx.fillText(label, x0 + 6 * dpr, y1 + 19 * dpr);
    ctx.restore();
  }
}

/** 縦横比を変えたときの新しい切り抜き */
export function applyAspect(geometry, aspect, wo, ho) {
  const rect = cropToRect(geometry.crop, wo, ho);
  let ratio = aspectRatio(aspect, wo, ho);
  if (!ratio) return { ...geometry, aspect: 'free' };
  // 今の枠が縦長なら縦向きの比率にする
  if (rect.h > rect.w && ratio > 1) { ratio = 1 / ratio; aspect = swapAspect(aspect, wo, ho); }
  const r = maxRectWithAspect(ratio, { cx: rect.cx, cy: rect.cy }, wo, ho, geometry.angle);
  return { ...geometry, aspect, crop: rectToCrop(r, wo, ho) };
}

export function fullCrop(wo, ho, angle) {
  const r = fitRect({ cx: 0, cy: 0, w: wo, h: ho }, wo, ho, angle);
  return rectToCrop(r, wo, ho);
}

export { rectInsideImage };
