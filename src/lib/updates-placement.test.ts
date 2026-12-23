import { expect, it } from "vitest";
import { updatesPlacement } from "./updates-placement";

it.each([
  [390, 0, 360], [390, 30, 390], [320, 0, 320], [820, 0, 280],
  [1440, 64, 344], [1440, 1200, 1440], [1280, 10.5, 349.75],
])("keeps both 12px gutters in viewport %i, sidebar %f to %f", (viewport, left, right) => {
  for (const rtl of [true, false]) {
    const box = updatesPlacement(viewport, { left, right }, { left: right - 62, right: right - 18 }, rtl);
    expect(box.left - left).toBe(12);
    expect(right - box.left - box.width).toBe(12);
  }
});

it("keeps the flyout readable when only an icon rail is available", () => {
  expect(updatesPlacement(1440, { left: 0, right: 80 }, { left: 20, right: 60 }, false)).toEqual({ left: 20, width: 360 });
  expect(updatesPlacement(320, undefined, { left: 272, right: 316 }, true)).toEqual({ left: 8, width: 304 });
});
