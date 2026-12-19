import { useLayoutEffect, type RefObject } from "react";

function menuBounds(wrapper: HTMLElement) {
  let top = 16;
  let bottom = window.innerHeight - 16;
  let left = 16;
  let right = document.documentElement.clientWidth - 16;
  for (let node = wrapper.parentElement; node; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const rect = node.getBoundingClientRect();
    if (overflowY !== "visible") {
      const y = rect.top + node.clientTop;
      top = Math.max(top, y);
      bottom = Math.min(bottom, y + node.clientHeight);
    }
    if (overflowX !== "visible") {
      const x = rect.left + node.clientLeft;
      left = Math.max(left, x);
      right = Math.min(right, x + node.clientWidth);
    }
  }
  return { top, bottom, left, right };
}

export function useFittedMenu(
  panelRef: RefObject<HTMLElement | null>,
  open: boolean,
  menuDirection: "up" | "down",
  align: "left" | "right" | "end",
  size: number,
  wide = false,
) {
  useLayoutEffect(() => {
    const wrapper = panelRef.current?.parentElement;
    const panel = panelRef.current;
    if (!open || !wrapper || !panel) return;
    panel.style.maxHeight = "0px";
    panel.style.top = "0px";
    panel.style.bottom = "auto";
    const fit = () => {
      const rect = wrapper.getBoundingClientRect();
      const bounds = menuBounds(wrapper);
      const width = Math.min(wide ? Math.max(rect.width, size) : size, Math.max(0, bounds.right - bounds.left));
      panel.style.width = width + "px";
      const right = align === "end" ? getComputedStyle(wrapper).direction !== "rtl" : align === "right";
      const start = right ? rect.right - width : rect.left;
      const left = Math.max(bounds.left, Math.min(start, bounds.right - width));
      const above = rect.top - bounds.top - 8;
      const below = bounds.bottom - rect.bottom - 8;
      const preferred = menuDirection === "up" ? above : below;
      const up = preferred >= panel.scrollHeight ? menuDirection === "up" : above > below;
      Object.assign(panel.style, {
        left: `${left - rect.left}px`,
        top: up ? "auto" : "calc(100% + 8px)", bottom: up ? "calc(100% + 8px)" : "auto",
        maxHeight: `${Math.max(0, up ? above : below)}px`,
      });
    };
    fit();
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node && panel.contains(event.target))) fit();
    };
    window.addEventListener("resize", fit);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", fit);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, wide, menuDirection, align, size, panelRef]);
}
