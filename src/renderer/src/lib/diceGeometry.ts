export type Vec3 = [number, number, number]
export interface DiceMesh { vertices: Vec3[]; faces: number[][] }
export interface DisplayDie { sides: number; value: number; percentile?: 'tens' | 'units' }

export const dot = (a: Vec3, b: Vec3): number => a.reduce((sum, v, i) => sum + v * b[i], 0)
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const unit = (v: Vec3): Vec3 => v.map((n) => n / (Math.hypot(...v) || 1)) as Vec3
export const center = (vertices: Vec3[]): Vec3 => [0, 1, 2].map((axis) => vertices.reduce((sum, v) => sum + v[axis], 0) / vertices.length) as Vec3
export const faceNormal = (vertices: Vec3[], face: number[]): Vec3 => unit(cross(sub(vertices[face[1]], vertices[face[0]]), sub(vertices[face[2]], vertices[face[0]])))

function hull(vertices: Vec3[]): DiceMesh {
  const faces: number[][] = []
  const known = new Set<string>()
  for (let a = 0; a < vertices.length; a++) {
    for (let b = a + 1; b < vertices.length; b++) {
      for (let c = b + 1; c < vertices.length; c++) {
        let normal = faceNormal(vertices, [a, b, c])
        if (Math.hypot(...normal) < 0.5) continue
        let distance = dot(normal, vertices[a])
        const offsets = vertices.map((v) => dot(normal, v) - distance)
        if (offsets.some((v) => v > 1e-6) && offsets.some((v) => v < -1e-6)) continue
        if (distance < 0) {
          normal = normal.map((v) => -v) as Vec3
          distance = -distance
        }
        const face = vertices.flatMap((v, i) => Math.abs(dot(normal, v) - distance) < 1e-6 ? [i] : [])
        const key = face.join(',')
        if (known.has(key)) continue
        known.add(key)
        const mid = center(face.map((i) => vertices[i]))
        const u = unit(sub(vertices[face[0]], mid))
        const v = cross(normal, u)
        face.sort((i, j) => Math.atan2(dot(sub(vertices[i], mid), v), dot(sub(vertices[i], mid), u)) - Math.atan2(dot(sub(vertices[j], mid), v), dot(sub(vertices[j], mid), u)))
        faces.push(face)
      }
    }
  }
  return { vertices, faces }
}

function dual(mesh: DiceMesh): DiceMesh {
  const vertices = mesh.faces.map((face) => {
    const n = faceNormal(mesh.vertices, face)
    const d = dot(n, mesh.vertices[face[0]])
    return n.map((v) => v / d) as Vec3
  })
  const radius = Math.max(...vertices.map((v) => Math.hypot(...v)))
  return hull(vertices.map((v) => v.map((n) => n / radius) as Vec3))
}

const cache = new Map<number, DiceMesh>()
export function diceMesh(sides: number): DiceMesh {
  const cached = cache.get(sides)
  if (cached) return cached
  let vertices: Vec3[] = []
  let mesh: DiceMesh
  const phi = (1 + Math.sqrt(5)) / 2
  if (sides === 4) vertices = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]
  else if (sides === 6) {
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) vertices.push([x, y, z])
  } else if (sides === 8) vertices = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  else if (sides === 10) {
    for (let i = 0; i < 10; i++) {
      const angle = i * Math.PI / 5
      vertices.push([Math.cos(angle), Math.sin(angle), i % 2 ? -0.5 : 0.5])
    }
  } else {
    for (const a of [-1, 1]) for (const b of [-phi, phi]) vertices.push([0, a, b], [a, b, 0], [b, 0, a])
  }
  mesh = hull(vertices.map(unit))
  if (sides === 10 || sides === 12) mesh = dual(mesh)
  cache.set(sides, mesh)
  return mesh
}

export function orientToResult(mesh: DiceMesh, value: number): Vec3[] {
  const normal = faceNormal(mesh.vertices, mesh.faces[(value - 1) % mesh.faces.length])
  const target: Vec3 = [0, 0, 1]
  const axis = cross(normal, target)
  const cosine = dot(normal, target)
  const rotated = mesh.vertices.map((v): Vec3 => {
    if (cosine < -0.99999) return [v[0], -v[1], -v[2]]
    const av = cross(axis, v)
    const aav = cross(axis, av)
    return v.map((n, i) => n + av[i] + aav[i] / (1 + cosine)) as Vec3
  })
  const face = mesh.faces[(value - 1) % mesh.faces.length]
  const mid = center(face.map((i) => rotated[i]))
  const top = sub(rotated[face[0]], mid)
  const angle = -Math.PI / 2 - Math.atan2(top[1], top[0]) - (mesh.faces.length === 6 ? Math.PI / 4 : 0)
  return rotated.map(([x, y, z]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle), z])
}

export function displayDice(dice: Array<{ sides: number; value: number }>): DisplayDie[] {
  return dice.flatMap((die): DisplayDie[] => die.sides === 100 ? [
    { sides: 10, value: Math.floor((die.value % 100) / 10) + 1, percentile: 'tens' },
    { sides: 10, value: die.value % 10 + 1, percentile: 'units' }
  ] : [die])
}
