const appDefaults = `<style>
:root { color-scheme: dark; }
* { scrollbar-width: thin; scrollbar-color: #475569 #111827; }
:root, body { overscroll-behavior: none; }
</style>
<script>
(() => {
  let gesture, suppressClick = false;
  addEventListener('DOMContentLoaded', () => {
    parent.postMessage({ type: 'whisplay_app_document_ready', path: location.pathname }, '*');
  }, { once: true });
  const ignored = 'input, textarea, select, canvas, [contenteditable], [role="slider"], [data-whisplay-no-drag]';
  addEventListener('pointerdown', event => {
    suppressClick = false;
    if (event.pointerType !== 'mouse' || !event.isPrimary || event.button !== 0 ||
        !(event.target instanceof Element) || event.target.closest(ignored)) return;
    let node = event.target;
    while (node) {
      const style = getComputedStyle(node);
      if (style.touchAction === 'none') return;
      const y = /^(auto|scroll)$/.test(style.overflowY) && node.scrollHeight > node.clientHeight;
      const x = /^(auto|scroll)$/.test(style.overflowX) && node.scrollWidth > node.clientWidth;
      if (x || y) {
        gesture = { node, x, y, id: event.pointerId, lastX: event.clientX, lastY: event.clientY, moved: false };
        return;
      }
      node = node.parentElement;
    }
    const root = document.scrollingElement;
    if (root && !/hidden|clip/.test(getComputedStyle(root).overflowY) && root.scrollHeight > root.clientHeight) {
      gesture = { node: root, x: false, y: true, id: event.pointerId, lastX: event.clientX, lastY: event.clientY, moved: false };
    }
  }, true);
  addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.lastX, dy = event.clientY - gesture.lastY;
    if (!gesture.moved) {
      if (Math.max(gesture.x ? Math.abs(dx) : 0, gesture.y ? Math.abs(dy) : 0) < 8) return;
      gesture.moved = suppressClick = true;
      gesture.node.setPointerCapture(event.pointerId);
    }
    if (gesture.x) gesture.node.scrollLeft -= dx;
    if (gesture.y) gesture.node.scrollTop -= dy;
    gesture.lastX = event.clientX;
    gesture.lastY = event.clientY;
    event.preventDefault();
  }, true);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    addEventListener(name, event => { if (gesture?.id === event.pointerId) gesture = undefined; }, true);
  }
  addEventListener('selectstart', event => { if (gesture) event.preventDefault(); }, true);
  addEventListener('click', event => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
})();
</script>`;

export function appRuntimeDocument(html: string): string {
  const head = /<head(?:\s[^>]*|)>/i.exec(html);
  const doctype = /^\s*<!doctype html\s*>/i.exec(html);
  const offset = head ? head.index + head[0].length : doctype?.[0].length ?? 0;
  return html.slice(0, offset) + appDefaults + html.slice(offset);
}
