import { hostAudioOnly } from "../config/hat-plus-ui";

const disableWebAudio = `<script>
for (const name of ["AudioContext", "webkitAudioContext", "OfflineAudioContext", "webkitOfflineAudioContext"]) {
  Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
}
</script>`;

const appDefaults = `<style>
:root { color-scheme: dark; }
* { scrollbar-width: thin; scrollbar-color: #475569 #111827; }
:root, body { overscroll-behavior: none; }
</style>
<script>
(() => {
  let gesture, pending, suppressClick = false;
  addEventListener('DOMContentLoaded', () => {
    parent.postMessage({ type: 'whisplay_app_document_ready', path: location.pathname }, '*');
  }, { once: true });
  const ignored = 'input, textarea, select, canvas, [contenteditable], [role="slider"], [data-whisplay-no-drag]';
  function resolveDrag() {
    let node = pending.target;
    const { id, lastX, lastY } = pending;
    pending = undefined;
    while (node) {
      const style = getComputedStyle(node);
      if (style.touchAction === 'none') return;
      const y = /^(auto|scroll)$/.test(style.overflowY) && node.scrollHeight > node.clientHeight;
      const x = /^(auto|scroll)$/.test(style.overflowX) && node.scrollWidth > node.clientWidth;
      if (x || y) {
        gesture = { node, x, y, id, lastX, lastY, moved: false };
        return;
      }
      node = node.parentElement;
    }
    const root = document.scrollingElement;
    if (root && !/hidden|clip/.test(getComputedStyle(root).overflowY) && root.scrollHeight > root.clientHeight) {
      gesture = { node: root, x: false, y: true, id, lastX, lastY, moved: false };
    }
  }
  addEventListener('pointerdown', event => {
    suppressClick = false;
    if (event.pointerType !== 'mouse' || !event.isPrimary || event.button !== 0 ||
        !(event.target instanceof Element) || event.target.closest(ignored)) return;
    pending = { target: event.target, id: event.pointerId, lastX: event.clientX, lastY: event.clientY };
  }, true);
  addEventListener('pointermove', event => {
    if (pending?.id === event.pointerId) {
      if (Math.max(Math.abs(event.clientX - pending.lastX), Math.abs(event.clientY - pending.lastY)) < 8) return;
      resolveDrag();
    }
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
    addEventListener(name, event => {
      if (pending?.id === event.pointerId) pending = undefined;
      if (gesture?.id === event.pointerId) gesture = undefined;
    }, true);
  }
  addEventListener('selectstart', event => {
    if (pending) resolveDrag();
    if (gesture) event.preventDefault();
  }, true);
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
  const guard = hostAudioOnly() ? disableWebAudio : "";
  const offset = head && !/<script\b/i.test(html.slice(0, head.index))
    ? head.index + head[0].length : doctype?.[0].length ?? 0;
  return html.slice(0, offset) + guard + appDefaults + html.slice(offset);
}
