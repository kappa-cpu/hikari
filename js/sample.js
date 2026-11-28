// 「サンプル画像で試す」用に、夕景の風景画像をその場で描画して File にする（外部素材なし）。

function rand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function ridge(ctx, w, h, baseY, amp, color, r, detail = 7) {
  ctx.beginPath();
  ctx.moveTo(0, h);
  const phases = Array.from({ length: detail }, () => r() * Math.PI * 2);
  for (let x = 0; x <= w; x += 4) {
    let y = baseY;
    for (let k = 0; k < detail; k++) {
      const f = (k + 1) ** 1.6 / w * 3;
      y -= Math.sin(x * f * Math.PI + phases[k]) * amp / (k + 1) ** 1.1;
    }
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

export async function createSampleFile(w = 2400, h = 1600) {
  const r = rand(20261128);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const horizon = h * 0.62;

  // 空
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, '#1d2f5c');
  sky.addColorStop(0.45, '#5b6fa3');
  sky.addColorStop(0.8, '#e59a6b');
  sky.addColorStop(1, '#f7cf8e');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, horizon + 2);

  // 太陽
  const sx = w * 0.68, sy = horizon - h * 0.06;
  const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, h * 0.45);
  glow.addColorStop(0, 'rgba(255,245,210,1)');
  glow.addColorStop(0.06, 'rgba(255,230,170,0.95)');
  glow.addColorStop(0.25, 'rgba(255,170,100,0.35)');
  glow.addColorStop(1, 'rgba(255,140,80,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, horizon + 2);

  // 雲
  for (let i = 0; i < 14; i++) {
    const cx = r() * w, cy = h * (0.08 + r() * 0.35), rw = w * (0.08 + r() * 0.18);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rw);
    g.addColorStop(0, `rgba(255,${190 + r() * 40},${170 + r() * 40},0.35)`);
    g.addColorStop(1, 'rgba(255,200,180,0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, 0.22);
    ctx.translate(-cx, -cy);
    ctx.fillStyle = g;
    ctx.fillRect(cx - rw, cy - rw, rw * 2, rw * 2);
    ctx.restore();
  }

  // 山並み（遠景ほど霞む）
  ridge(ctx, w, h, horizon - h * 0.05, h * 0.09, '#8a7aa0', r);
  ridge(ctx, w, h, horizon - h * 0.01, h * 0.07, '#5d557a', r);
  ridge(ctx, w, h, horizon + h * 0.02, h * 0.05, '#3a3a58', r);

  // 湖
  const lake = ctx.createLinearGradient(0, horizon + h * 0.03, 0, h);
  lake.addColorStop(0, '#e8b688');
  lake.addColorStop(0.3, '#7d7ea8');
  lake.addColorStop(1, '#1b2440');
  ctx.fillStyle = lake;
  ctx.fillRect(0, horizon + h * 0.03, w, h);
  // 水面の反射
  for (let i = 0; i < 260; i++) {
    const y = horizon + h * 0.04 + (r() ** 1.6) * h * 0.3;
    const len = w * (0.01 + r() * 0.06) * (1 - (y - horizon) / h);
    const x = sx + (r() - 0.5) * w * 0.12 * (1 + (y - horizon) / (h * 0.2));
    ctx.fillStyle = `rgba(255,${200 + r() * 50},${150 + r() * 60},${0.25 + r() * 0.5})`;
    ctx.fillRect(x - len / 2, y, len, 1 + r() * 2);
  }

  // 手前の岸と木
  ridge(ctx, w, h, h * 0.9, h * 0.04, '#141a12', r, 5);
  for (let i = 0; i < 26; i++) {
    const tx = (i < 13 ? r() * w * 0.28 : w * 0.82 + r() * w * 0.18);
    const th = h * (0.18 + r() * 0.22), tb = h * (0.9 + r() * 0.05);
    ctx.beginPath();
    ctx.moveTo(tx, tb - th);
    ctx.lineTo(tx - th * 0.16, tb);
    ctx.lineTo(tx + th * 0.16, tb);
    ctx.closePath();
    ctx.fillStyle = i % 3 ? '#16241a' : '#1c2e1f';
    ctx.fill();
  }

  // 色の確認用パッチ（HSL 調整の練習に）
  const colors = ['#d63c3c', '#e8862e', '#e6cf35', '#3fa34d', '#36b7bf', '#3466d6', '#8545c0', '#cf3d97'];
  const ps = Math.round(w * 0.028), px0 = Math.round(w * 0.035), py0 = Math.round(h * 0.06);
  ctx.fillStyle = 'rgba(15,15,18,0.55)';
  ctx.fillRect(px0 - 10, py0 - 10, colors.length * (ps + 6) + 14, ps + 20);
  colors.forEach((col, i) => { ctx.fillStyle = col; ctx.fillRect(px0 + i * (ps + 6), py0, ps, ps); });

  // わずかなノイズ（ノイズ軽減・シャープの確認用）
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (r() + r() - 1) * 9;
    d[i] += n; d[i + 1] += n; d[i + 2] += n + (r() - 0.5) * 6;
  }
  ctx.putImageData(img, 0, 0);

  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
  return new File([blob], 'sample-sunset.jpg', { type: 'image/jpeg', lastModified: 1764300000000 });
}
