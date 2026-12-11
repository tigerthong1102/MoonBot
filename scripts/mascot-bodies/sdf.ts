// Euclidean clearance to the nearest opposite-colour pixel centre, in face units.
import { FACE_BOX } from "../../packages/phone-protocol/src/cursor-face-data.ts"

export interface Sdf {
  size: number
  values: Float64Array
}

function distances(mask: Uint8Array, size: number, target: number): Float64Array {
  const horizontal = new Float64Array(mask.length)
  for (let y = 0; y < size; y++) {
    const row = y * size
    let nearest = -Infinity
    for (let x = 0; x < size; x++) {
      if (mask[row + x] === target) nearest = x
      horizontal[row + x] = x - nearest
    }
    nearest = Infinity
    for (let x = size - 1; x >= 0; x--) {
      if (mask[row + x] === target) nearest = x
      horizontal[row + x] = Math.min(horizontal[row + x], nearest - x) ** 2
    }
  }
  const result = new Float64Array(mask.length)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x
      // Outside the raster is background, even when the entire mask is filled.
      let best = target === 0 ? Math.min(x + 1, size - x, y + 1, size - y) ** 2 : Infinity
      best = Math.min(best, horizontal[index])
      for (let offset = 1; offset < size && offset * offset < best; offset++) {
        if (offset <= y) best = Math.min(best, offset * offset + horizontal[index - offset * size])
        if (offset + y < size) best = Math.min(best, offset * offset + horizontal[index + offset * size])
      }
      result[index] = Math.sqrt(best)
    }
  }
  return result
}

export function fieldFromMask(mask: Uint8Array, size: number): Sdf {
  if (size < 1 || !Number.isInteger(size) || size * size !== mask.length) throw new Error("Invalid mask dimensions")
  const inside = distances(mask, size, 0)
  const outside = distances(mask, size, 1)
  const values = inside.map((d, i) => (mask[i] ? d : -outside[i]) * FACE_BOX / size)
  return { size, values }
}

export function sampleSdf({ size, values }: Sdf, x: number, y: number): number {
  if (x < 0 || x >= FACE_BOX || y < 0 || y >= FACE_BOX) return -Infinity
  return values[Math.floor(y * size / FACE_BOX) * size + Math.floor(x * size / FACE_BOX)]
}

export function largestInscribedCircle({ size, values }: Sdf) {
  let best = 0
  for (let i = 1; i < values.length; i++) if (values[i] > values[best]) best = i
  const unit = FACE_BOX / size
  return { x: (best % size + 0.5) * unit, y: (Math.floor(best / size) + 0.5) * unit, radius: values[best] }
}
