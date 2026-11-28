// 書き出しダイアログと処理。
import { buildView, croppedPixelSize } from '../geometry.js';
import { decodeFull, baseName } from '../images.js';
import { createZip } from '../zip.js';

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const PREF_KEY = 'hikari:export';

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('画像のエンコードに失敗しました'))), type, quality);
  });
}

/**
 * 1 枚を書き出して Blob にする。
 * app: { renderer, current, bitmap }
 */
export async function renderImageBlob(app, image, opts) {
  const { renderer } = app;
  let bitmap = image === app.current ? app.bitmap : null;
  let temp = false;
  if (!bitmap) {
    bitmap = (await decodeFull(image.file, renderer.maxSize, { half: !!app.preferHalfRaw?.(image) })).bitmap;
    temp = true;
    renderer.setSource(bitmap);
  }
  try {
    const g = image.settings.geometry;
    const [cw, ch] = croppedPixelSize(bitmap.width, bitmap.height, g);
    const long = Math.max(cw, ch);
    let s = opts.longEdge ? opts.longEdge / long : 1;
    s = Math.min(s, renderer.maxSize / long);
    const outW = Math.max(1, Math.round(cw * s)), outH = Math.max(1, Math.round(ch * s));
    const view = buildView({
      width: bitmap.width, height: bitmap.height, geometry: g,
      canvasW: outW, canvasH: outH, scale: 'fit', padding: 0,
    });
    renderer.render(image.settings, view, { key: 'export', width: outW, height: outH, bg: [0, 0, 0] });
    const px = renderer.readPixels('export');
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    canvas.getContext('2d').putImageData(new ImageData(px.data, outW, outH), 0, 0);
    const blob = await canvasToBlob(canvas, opts.type, opts.quality);
    canvas.width = canvas.height = 0;
    return { blob, width: outW, height: outH };
  } finally {
    renderer.releaseTargets('export');
    if (temp) {
      bitmap.close();
      if (app.bitmap) renderer.setSource(app.bitmap);
    }
  }
}

function uniqueName(name, used) {
  if (!used.has(name)) { used.add(name); return name; }
  const dot = name.lastIndexOf('.');
  for (let i = 2; ; i++) {
    const n = `${name.slice(0, dot)}-${i}${name.slice(dot)}`;
    if (!used.has(n)) { used.add(n); return n; }
  }
}

export class ExportDialog {
  /** app: { renderer, current, bitmap, images, selectedImages(), toast(), setBusy() } */
  constructor(app) {
    this.app = app;
    this.dlg = document.getElementById('export-dialog');
    this.$ = (id) => document.getElementById(id);
    this.running = false;
    const prefs = (() => { try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch { return {}; } })();
    if (prefs.format) this.$('ex-format').value = prefs.format;
    if (prefs.quality) this.$('ex-quality').value = prefs.quality;
    if (prefs.sizeMode) this.$('ex-size-mode').value = prefs.sizeMode;
    if (prefs.longEdge) this.$('ex-long').value = prefs.longEdge;
    if (typeof prefs.suffix === 'string') this.$('ex-suffix').value = prefs.suffix;
    if (prefs.dest) this.$('ex-dest').value = prefs.dest;
    if (!('showDirectoryPicker' in window)) {
      this.$('ex-dest').querySelector('option[value=folder]').remove();
      if (this.$('ex-dest').value === '') this.$('ex-dest').value = 'zip';
    }

    for (const id of ['ex-target', 'ex-format', 'ex-quality', 'ex-size-mode', 'ex-long', 'ex-suffix', 'ex-dest']) {
      this.$(id).addEventListener('input', () => this.update());
    }
    this.$('ex-run').addEventListener('click', (e) => { e.preventDefault(); this.run(); });
    // スマホ: 書き出し後に共有シート（写真アプリへの保存など）を開く。
    // 共有はユーザーのタップから直接呼ぶ必要があるので、書き出し完了後にボタンを出す。
    this.$('ex-share-btn').addEventListener('click', async () => {
      if (!this.result) return;
      try {
        await navigator.share({ files: [this.result.file], title: this.result.file.name });
        this.dlg.close();
      } catch (err) {
        if (err.name !== 'AbortError') this.app.toast('共有できませんでした: ' + err.message, true);
      }
    });
    this.$('ex-dl-btn').addEventListener('click', () => {
      if (!this.result) return;
      downloadBlob(this.result.file, this.result.file.name);
      this.dlg.close();
    });
    this.$('ex-cancel').addEventListener('click', (e) => {
      if (this.running) { e.preventDefault(); this.cancelled = true; }
    });
    this.dlg.addEventListener('cancel', (e) => { if (this.running) { e.preventDefault(); this.cancelled = true; } });
  }

