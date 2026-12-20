// Original StartupBot seasonal shells. Positions are in the shared 240 px avatar coordinate space.
import type { Def, Fill } from "./carved.ts"
import { box, circle, mirror, polygon, type Field } from "./draw.ts"

type Layer = [Field, Fill]
export const midnight = "#222943"
export const coral = "#ff6c67"
export const gold = "#ffc551"
export const frost = "#effcff"
export const mint = "#59e4c4"
export const violet = "#8064e8"

export function ray(x: number, y: number, size: number, points = 4, angle = 0) {
  return polygon(Array.from({ length: points * 2 }, (_, i) => {
    const a = angle + Math.PI * (i / points - 0.5)
    const r = size * (i % 2 ? 0.42 : 1)
    return [x + Math.cos(a) * r, y + Math.sin(a) * r] as [number, number]
  }))
}

// Wide visor, independent side ports, twin status lights. Leave space for gaze, blink and surprise.
export function helmet(id: string, name: string, behind: Layer[], trim: Layer[], paint = "bot"): Def {
  const face = box(51, 80, 189, 174, 40)
  return {
    id, name, face,
    paint: paint === "bot" || paint === "pale" ? paint : "bone",
    bone: paint.startsWith("#") ? paint : null,
    eyes: { cx: 120, cy: 121, dx: 25, w: 13, h: 25, round: 21, ink: midnight, mouthInk: midnight },
    parts: [
      ...behind,
      [mirror(box(20, 101, 57, 156, 16)), midnight],
      [mirror(box(26, 110, 48, 147, 9)), "accent"],
      [box(32, 50, 208, 204, 60), midnight],
      [box(38, 55, 202, 197, 56), "body"],
      [box(45, 74, 195, 180, 45), midnight],
      // A mid-tone visor keeps both white and black face preferences visible.
      [face, "#568398"],
      [mirror(circle(70, 144, 6)), coral],
      [box(102, 185, 128, 191, 3), midnight],
      [circle(136, 188, 3), midnight],
      ...trim,
    ],
  }
}
