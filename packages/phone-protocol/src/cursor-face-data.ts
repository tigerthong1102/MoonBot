// StartupBot's animated display face. Coordinates share the persisted renderer space.
export const FACE_BOX = 228.541
export const FACE_CENTRE: [number, number] = [120, 122.5]
export const GAZE_TRAVEL = { x: 13.2, y: 8.4 }
export const MOUTH_STROKE = 7.5
export type Ring = [number, number][]

// Eye height, inward tilt, right-eye lift, mouth bend and gaze for each animation slot.
type Pose = [number, number, number, number, number, number]
const poses: Pose[] = [
  [10, 0, 0, 5, 0, 0], [14, 0, -1, 1, 0, -2], [5, -0.2, 0, 15, 0, -1],
  [17, 0, -2, 2, 2, -3], [4, 0.16, 1, -7, 0, 3], [7, -0.3, -4, -2, -4, 0],
  [11, 0, 0, 7, 0, 1], [7, 0.5, 0, -10, 0, -1], [9, -0.1, -4, 3, 3, -1],
  [12, 0.1, -2, 0, -6, -2], [13, 0, 0, 4, 1, -1], [5, -0.3, -2, 18, 0, -2],
  [12, 0.2, 3, 1, 6, 0], [5, 0.07, 0, -3, 0, 4], [6, -0.4, -3, -4, 4, 1],
  [13, -0.12, 2, 8, -4, -3], [8, 0.43, 1, -5, -2, 0], [6, -0.18, 2, 16, 2, -1],
  [12, 0.12, -4, 2, 5, -2], [9, -0.12, 0, 11, 0, -1], [13, 0.15, 2, 0, -5, 1],
  [18, 0, 0, 3, 0, -3], [3, 0.05, 0, -5, 0, 4], [6, -0.36, 4, -3, -5, 1],
  [8, -0.15, 1, 7, -3, 3],
]

function displayEye(pose: Pose, side: number): Ring {
  const [height, tilt, lift] = pose
  return Array.from({ length: 48 }, (_, i) => {
    const t = i * Math.PI / 24
    // A superellipse gives the illuminated eyes soft corners and flat sides.
    const corner = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 0.67)
    const dx = 8 * corner(Math.cos(t))
    return [120 + side * 20 + dx, 117 + side * lift / 2
      + height * corner(Math.sin(t)) - side * dx * tilt]
  })
}

export const EXPRESSIONS = poses.map(pose => [displayEye(pose, -1), displayEye(pose, 1)])
export const EXPRESSION_COUNT = poses.length
export const GAZE: [number, number][] = poses.map(pose => [pose[4], pose[5]])
export const MOUTHS = poses.map(([height, , , bend]) => [height > 15 ? 4 : 10, bend, 12, 0])

export function mouthFrame(rings: Ring[], spec: number[]) {
  const centres = rings.map(ring => {
    const sum = ring.reduce(([x, y], pt) => [x + pt[0], y + pt[1]], [0, 0])
    return sum.map(v => v / ring.length)
  })
  const [left, right] = centres
  const angle = Math.atan2(right[1] - left[1], right[0] - left[0])
  const eyeHeight = Math.max(...rings.map(ring => {
    const ys = ring.map(p => p[1])
    return (Math.max(...ys) - Math.min(...ys)) / 2
  }))
  const drop = eyeHeight + spec[2]
  return {
    x: (left[0] + right[0]) / 2 - drop * Math.sin(angle),
    y: (left[1] + right[1]) / 2 + drop * Math.cos(angle),
    angle: angle + spec[3] * Math.PI / 180,
  }
}
