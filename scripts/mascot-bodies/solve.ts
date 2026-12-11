// Enclose each eye and the stroked mouth in a disk. A disk contained by the raster
// silhouette certifies its entire filled shape, including gaps between contour samples.
import { EXPRESSIONS, FACE_BOX, FACE_CENTRE, GAZE, GAZE_TRAVEL, MOUTHS, MOUTH_STROKE, mouthFrame } from "../../packages/phone-protocol/src/cursor-face-data.ts"
import { sampleSdf, type Sdf } from "./sdf.ts"

interface Disk { x: number; y: number; radius: number }
interface Anchor { x: number; y: number; scale: number }
type Cloud = Disk[]

export function buildClouds(look = 0, stroke = MOUTH_STROKE, aim = { x: 0, y: 0 }): Cloud[] {
  return EXPRESSIONS.map((rings, index) => {
    const dx = look * GAZE[index][0] + aim.x * GAZE_TRAVEL.x - FACE_CENTRE[0]
    const dy = look * GAZE[index][1] + aim.y * GAZE_TRAVEL.y - FACE_CENTRE[1]
    const eyes = rings.map(ring => {
      const x = ring.reduce((sum, p) => sum + p[0], 0) / ring.length
      const y = ring.reduce((sum, p) => sum + p[1], 0) / ring.length
      return { x: x + dx, y: y + dy, radius: Math.max(...ring.map(p => Math.hypot(p[0] - x, p[1] - y))) }
    })
    const mouth = MOUTHS[index]
    const frame = mouthFrame(rings, mouth)
    // The quadratic's endpoints are ±halfWidth. Its maximum bend is half the control offset.
    eyes.push({ x: frame.x + dx, y: frame.y + dy, radius: Math.hypot(mouth[0], mouth[1] / 2) + stroke / 2 })
    return eyes
  })
}

function distance(cloud: Cloud, sdf: Sdf, anchor: Anchor): number {
  // Reserve the diagonals of the query and boundary half-pixels to cover raster rounding.
  let min = Infinity
  for (const disk of cloud) {
    const x = anchor.x + disk.x * anchor.scale
    const y = anchor.y + disk.y * anchor.scale
    min = Math.min(min, sampleSdf(sdf, x, y) - disk.radius * anchor.scale)
  }
  return min - Math.SQRT2 * FACE_BOX / sdf.size
}

export function report(clouds: Cloud[], sdf: Sdf, anchor: Anchor) {
  let clearance = Infinity
  const clipping: number[] = []
  clouds.forEach((cloud, index) => {
    const gap = distance(cloud, sdf, anchor)
    if (gap < 0) clipping.push(index)
    clearance = Math.min(clearance, gap)
  })
  return { clearance, clipping }
}

export function maxScaleAt(clouds: Cloud[], sdf: Sdf, x: number, y: number, cap: number) {
  const fits = (scale: number) => clouds.every(cloud => distance(cloud, sdf, { x, y, scale }) >= 0)
  if (fits(cap)) return cap
  let low = 0
  let high = cap
  for (let i = 0; i < 13; i++) {
    const mid = (low + high) / 2
    if (fits(mid)) low = mid
    else high = mid
  }
  return low
}
