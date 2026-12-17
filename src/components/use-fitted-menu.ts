import { useLayoutEffect, type RefObject } from "react";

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
      const width = Math.min(wide ? Math.max(rect.width, size) : size, document.documentElement.clientWidth - 32);
      panel.style.width = width + "px";
      const right = align === "end" ? getComputedStyle(wrapper).direction !== "rtl" : align === "right";
      const start = right ? rect.right - width : rect.left;
      const left = Math.max(16, Math.min(start, document.documentElement.clientWidth - width - 16));
      const above = rect.top - 24;
      const below = window.innerHeight - rect.bottom - 24;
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
