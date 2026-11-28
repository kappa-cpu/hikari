// WebGL2 レンダラー。元画像テクスチャを保持し、設定と表示変換からパイプラインを実行する。
import * as S from './shaders.js';
import { Affine } from './geometry.js';
import { buildCurveLUT, curvesAreIdentity } from './curve.js';
import { toShaderParams } from './settings.js';

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('シェーダーのコンパイルに失敗: ' + log);
  }
  return sh;
}

class Program {
  constructor(gl, vs, fs) {
    this.gl = gl;
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('リンクに失敗: ' + gl.getProgramInfoLog(p));
    this.p = p;
    this.uniforms = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      const name = info.name.replace(/\[0\]$/, '');
      this.uniforms[name] = { loc: gl.getUniformLocation(p, info.name), type: info.type };
    }
  }
  use() { this.gl.useProgram(this.p); return this; }
  set(name, v) {
    const u = this.uniforms[name];
    if (!u) return this; // 最適化で削除された uniform
    const gl = this.gl;
    switch (u.type) {
      case gl.FLOAT: gl.uniform1f(u.loc, v); break;
      case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, v); break;
      case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, v); break;
      case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break;
      default: gl.uniform1i(u.loc, typeof v === 'boolean' ? Number(v) : v);
    }
    return this;
  }
}

