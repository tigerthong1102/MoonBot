// Original StartupBot outlines. The legacy "cursor" id wears our launch pod.
export interface BodyDef {
  id: string
  name: string
  d: string
}

type Point = [number, number]

/** Round the vertices of a closed polygon using cubic arcs and straight cubic spans. */
function outline(points: Point[], round: number): string {
  const along = (a: Point, b: Point, t: number): Point =>
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  const pair = (p: Point) => p.map(n => Number(n.toFixed(3))).join(" ")
  const arcs = points.map((v, index) => {
    const before = points[(index + points.length - 1) % points.length]
    const after = points[(index + 1) % points.length]
    return { start: along(v, before, round), v, end: along(v, after, round) }
  })
  return "M" + pair(arcs[0].start) + arcs.map(({ start, v, end }, i) => {
    const next = arcs[(i + 1) % arcs.length].start
    return " C" + [along(start, v, 0.67), along(end, v, 0.67), end].map(pair).join(" ")
      + " C" + [end, next, next].map(pair).join(" ")
  }).join("") + " Z"
}

function radial(count: number, radius: (angle: number, i: number) => number): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const a = i * 2 * Math.PI / count - Math.PI / 2
    const r = radius(a, i)
    return [50 + r * Math.cos(a), 50 + r * Math.sin(a)]
  })
}

const square: Point[] = [[0, 0], [100, 0], [100, 100], [0, 100]]
export const BODY_DEFS: BodyDef[] = [
  { id: "cursor", name: "Cursor", d: outline([[50, 0], [78, 18], [96, 56], [99, 89],
    [74, 82], [64, 97], [36, 97], [26, 82], [1, 89], [4, 56], [22, 18]], 0.28) },
  { id: "blob", name: "Blob", d: outline(radial(18, a => 45 + 5 * Math.cos(3 * a + 0.8) + 4 * Math.sin(2 * a)), 0.49) },
  { id: "circle", name: "Circle", d: outline(radial(32, () => 50), 0.5) },
  { id: "squircle", name: "Squircle", d: outline(square, 0.33) },
  { id: "capsule", name: "Capsule", d: "M32 0 C11 0 0 14 0 32 C0 50 11 64 32 64 C44 64 56 64 68 64 C89 64 100 50 100 32 C100 14 89 0 68 0 C56 0 44 0 32 0 Z" },
  { id: "drop", name: "Drop", d: outline([[51, 0], [83, 33], [99, 64], [90, 87], [65, 100], [36, 98], [8, 84], [2, 58], [21, 32]], 0.44) },
  { id: "shield", name: "Shield", d: outline([[50, 0], [96, 15], [90, 65], [72, 88], [50, 100], [28, 88], [10, 65], [4, 15]], 0.24) },
  { id: "hexagon", name: "Hexagon", d: outline(radial(6, () => 50), 0.12) },
  { id: "diamond", name: "Diamond", d: outline(radial(4, () => 50), 0.17) },
  { id: "star", name: "Star", d: outline(radial(10, (_, i) => i % 2 ? 34 : 50), 0.19) },
]
export const BODY_IDS = BODY_DEFS.map(def => def.id)
