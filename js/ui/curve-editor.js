// トーンカーブ編集。クリックで点を追加、ドラッグで移動、ダブルクリックか枠外へドラッグで削除。
import { monotoneSpline, CURVE_PRESETS } from '../curve.js';

const CH = {
  rgb: { label: 'RGB', color: '#e8e9eb' },
  r: { label: 'R', color: '#ff6b6b' },
  g: { label: 'G', color: '#5fd37a' },
  b: { label: 'B', color: '#6f9dff' },
};
const PAD = 8;
const HIT = 10;

export class CurveEditor {
  constructor(container, { onInput, onCommit }) {
    this.onInput = onInput;
    this.onCommit = onCommit;
    this.channel = 'rgb';
    this.curve = { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
    this.hist = null;
    this.drag = null;
    this.hover = -1;

    container.innerHTML = '';
    const tabs = document.createElement('div');
    tabs.className = 'seg wide curve-tabs';
    for (const [key, c] of Object.entries(CH)) {
      const b = document.createElement('button');
      b.dataset.ch = key;
      b.textContent = c.label;
      if (key === 'rgb') b.classList.add('active');
      b.addEventListener('click', () => {
        this.channel = key;
        tabs.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
        this.draw();
      });
      tabs.append(b);
    }
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'curve-canvas';
    const foot = document.createElement('div');
    foot.className = 'curve-foot';
    this.readout = document.createElement('span');
    this.readout.className = 'curve-readout';
    this.readout.textContent = 'クリックで点を追加';
    const sel = document.createElement('select');
    sel.title = 'カーブのプリセット';
    sel.innerHTML = '<option value="">プリセット…</option>'
      + Object.entries(CURVE_PRESETS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join('');
    sel.addEventListener('change', () => {
      const p = CURVE_PRESETS[sel.value];
      sel.value = '';
      if (!p) return;
      this.curve[this.channel] = p.points.map((q) => [...q]);
      this.emit(true);
    });
    foot.append(this.readout, sel);
    container.append(tabs, this.canvas, foot);

    this.canvas.addEventListener('pointerdown', (e) => this.down(e));
    this.canvas.addEventListener('pointermove', (e) => this.move(e));
    this.canvas.addEventListener('pointerup', (e) => this.up(e));
    this.canvas.addEventListener('pointercancel', (e) => this.up(e));
    this.canvas.addEventListener('pointerleave', () => { if (!this.drag) { this.hover = -1; this.draw(); } });
    this.canvas.addEventListener('dblclick', (e) => this.dbl(e));
    new ResizeObserver(() => this.draw()).observe(this.canvas);
  }

  setCurve(curve) {
    if (this.drag) return; // 自分の操作中は外部更新で上書きしない
    this.curve = JSON.parse(JSON.stringify(curve));
    this.draw();
  }

  setHistogram(hist) { this.hist = hist; this.draw(); }

  emit(commit) {
    const copy = JSON.parse(JSON.stringify(this.curve));
    this.onInput(copy);
    if (commit) this.onCommit(copy);
    this.draw();
  }

  // 座標変換（CSS px）
  get area() {
    const r = this.canvas.getBoundingClientRect();
    return { w: r.width - PAD * 2, h: r.height - PAD * 2, rect: r };
  }
  toPx([x, y]) { const a = this.area; return [PAD + x * a.w, PAD + (1 - y) * a.h]; }
  fromEvent(e) {
    const a = this.area;
    return [(e.clientX - a.rect.left - PAD) / a.w, 1 - (e.clientY - a.rect.top - PAD) / a.h];
  }

  hitTest(e) {
    const pts = this.curve[this.channel];
    const a = this.area;
    const mx = e.clientX - a.rect.left, my = e.clientY - a.rect.top;
    let best = -1, bestD = HIT;
    pts.forEach((p, i) => {
      const [px, py] = this.toPx(p);
      const d = Math.hypot(px - mx, py - my);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  down(e) {
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    let idx = this.hitTest(e);
    const pts = this.curve[this.channel];
    if (idx < 0) {
      const [x, y] = this.fromEvent(e).map((v) => Math.min(1, Math.max(0, v)));
      if (x <= pts[0][0] + 0.02 || x >= pts[pts.length - 1][0] - 0.02) return;
      idx = pts.findIndex((p) => p[0] > x);
      pts.splice(idx, 0, [x, y]);
      this.emit(false);
    }
    this.drag = { idx, moved: false };
  }

  move(e) {
    const pts = this.curve[this.channel];
    if (!this.drag) {
      const h = this.hitTest(e);
      if (h !== this.hover) { this.hover = h; this.draw(); }
      const [x] = this.fromEvent(e);
      if (x >= 0 && x <= 1 && h < 0) {
        const y = Math.min(1, Math.max(0, monotoneSpline(pts)(x)));
        this.readout.textContent = `入力 ${Math.round(x * 255)} / 出力 ${Math.round(y * 255)}`;
      }
      return;
    }
    const { idx } = this.drag;
    const [rx, ry] = this.fromEvent(e);
    const last = pts.length - 1;
    const isEnd = idx === 0 || idx === last;
    // 内側の点は枠の外へ大きくドラッグすると削除
    if (!isEnd && (ry < -0.12 || ry > 1.12 || rx < -0.12 || rx > 1.12)) {
      pts.splice(idx, 1);
      this.drag = null;
      this.hover = -1;
      this.emit(true);
      return;
    }
    const minX = idx === 0 ? 0 : pts[idx - 1][0] + 0.01;
    const maxX = idx === last ? 1 : pts[idx + 1][0] - 0.01;
    const x = Math.min(maxX, Math.max(minX, rx));
    const y = Math.min(1, Math.max(0, ry));
    pts[idx] = [x, y];
    this.drag.moved = true;
    this.readout.textContent = `入力 ${Math.round(x * 255)} / 出力 ${Math.round(y * 255)}`;
    this.emit(false);
  }

  up(e) {
    if (!this.drag) return;
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* noop */ }
    this.drag = null;
    this.emit(true);
  }

  dbl(e) {
    const idx = this.hitTest(e);
    const pts = this.curve[this.channel];
    if (idx > 0 && idx < pts.length - 1) {
      pts.splice(idx, 1);
      this.emit(true);
    } else if (idx < 0 && pts.length === 2) {
      // 何もない所のダブルクリックで線形に戻す
      this.curve[this.channel] = [[0, 0], [1, 1]];
      this.emit(true);
    }
  }

  draw() {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const r = c.getBoundingClientRect();
    if (r.width === 0) return;
    const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    const aw = r.width - PAD * 2, ah = r.height - PAD * 2;

    // ヒストグラム
    if (this.hist) {
      const key = this.channel === 'rgb' ? 'l' : this.channel;
      const bins = this.hist[key];
      let max = 1;
      for (let i = 1; i < 255; i++) max = Math.max(max, bins[i]);
      ctx.beginPath();
      ctx.moveTo(PAD, PAD + ah);
      for (let i = 0; i < 256; i++) {
        const v = Math.sqrt(Math.min(1, bins[i] / max));
        ctx.lineTo(PAD + (i / 255) * aw, PAD + ah - v * ah * 0.9);
      }
      ctx.lineTo(PAD + aw, PAD + ah);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fill();
    }

    // グリッド
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 4; i++) {
      const x = Math.round(PAD + (aw * i) / 4) + 0.5, y = Math.round(PAD + (ah * i) / 4) + 0.5;
      ctx.moveTo(x, PAD); ctx.lineTo(x, PAD + ah);
      ctx.moveTo(PAD, y); ctx.lineTo(PAD + aw, y);
    }
    ctx.stroke();
    ctx.strokeRect(PAD + 0.5, PAD + 0.5, aw - 1, ah - 1);
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(PAD, PAD + ah); ctx.lineTo(PAD + aw, PAD);
    ctx.stroke();
    ctx.setLineDash([]);

    // 他チャンネルのカーブ（RGB 表示時に薄く）
    const drawCurve = (pts, color, width) => {
      const f = monotoneSpline(pts);
      ctx.beginPath();
      for (let i = 0; i <= aw; i++) {
        const x = i / aw;
        const y = Math.min(1, Math.max(0, f(x)));
        const px = PAD + i, py = PAD + (1 - y) * ah;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    if (this.channel === 'rgb') {
      for (const k of ['r', 'g', 'b']) {
        const pts = this.curve[k];
        if (!(pts.length === 2 && pts[0][1] === 0 && pts[1][1] === 1 && pts[0][0] === 0 && pts[1][0] === 1)) {
          drawCurve(pts, CH[k].color + '66', 1);
        }
      }
    }
    const pts = this.curve[this.channel];
    drawCurve(pts, CH[this.channel].color, 1.6);

    pts.forEach((p, i) => {
      const [px, py] = this.toPx(p);
      ctx.beginPath();
      ctx.arc(px, py, i === this.hover || (this.drag && this.drag.idx === i) ? 5 : 4, 0, Math.PI * 2);
      ctx.fillStyle = '#16171a';
      ctx.fill();
      ctx.strokeStyle = CH[this.channel].color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
  }
}