// 16bit 整数（0..65535）→ 0..1 の半精度浮動小数点のビット列
let HALF_LUT = null;
export function floatToHalf(v) {
  const f32 = new Float32Array([v]);
  const x = new Uint32Array(f32.buffer)[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant |= 0x800000;
    const shift = 14 - exp;
    let half = mant >> shift;
    if ((mant >> (shift - 1)) & 1) half++;
    return sign | half;
  }
  if (exp >= 31) return sign | 0x7c00;
  let half = sign | (exp << 10) | (mant >> 13);
  if (mant & 0x1000) half++;
  return half;
}
function halfFloatLUT() {
  if (!HALF_LUT) {
    HALF_LUT = new Uint16Array(65536);
    for (let i = 0; i < 65536; i++) HALF_LUT[i] = floatToHalf(i / 65535);
  }
  return HALF_LUT;
}
let SRGB8_LUT = null;
function srgb8LUT() {
  if (!SRGB8_LUT) {
    SRGB8_LUT = new Uint8Array(65536);
    for (let i = 0; i < 65536; i++) {
      const v = i / 65535;
      SRGB8_LUT[i] = Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255);
    }
  }
  return SRGB8_LUT;
}

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('このブラウザは WebGL2 に対応していません');
    this.gl = gl;
    this.canvas = canvas;
    this.floatTargets = !!gl.getExtension('EXT_color_buffer_float');
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    this.maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), vp[0], vp[1]);

    this.prog = {
      develop: new Program(gl, S.VERTEX, S.DEVELOP),
      lumaDown: new Program(gl, S.VERTEX, S.LUMA_DOWN),
      blur: new Program(gl, S.VERTEX, S.BLUR),
      detail: new Program(gl, S.VERTEX, S.DETAIL),
      blit: new Program(gl, S.VERTEX, S.BLIT),
      down: new Program(gl, S.VERTEX, S.DOWNSAMPLE),
    };

    // 画面全体を覆う三角形
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.lutTex = this._texture(256, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
    this.lutKey = null;
    this.src = null;
    this.srcW = 0;
    this.srcH = 0;
    this.targets = {};
    this.histTarget = null;
  }

  _texture(w, h, internal, format, type, filter, data = null) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  _fb(w, h, highPrecision) {
    const gl = this.gl;
    const hp = highPrecision && this.floatTargets;
    const tex = hp
      ? this._texture(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR)
      : this._texture(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('フレームバッファを作成できません（画像が大きすぎる可能性があります）');
    }
    return { tex, fbo, w, h };
  }

  _freeFb(t) {
    if (!t) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fbo);
  }

  _ensureTargets(key, w, h) {
    let t = this.targets[key];
    if (t && t.w === w && t.h === h) return t;
    this.releaseTargets(key);
    const sw = Math.max(1, Math.ceil(w / 4)), sh = Math.max(1, Math.ceil(h / 4));
    // 非常に大きい書き出しでは GPU メモリ節約のため中間バッファを 8bit にする
    const hp = w * h <= 16e6;
    t = {
      w, h,
      a: this._fb(w, h, hp),
      d: this._fb(w, h, false),
      s1: this._fb(sw, sh, true),
      s2: this._fb(sw, sh, true),
    };
    this.targets[key] = t;
    return t;
  }

  releaseTargets(key) {
    const t = this.targets[key];
    if (!t) return;
    for (const k of ['a', 'd', 's1', 's2']) this._freeFb(t[k]);
    delete this.targets[key];
  }

  /**
   * 元画像を読み込む。
   * image: ImageBitmap など（sRGB 8bit）、または RAW の { width, height, raw16: Uint16Array(RGB), linear: true }
   */
  setSource(image) {
    const gl = this.gl;
    if (this.src) gl.deleteTexture(this.src);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (image.raw16) {
      this._uploadRaw(image);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
      this.srcLinear = false;
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.src = t;
    this.srcW = image.width;
    this.srcH = image.height;
  }

  /** 16bit リニア RGB を、行ごとに分けて RGBA 半精度浮動小数点テクスチャへ転送する */
  _uploadRaw({ width: w, height: h, raw16: d }) {
    const gl = this.gl;
    const rows = Math.max(1, Math.floor(2_000_000 / w));
    if (this.floatTargets) {
      const lut = halfFloatLUT();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      const buf = new Uint16Array(w * rows * 4);
      for (let y0 = 0; y0 < h; y0 += rows) {
        const n = Math.min(rows, h - y0);
        for (let i = y0 * w * 3, end = (y0 + n) * w * 3, j = 0; i < end; i += 3, j += 4) {
          buf[j] = lut[d[i]]; buf[j + 1] = lut[d[i + 1]]; buf[j + 2] = lut[d[i + 2]]; buf[j + 3] = 0x3c00;
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, w, n, gl.RGBA, gl.HALF_FLOAT, buf.subarray(0, n * w * 4));
      }
      this.srcLinear = true;
    } else {
      // 浮動小数点テクスチャが使えない環境では 8bit sRGB に変換する
      const lut = srgb8LUT();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const buf = new Uint8Array(w * rows * 4);
      for (let y0 = 0; y0 < h; y0 += rows) {
        const n = Math.min(rows, h - y0);
        for (let i = y0 * w * 3, end = (y0 + n) * w * 3, j = 0; i < end; i += 3, j += 4) {
          buf[j] = lut[d[i]]; buf[j + 1] = lut[d[i + 1]]; buf[j + 2] = lut[d[i + 2]]; buf[j + 3] = 255;
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, w, n, gl.RGBA, gl.UNSIGNED_BYTE, buf.subarray(0, n * w * 4));
      }
      this.srcLinear = false;
    }
  }

  _updateLUT(curve) {
    const key = JSON.stringify(curve);
    if (key === this.lutKey) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, buildCurveLUT(curve));
    this.lutKey = key;
  }

  _bindTex(unit, tex) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  _draw(target) {
    const gl = this.gl;
    if (target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      gl.viewport(0, 0, target.w, target.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * パイプライン全体を実行する。
   * @param settings 編集設定
   * @param view     buildView() の戻り値
   * @param opts     { key, width, height, split, bg, toScreen, clip }
   */
  render(settings, view, opts) {
    if (!this.src) return null;
    const gl = this.gl;
    const { width: w, height: h } = opts;
    const t = this._ensureTargets(opts.key, w, h);
    const p = toShaderParams(settings);
    const bg = opts.bg ?? [0.1, 0.1, 0.1];
    const curveOn = !curvesAreIdentity(settings.curve);
    if (curveOn) this._updateLUT(settings.curve);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);

    // 1. 現像
    this._bindTex(0, this.src);
    this._bindTex(1, this.lutTex);
    this.prog.develop.use()
      .set('u_src', 0).set('u_lut', 1)
      .set('u_size', [w, h])
      .set('u_toSrc', Affine.toMat3(view.toSrc))
      .set('u_toCrop', Affine.toMat3(view.toCrop))
      .set('u_maskCrop', opts.showOutsideCrop ? 0 : 1)
      .set('u_srcLinear', this.srcLinear ? 1 : 0)
      .set('u_rawBase', this.srcLinear && p.rawProfile === 1 ? 1 : 0)
      .set('u_bg', bg)
      .set('u_split', opts.split ?? -1)
      .set('u_wb', p.wb)
      .set('u_exposure', p.exposure)
      .set('u_contrast', p.contrast)
      .set('u_highlights', p.highlights)
      .set('u_shadows', p.shadows)
      .set('u_whites', p.whites)
      .set('u_blacks', p.blacks)
      .set('u_vibrance', p.vibrance)
      .set('u_saturation', p.saturation)
      .set('u_hsl', p.hsl)
      .set('u_hslOn', p.hslOn ? 1 : 0)
      .set('u_curveOn', curveOn ? 1 : 0);
    this._draw(t.a);

    // 2. 明瞭度用のぼかし
    if (p.clarity !== 0) {
      const longEdge = Math.max(view.cropRect.w, view.cropRect.h) * view.scale;
      const sigma = Math.max(0.6, (longEdge * 0.008) / 4);
      this._bindTex(0, t.a.tex);
      this.prog.lumaDown.use().set('u_img', 0).set('u_srcSize', [w, h]);
      this._draw(t.s1);
      this._bindTex(0, t.s1.tex);
      this.prog.blur.use().set('u_tex', 0).set('u_texSize', [t.s1.w, t.s1.h]).set('u_dir', [1, 0]).set('u_sigma', sigma);
      this._draw(t.s2);
      this._bindTex(0, t.s2.tex);
      this.prog.blur.set('u_dir', [0, 1]);
      this._draw(t.s1);
    }

    // 3. ディテール・効果
    const longImg = Math.max(this.srcW, this.srcH);
    this._bindTex(0, t.a.tex);
    this._bindTex(1, t.s1.tex);
    this.prog.detail.use()
      .set('u_img', 0).set('u_blur', 1)
      .set('u_size', [w, h])
      .set('u_toCrop', Affine.toMat3(view.toCrop))
      .set('u_sharpen', p.sharpen)
      .set('u_nr', p.noise)
      .set('u_cnr', p.colorNoise)
      .set('u_clarity', p.clarity)
      .set('u_vignette', p.vignette)
      .set('u_vigMid', p.vignetteMidpoint)
      .set('u_grain', p.grain)
      .set('u_grainSize', Math.max(1, Math.max(1, longImg / 2000) * view.scale));
    this._draw(t.d);

    // 4. 画面へ
    if (opts.toScreen) {
      this._bindTex(0, t.d.tex);
      this.prog.blit.use().set('u_tex', 0).set('u_bg', bg).set('u_clip', opts.clip ? 1 : 0);
      this._draw(null);
    }
    return t;
  }

  /** 直近に描画した結果を読み出す（上下反転済み、上から順の RGBA） */
  readPixels(key) {
    const t = this.targets[key];
    if (!t) return null;
    const gl = this.gl;
    const { w, h } = t;
    const buf = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.d.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const out = new Uint8ClampedArray(w * h * 4);
    const row = w * 4;
    for (let y = 0; y < h; y++) out.set(buf.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    return { width: w, height: h, data: out };
  }

  /** 1 ピクセルの値（x, y は上から数えたキャンバス座標）。画像の外なら null */
  readPixel(key, x, y) {
    const t = this.targets[key];
    if (!t || x < 0 || y < 0 || x >= t.w || y >= t.h) return null;
    const gl = this.gl;
    const b = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.d.fbo);
    gl.readPixels(x, t.h - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b);
    return b[3] < 128 ? null : b;
  }

  /** 表示結果のヒストグラム（R, G, B, 輝度 各 256 段） */
  histogram(key = 'view') {
    const t = this.targets[key];
    if (!t) return null;
    const gl = this.gl;
    const scale = Math.min(1, 320 / Math.max(t.w, t.h));
    const hw = Math.max(1, Math.round(t.w * scale)), hh = Math.max(1, Math.round(t.h * scale));
    if (!this.histTarget || this.histTarget.w !== hw || this.histTarget.h !== hh) {
      this._freeFb(this.histTarget);
      this.histTarget = this._fb(hw, hh, false);
    }
    gl.bindVertexArray(this.vao);
    this._bindTex(0, t.d.tex);
    this.prog.down.use().set('u_tex', 0).set('u_size', [hw, hh]);
    this._draw(this.histTarget);
    const buf = new Uint8Array(hw * hh * 4);
    gl.readPixels(0, 0, hw, hh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256), l = new Uint32Array(256);
    let count = 0;
    for (let i = 0; i < buf.length; i += 4) {
      if (buf[i + 3] < 128) continue;
      r[buf[i]]++; g[buf[i + 1]]++; b[buf[i + 2]]++;
      l[Math.round(0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2])]++;
      count++;
    }
    return { r, g, b, l, count };
  }
}
