export function messageGestures(target, tap, menu) {
  let press, timer, suppressUntil = 0;
  function cancel() {
    clearTimeout(timer);
    press = null;
  }
  function open(x, y) {
    cancel();
    suppressUntil = performance.now() + 700;
    menu(x, y);
  }
  target.addEventListener("pointerdown", event => {
    cancel();
    suppressUntil = 0;
    if (event.target.closest("button:not(.photo-open):not([data-media]):not([data-resource]), a") || event.pointerType === "mouse" || !event.isPrimary || event.button !== 0) return;
    press = { x: event.clientX, y: event.clientY, id: event.pointerId };
    timer = setTimeout(() => open(press.x, press.y), 450);
  });
  target.addEventListener("pointermove", event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancel();
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture", "pointerleave"]) target.addEventListener(type, event => { if (press?.id === event.pointerId) cancel(); });
  target.oncontextmenu = event => {
    event.preventDefault();
    if (event.pointerType !== "touch" || performance.now() >= suppressUntil) open(event.clientX, event.clientY);
  };
  target.onkeydown = event => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    const rect = target.getBoundingClientRect();
    open(rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  target.addEventListener("click", event => {
    if (performance.now() < suppressUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  target.onclick = event => {
    if (!event.target.closest("button:not(.photo-open):not([data-resource]), a, audio")) tap(event);
  };
}
