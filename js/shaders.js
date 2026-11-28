// WebGL2 シェーダー。
// パス構成: develop（色・トーン）→ [luma 縮小 → ぼかし×2]（明瞭度用）→ detail（ディテール・効果）→ blit（画面表示）

export const VERTEX = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const COMMON = `#version 300 es
precision highp float;
const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
float luma(vec3 c) { return dot(c, LW); }
`;

// ---- 1. 現像パス ---------------------------------------------------------
export const DEVELOP = COMMON + `
uniform sampler2D u_src;
uniform sampler2D u_lut;
uniform vec2 u_size;
uniform mat3 u_toSrc;
uniform mat3 u_toCrop;
uniform int u_maskCrop;
uniform int u_srcLinear;
uniform int u_rawBase;
uniform vec3 u_bg;
uniform float u_split;
uniform vec3 u_wb;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_whites;
uniform float u_blacks;
uniform float u_vibrance;
uniform float u_saturation;
uniform vec3 u_hsl[8];
uniform int u_hslOn;
uniform int u_curveOn;
out vec4 o;

const float HUES[8] = float[8](0.0, 30.0/360.0, 60.0/360.0, 120.0/360.0, 180.0/360.0, 240.0/360.0, 270.0/360.0, 300.0/360.0);

vec3 toLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toGam(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

float tone(float x) {
  // 白レベル・黒レベル（レベル補正）
  float bp = -u_blacks * 0.08;
  float wp = 1.0 - u_whites * 0.2;
  x = (x - bp) / (wp - bp);
  // ハイライト
  float hm = smoothstep(0.4, 1.0, x);
  if (u_highlights < 0.0) x += u_highlights * 0.4 * hm * x;
  else x += u_highlights * 0.5 * hm * max(1.0 - x, 0.0);
  // シャドウ
  float sm = smoothstep(0.0, 0.06, x) * (1.0 - smoothstep(0.06, 0.6, x));
  if (u_shadows > 0.0) x += u_shadows * 0.45 * sm * (1.0 - x);
  else x += u_shadows * 0.5 * sm * x;
  // コントラスト（中間点 0.5 の S 字カーブ）
  if (x >= 1.0) return x;
  float k = exp(u_contrast * 0.9);
  float xc = clamp(x, 0.0, 1.0);
  return xc < 0.5 ? 0.5 * pow(2.0 * xc, k) : 1.0 - 0.5 * pow(2.0 * (1.0 - xc), k);
}

// RAW の「標準」プロファイル: カメラの JPEG に近い、ほどよいコントラストの基準カーブ
float baseCurve(float x) {
  if (x >= 1.0) return x;
  x = max(x, 0.0);
  return x < 0.5 ? 0.5 * pow(2.0 * x, 1.35) : 1.0 - 0.5 * pow(2.0 * (1.0 - x), 1.35);
}

float lut(float v, int ch) {
  vec4 t = texture(u_lut, vec2(v * (255.0 / 256.0) + 0.5 / 256.0, 0.5));
  return ch == 0 ? t.r : (ch == 1 ? t.g : t.b);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y);
  vec2 uv = (u_toSrc * vec3(px, 1.0)).xy;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) { o = vec4(u_bg, 0.0); return; }
  if (u_maskCrop == 1) {
    vec2 q = (u_toCrop * vec3(px, 1.0)).xy;
    if (any(lessThan(q, vec2(0.0))) || any(greaterThan(q, vec2(1.0)))) { o = vec4(u_bg, 0.0); return; }
  }
  vec3 c = texture(u_src, uv).rgb;
  // RAW はリニアのまま届く。JPEG などは sRGB ガンマ
  vec3 lin = u_srcLinear == 1 ? c : toLin(c);
  if (px.x < u_split) { o = vec4(u_srcLinear == 1 ? toGam(c) : c, 0.5); return; }

  // ホワイトバランスと露光量はリニア空間で
  float base = u_rawBase == 1 ? 1.25 : 1.0;  // 標準プロファイルは +1/3 EV ほど明るく
  vec3 g = toGam(lin * u_wb * exp2(u_exposure) * base);
  if (u_rawBase == 1) {
    g = vec3(baseCurve(g.r), baseCurve(g.g), baseCurve(g.b));
    g = mix(vec3(luma(min(g, 1.0))), g, 1.12);
  }

  g = clamp(vec3(tone(g.r), tone(g.g), tone(g.b)), 0.0, 1.0);

  if (u_curveOn == 1) g = vec3(lut(g.r, 0), lut(g.g, 1), lut(g.b, 2));

  if (u_hslOn == 1) {
    vec3 hsv = rgb2hsv(g);
    int i0 = 0;
    for (int i = 0; i < 8; i++) { if (hsv.x >= HUES[i]) i0 = i; }
    int i1 = (i0 + 1) % 8;
    float h0 = HUES[i0];
    float h1 = i1 == 0 ? 1.0 : HUES[i1];
    vec3 adj = mix(u_hsl[i0], u_hsl[i1], clamp((hsv.x - h0) / (h1 - h0), 0.0, 1.0));
    float satW = smoothstep(0.0, 0.3, hsv.y);
    hsv.x = fract(hsv.x + adj.x * (30.0 / 360.0));
    hsv.y = clamp(hsv.y * (1.0 + adj.y), 0.0, 1.0);
    g = hsv2rgb(hsv);
    g *= 1.0 + adj.z * 0.6 * satW;
  }

  // 自然な彩度（彩度の低い色ほど強く、肌色は控えめに）
  float l = luma(g);
  float sat = max(g.r, max(g.g, g.b)) - min(g.r, min(g.g, g.b));
  float vib = u_vibrance;
  if (vib > 0.0) {
    float h = rgb2hsv(g).x;
    float skin = 1.0 - 0.5 * exp(-pow((h - 0.07) / 0.05, 2.0));
    vib *= (1.0 - sat) * skin;
  }
  g = mix(vec3(l), g, 1.0 + vib);
  g = mix(vec3(luma(g)), g, 1.0 + u_saturation);

  o = vec4(clamp(g, 0.0, 1.0), 1.0);
}
`;

