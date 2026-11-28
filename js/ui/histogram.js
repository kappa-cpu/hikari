// ヒストグラムの描画。上の左右の三角は黒つぶれ／白飛びの警告。

export function drawHistogram(canvas, hist) {
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  if (r.width === 0) return;
  const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!hist || hist.count === 0) return;

  let max = 1;
  for (const k of ['r', 'g', 'b']) for (let i = 2; i < 254; i++) max = Math.max(max, hist[k][i]);

  const pad = 4 * dpr;
  const h = H - pad;
  const path = (bins) => {
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let i = 0; i < 256; i++) {
      const v = Math.min(1, Math.sqrt(bins[i] / max));
      ctx.lineTo((i / 255) * W, H - v * h);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
  };

  ctx.globalCompositeOperation = 'lighter';
  const colors = { r: 'rgba(230,70,70,0.75)', g: 'rgba(70,200,90,0.7)', b: 'rgba(70,120,240,0.8)' };
  for (const k of ['r', 'g', 'b']) { path(hist[k]); ctx.fillStyle = colors[k]; ctx.fill(); }
  ctx.globalCompositeOperation = 'source-over';
  path(hist.l);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = dpr;
  ctx.stroke();

  // クリッピング警告
  const thr = hist.count * 0.002;
  const low = hist.r[0] + hist.g[0] + hist.b[0] > thr;
  const high = hist.r[255] + hist.g[255] + hist.b[255] > thr;
  const tri = (x, dir, on) => {
    const s = 7 * dpr;
    ctx.beginPath();
    ctx.moveTo(x, 3 * dpr);
    ctx.lineTo(x + dir * s, 3 * dpr);
    ctx.lineTo(x, 3 * dpr + s);
    ctx.closePath();
    ctx.fillStyle = on ? (dir > 0 ? '#5b8dff' : '#ff5b5b') : 'rgba(255,255,255,0.18)';
    ctx.fill();
  };
  tri(3 * dpr, 1, low);
  tri(W - 3 * dpr, -1, high);
}
