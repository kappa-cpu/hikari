// node --test で実行できる、DOM を使わない部分のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monotoneSpline, buildCurveLUT } from '../js/curve.js';
import {
  Affine, buildView, orientToSourceUV, rectInsideImage, fitRect, maxRectWithAspect, constrainRectMove,
} from '../js/geometry.js';
import { crc32, createZip } from '../js/zip.js';
import { defaultSettings, normalizeSettings, toShaderParams, withAdjustments, adjustmentsOf, isEdited } from '../js/settings.js';
import { autoTone } from '../js/images.js';
import { floatToHalf } from '../js/renderer.js';
import { isRawFile } from '../js/raw.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('単調スプラインは点を通り、単調性を保つ', () => {
  const pts = [[0, 0], [0.3, 0.1], [0.6, 0.9], [1, 1]];
  const f = monotoneSpline(pts);
  for (const [x, y] of pts) near(f(x), y);
  let prev = -1;
  for (let i = 0; i <= 1000; i++) {
    const v = f(i / 1000);
    assert.ok(v >= prev - 1e-9, '単調増加');
    prev = v;
  }
  assert.equal(f(-1), 0);
  assert.equal(f(2), 1);
});

test('恒等カーブの LUT は恒等', () => {
  const line = [[0, 0], [1, 1]];
  const lut = buildCurveLUT({ rgb: line, r: line, g: line, b: line });
  for (let i = 0; i < 256; i++) {
    assert.equal(lut[i * 4], i);
    assert.equal(lut[i * 4 + 3], 255);
  }
});

test('アフィン変換の逆行列', () => {
  const m = Affine.chain(Affine.translate(10, -3), Affine.rotate(0.4), Affine.scale(2, 0.5));
  const inv = Affine.invert(m);
  const [x, y] = Affine.apply(m, 3, 7);
  const [bx, by] = Affine.apply(inv, x, y);
  near(bx, 3); near(by, 7);
});

test('90° 回転と反転の UV 変換', () => {
  // 幅 4 × 高さ 2 の画像を右に 90° 回すと 2 × 4。左上の点は元画像の左下
  const m = orientToSourceUV(4, 2, { rotate: 1 });
  const [s, t] = Affine.apply(m, 0, 0);
  near(s, 0); near(t, 1);
  const flip = orientToSourceUV(4, 2, { rotate: 0, flipH: true });
  const [s2] = Affine.apply(flip, 0, 1);
  near(s2, 1);
});

test('表示変換: 全体表示でキャンバス中央は画像中央', () => {
  const v = buildView({ width: 4000, height: 3000, geometry: defaultSettings().geometry, canvasW: 800, canvasH: 600, scale: 'fit' });
  const [s, t] = Affine.apply(v.toSrc, 400, 300);
  near(s, 0.5); near(t, 0.5);
  near(v.scale, 0.2);
  const [u0, v0] = Affine.apply(v.toCrop, 0, 0);
  near(u0, 0); near(v0, 0);
});

test('傾き補正すると切り抜きは画像内に収まるよう縮む', () => {
  const full = { cx: 0, cy: 0, w: 3000, h: 2000 };
  assert.ok(rectInsideImage(full, 3000, 2000, 0));
  assert.ok(!rectInsideImage(full, 3000, 2000, 10));
  const fit = fitRect(full, 3000, 2000, 10);
  assert.ok(rectInsideImage(fit, 3000, 2000, 10));
  near(fit.w / fit.h, 1.5, 1e-6);
  assert.ok(fit.w > 2000 && fit.w < 3000);
});

test('縦横比を指定した最大矩形', () => {
  const r = maxRectWithAspect(1, { cx: 0, cy: 0 }, 3000, 2000, 0);
  near(r.w, 2000, 1); near(r.h, 2000, 1);
});

test('はみ出す移動は境界で止まる', () => {
  const from = { cx: 0, cy: 0, w: 1000, h: 1000 };
  const to = { cx: 5000, cy: 0, w: 1000, h: 1000 };
  const r = constrainRectMove(from, to, 3000, 2000, 0);
  near(r.cx, 1000, 1);
});

test('CRC32 と ZIP', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const zip = createZip([{ name: 'a.txt', data: new TextEncoder().encode('hello') }]);
  const dv = new DataView(zip.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  assert.equal(dv.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(dv.getUint16(zip.length - 22 + 10, true), 1);
});

test('設定の正規化・コピー', () => {
  const s = normalizeSettings({ exposure: 1.5, contrast: 'x', hue: [1, 2], geometry: { rotate: 5, angle: 99 } });
  assert.equal(s.exposure, 1.5);
  assert.equal(s.contrast, 0);
  assert.equal(s.hue.length, 8);
  assert.equal(s.geometry.rotate, 0);
  assert.equal(s.geometry.angle, 45);
  const base = defaultSettings();
  assert.equal(isEdited(base), false);
  const edited = withAdjustments(base, { ...adjustmentsOf(base), vibrance: 30 });
  assert.equal(edited.vibrance, 30);
  assert.equal(isEdited(edited), true);
  const p = toShaderParams(edited);
  near(p.vibrance, 0.3);
  near(0.2126 * p.wb[0] + 0.7152 * p.wb[1] + 0.0722 * p.wb[2], 1);
});

test('自動補正は暗い写真を明るくする', () => {
  const hist = new Uint32Array(256);
  for (let i = 0; i < 256; i++) hist[i] = i < 90 ? 100 : 1;
  const a = autoTone(hist);
  assert.ok(a.exposure > 0);
});

test('半精度浮動小数点への変換', () => {
  assert.equal(floatToHalf(0), 0);
  assert.equal(floatToHalf(1), 0x3c00);
  assert.equal(floatToHalf(0.5), 0x3800);
  assert.equal(floatToHalf(-2), 0xc000);
  // 1/65535 のような小さな値も 0 にならない
  assert.ok(floatToHalf(1 / 65535) > 0);
});

test('RAW ファイルの判定', () => {
  for (const n of ['a.ARW', 'b.cr3', 'c.NEF', 'd.dng', 'e.RAF', 'f.rw2', 'g.orf']) assert.ok(isRawFile({ name: n }), n);
  for (const n of ['a.jpg', 'b.png', 'raw.txt', 'nef']) assert.ok(!isRawFile({ name: n }), n);
});