// ---- 2. 明瞭度用: 輝度を 1/4 に縮小 -----------------------------------------
export const LUMA_DOWN = COMMON + `
uniform sampler2D u_img;
uniform vec2 u_srcSize;
out vec4 o;
void main() {
  vec2 base = gl_FragCoord.xy * 4.0;
  float l = 0.0;
  l += luma(texture(u_img, (base + vec2(-1.0, -1.0)) / u_srcSize).rgb);
  l += luma(texture(u_img, (base + vec2( 1.0, -1.0)) / u_srcSize).rgb);
  l += luma(texture(u_img, (base + vec2(-1.0,  1.0)) / u_srcSize).rgb);
  l += luma(texture(u_img, (base + vec2( 1.0,  1.0)) / u_srcSize).rgb);
  o = vec4(l * 0.25, 0.0, 0.0, 1.0);
}
`;

export const BLUR = COMMON + `
uniform sampler2D u_tex;
uniform vec2 u_texSize;
uniform vec2 u_dir;
uniform float u_sigma;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_texSize;
  float st = max(u_sigma / 2.0, 1.0);
  float sum = 0.0, ws = 0.0;
  for (int i = -6; i <= 6; i++) {
    float x = float(i) * st;
    float w = exp(-x * x / (2.0 * u_sigma * u_sigma));
    sum += texture(u_tex, uv + u_dir * x / u_texSize).r * w;
    ws += w;
  }
  o = vec4(sum / ws, 0.0, 0.0, 1.0);
}
`;

