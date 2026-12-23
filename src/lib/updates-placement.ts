type Bounds = Pick<DOMRect, "left" | "right">;

// The popover is in the top layer. Fit the visible sidebar, including drawers on
// the right, instead of positioning a full-width card relative to the more button.
export function updatesPlacement(viewport: number, sidebar: Bounds | undefined, trigger: Bounds, rtl: boolean) {
  const left = Math.max(0, sidebar?.left ?? 0);
  const right = Math.min(viewport, sidebar?.right ?? 0);
  const gutter = 12; // Matches the bot row (mx-3).
  if (right - left >= 240) return { left: left + gutter, width: right - left - 2 * gutter };

  // A collapsed icon rail or a standalone trigger has no usable panel width.
  const width = Math.max(0, Math.min(360, viewport - 16));
  const edge = rtl ? trigger.right - width : trigger.left;
  return { left: Math.max(8, Math.min(edge, viewport - width - 8)), width };
}
