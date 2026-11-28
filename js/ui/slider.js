// スライダー部品。ドラッグ中は onInput、確定時は onCommit を呼ぶ。ダブルクリックで既定値に戻る。

export function formatValue(v, def) {
  const digits = def.digits ?? 0;
  const s = v.toFixed(digits);
  if (def.signed === false) return s;
  return v > 0 ? '+' + s : (Number(s) === 0 ? (0).toFixed(digits) : s);
}

export function createSlider(def, { onInput, onCommit }) {
  const row = document.createElement('div');
  row.className = 'slider';
  const id = 'sl-' + def.id;

  const label = document.createElement('label');
  label.textContent = def.label;
  label.htmlFor = id;
  label.title = 'ダブルクリックでリセット';

  const val = document.createElement('input');
  val.className = 'val';
  val.type = 'text';
  val.inputMode = 'decimal';
  val.setAttribute('aria-label', def.label + 'の値');

  const range = document.createElement('input');
  range.type = 'range';
  range.id = id;
  range.min = def.min;
  range.max = def.max;
  range.step = def.step ?? 1;
  if (def.track) range.style.setProperty('--track', def.track);

  row.append(label, val, range);

  const dflt = def.default ?? 0;
  let current = dflt;

  function show(v) {
    current = v;
    range.value = String(v);
    if (document.activeElement !== val) val.value = formatValue(v, def);
    row.classList.toggle('changed', v !== dflt);
  }

  function emit(v, commit) {
    const clamped = Math.min(def.max, Math.max(def.min, v));
    show(clamped);
    onInput(def, clamped);
    if (commit) onCommit(def, clamped);
  }

  range.addEventListener('input', () => emit(Number(range.value), false));
  range.addEventListener('change', () => onCommit(def, current));
  const reset = () => emit(dflt, true);
  label.addEventListener('dblclick', reset);
  range.addEventListener('dblclick', reset);

  val.addEventListener('focus', () => val.select());
  val.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { val.blur(); }
    if (e.key === 'Escape') { val.value = formatValue(current, def); val.blur(); }
    e.stopPropagation();
  });
  val.addEventListener('change', () => {
    const n = Number(val.value.replace(/[^\d.+-]/g, ''));
    if (Number.isFinite(n)) emit(n, true);
    val.value = formatValue(current, def);
  });
  val.addEventListener('blur', () => { val.value = formatValue(current, def); });

  show(dflt);
  return { el: row, def, set: show, get value() { return current; } };
}
