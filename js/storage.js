// localStorage への保存（編集内容とユーザープリセット）。
// 画像そのものは保存しない。同じファイル（名前・サイズ・更新日時が同じ）を開き直すと編集内容が戻る。

const EDIT_PREFIX = 'hikari:edit:';
const PRESET_KEY = 'hikari:presets';
const MAX_EDITS = 400;

function safeGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

export function editKey(file) {
  return `${EDIT_PREFIX}${file.name}:${file.size}:${file.lastModified}`;
}

export function loadEdit(file) {
  const raw = safeGet(editKey(file));
  if (!raw) return null;
  try { return JSON.parse(raw).settings ?? null; } catch { return null; }
}

export function saveEdit(file, settings, edited) {
  const key = editKey(file);
  try {
    if (!edited) { localStorage.removeItem(key); return; }
  } catch { return; }
  const value = JSON.stringify({ t: Date.now(), settings });
  if (!safeSet(key, value)) {
    pruneEdits(MAX_EDITS / 2);
    safeSet(key, value);
  } else if (Math.random() < 0.05) {
    pruneEdits(MAX_EDITS);
  }
}

function pruneEdits(keep) {
  try {
    const items = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(EDIT_PREFIX)) continue;
      let t = 0;
      try { t = JSON.parse(localStorage.getItem(k)).t || 0; } catch { /* noop */ }
      items.push([k, t]);
    }
    items.sort((a, b) => b[1] - a[1]);
    for (const [k] of items.slice(keep)) localStorage.removeItem(k);
  } catch { /* noop */ }
}

export function loadUserPresets() {
  try {
    const list = JSON.parse(safeGet(PRESET_KEY) || '[]');
    return Array.isArray(list) ? list.filter((p) => p && typeof p.name === 'string' && p.values) : [];
  } catch { return []; }
}

export function saveUserPresets(list) {
  return safeSet(PRESET_KEY, JSON.stringify(list));
}