  open() {
    const sel = this.app.selectedImages();
    const target = this.$('ex-target');
    target.querySelector('[value=selected]').textContent = `選択中の写真（${sel.length} 枚）`;
    target.querySelector('[value=all]').textContent = `すべての写真（${this.app.images.length} 枚）`;
    target.value = sel.length > 1 ? 'selected' : 'current';
    this.$('ex-progress').hidden = true;
    this.$('ex-run').disabled = false;
    this.$('ex-run').hidden = false;
    this.$('ex-share').hidden = true;
    this.result = null;
    this.update();
    this.dlg.showModal();
  }

  /** スマホで共有シートを使えるか */
  canShare(blob, name) {
    if (!this.app.isMobile?.() || !navigator.canShare) return false;
    try { return navigator.canShare({ files: [new File([blob], name, { type: blob.type })] }); } catch { return false; }
  }

  targets() {
    const v = this.$('ex-target').value;
    if (v === 'all') return [...this.app.images];
    if (v === 'selected') return this.app.selectedImages();
    return this.app.current ? [this.app.current] : [];
  }

  opts() {
    const type = this.$('ex-format').value;
    return {
      type,
      quality: Number(this.$('ex-quality').value) / 100,
      longEdge: this.$('ex-size-mode').value === 'long' ? Math.max(64, Number(this.$('ex-long').value) || 2048) : 0,
      suffix: this.$('ex-suffix').value.replace(/[\\/:*?"<>|]/g, ''),
      dest: this.$('ex-dest').value,
      ext: EXT[type],
    };
  }

  update() {
    const o = this.opts();
    this.$('ex-quality-out').textContent = this.$('ex-quality').value;
    this.$('ex-quality-field').hidden = o.type === 'image/png';
    this.$('ex-long-field').hidden = !o.longEdge;
    const list = this.targets();
    this.$('ex-dest-field').hidden = list.length < 2;
    const first = list[0];
    if (first) {
      const g = first.settings.geometry;
      let [w, h] = croppedPixelSize(first.width, first.height, g);
      if (o.longEdge) { const s = o.longEdge / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
      const name = `${baseName(first.name)}${o.suffix}.${o.ext}`;
      this.$('ex-summary').textContent = list.length === 1
        ? `${name}（${w} × ${h} px）`
        : `${list.length} 枚を書き出します（例: ${name}）`;
    } else {
      this.$('ex-summary').textContent = '書き出す写真がありません';
    }
    this.$('ex-run').disabled = !first || this.running;
  }

  async run() {
    const list = this.targets();
    if (!list.length || this.running) return;
    const o = this.opts();
    localStorage.setItem(PREF_KEY, JSON.stringify({
      format: o.type, quality: this.$('ex-quality').value, sizeMode: this.$('ex-size-mode').value,
      longEdge: this.$('ex-long').value, suffix: o.suffix, dest: o.dest,
    }));

    let dir = null;
    if (list.length > 1 && o.dest === 'folder') {
      try { dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'hikari-export' }); } catch { return; }
    }

    this.running = true;
    this.cancelled = false;
    const progress = this.$('ex-progress');
    progress.hidden = false;
    progress.max = list.length;
    progress.value = 0;
    this.$('ex-run').disabled = true;
    const used = new Set();
    const files = [];
    let done = 0;
    try {
      for (const img of list) {
        if (this.cancelled) break;
        this.$('ex-summary').textContent = `書き出し中… ${done + 1} / ${list.length}　${img.name}`;
        const { blob } = await renderImageBlob(this.app, img, o);
        const name = uniqueName(`${baseName(img.name)}${o.suffix}.${o.ext}`, used);
        if (list.length === 1 && this.canShare(blob, name)) {
          this.result = { file: new File([blob], name, { type: blob.type }) };
        } else if (list.length === 1 || o.dest === 'each') downloadBlob(blob, name);
        else if (dir) {
          const fh = await dir.getFileHandle(name, { create: true });
          const w = await fh.createWritable();
          await w.write(blob);
          await w.close();
        } else files.push({ name, data: new Uint8Array(await blob.arrayBuffer()) });
        done++;
        progress.value = done;
        await new Promise((r) => setTimeout(r, 0));
      }
      if (files.length && !this.cancelled) {
        const zip = createZip(files);
        downloadBlob(new Blob([zip], { type: 'application/zip' }), `hikari-export-${files.length}.zip`);
      }
      if (this.result) {
        progress.hidden = true;
        this.$('ex-run').hidden = true;
        this.$('ex-share').hidden = false;
        this.$('ex-summary').textContent = `書き出しが完了しました（${this.result.file.name}）`;
        return;
      }
      this.dlg.close();
      this.app.toast(this.cancelled ? `中止しました（${done} 枚完了）` : `${done} 枚を書き出しました`);
    } catch (err) {
      console.error(err);
      this.$('ex-summary').textContent = '書き出しに失敗しました: ' + err.message;
      this.app.toast('書き出しに失敗しました', true);
    } finally {
      this.running = false;
      this.$('ex-run').disabled = false;
      this.app.requestRender();
    }
  }
}
