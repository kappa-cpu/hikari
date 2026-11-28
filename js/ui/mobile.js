// スマホ用 UI の切り替え。画面が狭い（またはタッチ主体の小さめの画面の）ときに body に .mobile を付け、
// 下部タブで選んだツールのパネルだけをボトムシートに表示する。

const MOBILE_QUERY = '(max-width: 760px), (pointer: coarse) and (max-width: 1100px)';
const EDIT_TABS = new Set(['light', 'color', 'curve', 'effects', 'detail']);

/**
 * @param ctx.getTool()        'edit' | 'crop'
 * @param ctx.setTool(tool)
 * @param ctx.requestRender()
 */
export function initMobile(ctx) {
  const mq = window.matchMedia(MOBILE_QUERY);
  const body = document.body;
  const nav = document.getElementById('mtabs');
  let current = 'light';
  let sheetOpen = true;
  let savedOpen = null; // パソコン表示に戻すときのための <details> の開閉状態

  function markTabs() {
    nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.mtab === current));
    body.dataset.mtab = current;
    body.classList.toggle('sheet-closed', !sheetOpen);
  }

  function select(tab, { toggle = true } = {}) {
    if (toggle && tab === current) sheetOpen = !sheetOpen;
    else sheetOpen = true;
    current = tab;
    markTabs();
    if (tab === 'crop') {
      if (ctx.getTool() !== 'crop') ctx.setTool('crop');
    } else if (ctx.getTool() === 'crop') {
      ctx.setTool('edit');
    }
    ctx.requestRender();
  }

  function apply() {
    const on = mq.matches;
    body.classList.toggle('mobile', on);
    const details = [...document.querySelectorAll('#edit-panel details')];
    if (on) {
      if (!savedOpen) savedOpen = details.map((d) => d.open);
      details.forEach((d) => { d.open = true; });
      if (ctx.getTool() === 'crop') current = 'crop';
      markTabs();
    } else {
      if (savedOpen) details.forEach((d, i) => { d.open = savedOpen[i]; });
      savedOpen = null;
      delete body.dataset.mtab;
      body.classList.remove('sheet-closed');
    }
    ctx.requestRender();
  }

  nav.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mtab]');
    if (b) select(b.dataset.mtab);
  });
  mq.addEventListener('change', apply);
  apply();

  return {
    isMobile: () => mq.matches,
    select,
    /** 切り抜きツールがタブ以外（完了ボタン・R キーなど）で切り替わったとき */
    onToolChange(tool) {
      if (!mq.matches) return;
      if (tool === 'crop' && current !== 'crop') { current = 'crop'; sheetOpen = true; markTabs(); }
      else if (tool === 'edit' && current === 'crop') { current = 'light'; sheetOpen = true; markTabs(); }
    },
    get tab() { return current; },
    isEditTab: (t) => EDIT_TABS.has(t),
  };
}