// ---- 3. ディテール・効果パス ------------------------------------------------
export const DETAIL = COMMON + `
uniform sampler2D u_img;
uniform sampler2D u_blur;
uniform vec2 u_size;
uniform mat3 u_toCrop;
uniform float u_sharpen;
uniform float u_nr;
uniform float u_cnr;
uniform float u_clarity;
uniform float u_vignette;
uniform float u_vigMid;
uniform float u_grain;
uniform float u_grainSize;
out vec4 o;

vec3 fetch(ivec2 p) { return texelFetch(u_img, clamp(p, ivec2(0), ivec2(u_size) - 1), 0).rgb; }
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 c0 = texelFetch(u_img, p, 0);
  if (c0.a < 0.25) { o = vec4(c0.rgb, 0.0); return; }   // 画像の外
  if (c0.a < 0.75) { o = vec4(c0.rgb, 1.0); return; }   // 補正前（分割表示）

  vec3 c = c0.rgb;
  float L0 = luma(c);
  float L = L0;
  vec3 chroma = c - L0;

  if (u_nr > 0.0) {
    float sr = mix(0.02, 0.15, u_nr);
    float ws = 0.0, ls = 0.0;
    for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      float Ls = luma(fetch(p + ivec2(x, y)));
      float d = Ls - L0;
      float w = exp(-float(x * x + y * y) / 4.0 - d * d / (2.0 * sr * sr));
      ws += w; ls += Ls * w;
    }
    L = mix(L0, ls / ws, min(1.0, u_nr * 1.5));
  }

  if (u_cnr > 0.0) {
    vec3 cs = vec3(0.0); float ws = 0.0;
    for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      vec3 s = fetch(p + ivec2(x, y) * 2);
      float w = exp(-float(x * x + y * y) / 3.0);
      cs += (s - luma(s)) * w; ws += w;
    }
    chroma = mix(chroma, cs / ws, u_cnr);
  }

  if (u_sharpen > 0.0) {
    float corners = luma(fetch(p + ivec2(-1, -1))) + luma(fetch(p + ivec2(1, -1)))
                  + luma(fetch(p + ivec2(-1, 1))) + luma(fetch(p + ivec2(1, 1)));
    float edges = luma(fetch(p + ivec2(-1, 0))) + luma(fetch(p + ivec2(1, 0)))
                + luma(fetch(p + ivec2(0, -1))) + luma(fetch(p + ivec2(0, 1)));
    float blur = (corners + 2.0 * edges + 4.0 * L0) / 16.0;
    float detail = L0 - blur;
    // 微小な揺らぎ（ノイズ）は強調しすぎない
    detail *= smoothstep(0.0, 0.01 + u_nr * 0.02, abs(detail));
    L += u_sharpen * 2.0 * detail;
  }

  if (u_clarity != 0.0) {
    float Lb = texture(u_blur, gl_FragCoord.xy / u_size).r;
    float m = 1.0 - pow(abs(2.0 * L0 - 1.0), 2.0);
    L += u_clarity * (L0 - Lb) * m * 1.2;
  }

  c = vec3(L) + chroma;

  if (u_vignette != 0.0) {
    vec2 q = (u_toCrop * vec3(gl_FragCoord.x, u_size.y - gl_FragCoord.y, 1.0)).xy;
    float r = length((q - 0.5) * 2.0) / 1.41421356;
    float inner = mix(0.05, 0.85, u_vigMid);
    float f = smoothstep(inner, 1.05, r);
    if (u_vignette < 0.0) c *= 1.0 + u_vignette * 0.9 * f;
    else c = mix(c, vec3(1.0), u_vignette * 0.7 * f);
  }

  if (u_grain > 0.0) {
    vec2 gp = floor(gl_FragCoord.xy / u_grainSize);
    float n = hash(gp) + hash(gp + 17.31) - 1.0;
    float lm = clamp(luma(c), 0.0, 1.0);
    c += n * u_grain * 0.14 * (0.4 + 2.4 * lm * (1.0 - lm));
  }

  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

// ---- 4. 画面表示 -------------------------------------------------------------
export const BLIT = COMMON + `
uniform sampler2D u_tex;
uniform vec3 u_bg;
uniform int u_clip;
out vec4 o;
void main() {
  vec4 c = texelFetch(u_tex, ivec2(gl_FragCoord.xy), 0);
  vec3 rgb = c.a < 0.5 ? u_bg : c.rgb;
  if (u_clip == 1 && c.a >= 0.5) {
    if (all(greaterThanEqual(c.rgb, vec3(0.996)))) rgb = vec3(1.0, 0.1, 0.1);
    else if (all(lessThanEqual(c.rgb, vec3(0.004)))) rgb = vec3(0.15, 0.4, 1.0);
  }
  o = vec4(rgb, 1.0);
}
`;

// ---- 5. ヒストグラム用の縮小 ------------------------------------------------------
export const DOWNSAMPLE = COMMON + `
uniform sampler2D u_tex;
uniform vec2 u_size;
out vec4 o;
void main() { o = texture(u_tex, gl_FragCoord.xy / u_size); }
`;
