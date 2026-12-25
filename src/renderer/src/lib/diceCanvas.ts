import { center, cross, diceMesh, dot, faceNormal, orientToResult, sub, unit, type DisplayDie, type Vec3 } from './diceGeometry'

export const DICE_ROLL_MS = 1650
export const DICE_VISIBLE_LIMIT = 6

export function paintDie(canvas: HTMLCanvasElement, die: DisplayDie, progress: number, index: number): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const width = 400
  const height = 440
  ctx.clearRect(0, 0, width, height)
  canvas.dataset.settled = String(progress === 1)
  canvas.dataset.visibleLabels = '1'
  const remaining = (1 - progress) ** 3
  const bounce = Math.abs(Math.sin(progress * Math.PI * 3)) * (1 - progress) * 65
  const x = width / 2 + Math.sin(progress * Math.PI * 2 + index) * remaining * 65
  const y = 205 - bounce - remaining * 85
  const scale = 143 * (1 - remaining * 0.25)
  const shadow = ctx.createRadialGradient(width / 2, 355, 3, width / 2, 355, 125)
  shadow.addColorStop(0, `rgba(0,0,0,${0.6 - bounce / 200})`)
  shadow.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = shadow
  ctx.save()
  ctx.translate(0, 225)
  ctx.scale(1, 0.36)
  ctx.fillRect(0, 0, width, height)
  ctx.restore()
  const project = ([vx, vy, vz]: Vec3): [number, number] => {
    const perspective = 4.5 / (4.5 - vz)
    return [x + vx * scale * perspective, y + vy * scale * perspective]
  }
  if (![4, 6, 8, 10, 12, 20].includes(die.sides)) {
    ctx.fillStyle = '#164958'
    ctx.strokeStyle = '#e6cc88'
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.arc(x, y, 95, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#fff6d9'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = 'bold 64px Georgia'
    ctx.fillText(String(die.value), x, y)
    return
  }
  const mesh = diceMesh(die.sides)
  const tilt = die.sides === 4 ? 0.55 : die.sides === 6 ? 0.5 : 0.2
  const rx = remaining * (Math.PI * 4 + index * 0.4) - tilt
  const ry = remaining * Math.PI * 3 + tilt
  const rz = remaining * (index % 2 ? -7 : 7)
  const vertices = orientToResult(mesh, die.value).map(([a, b, c]): Vec3 => {
    const by = b * Math.cos(rx) - c * Math.sin(rx)
    const cz = b * Math.sin(rx) + c * Math.cos(rx)
    const ax = a * Math.cos(ry) + cz * Math.sin(ry)
    const az = -a * Math.sin(ry) + cz * Math.cos(ry)
    return [ax * Math.cos(rz) - by * Math.sin(rz), ax * Math.sin(rz) + by * Math.cos(rz), az]
  })
  const light = unit([-0.6, -0.8, 1.5])
  const faces = mesh.faces.map((face, i) => ({ face, i, mid: center(face.map((v) => vertices[v])), normal: faceNormal(vertices, face) }))
    .filter(({ normal, mid }) => dot(normal, sub([0, 0, 4.5], mid)) > 0)
    .sort((a, b) => a.mid[2] - b.mid[2])
  let visibleLabels = 0
  for (const { face, i, mid, normal } of faces) {
    const points = face.map((v) => project(vertices[v]))
    const brightness = Math.max(0, dot(normal, light))
    const gradient = ctx.createLinearGradient(points[0][0], points[0][1], x + 100, y + 130)
    gradient.addColorStop(0, `rgb(${18 + brightness * 22},${54 + brightness * 53},${65 + brightness * 57})`)
    gradient.addColorStop(1, `rgb(${8 + brightness * 12},${28 + brightness * 36},${38 + brightness * 39})`)
    ctx.beginPath()
    points.forEach(([px, py], j) => j ? ctx.lineTo(px, py) : ctx.moveTo(px, py))
    ctx.closePath()
    ctx.fillStyle = gradient
    ctx.fill()
    ctx.strokeStyle = `rgba(236,211,150,${0.5 + brightness * 0.4})`
    ctx.lineWidth = 1.8
    ctx.lineJoin = 'round'
    ctx.stroke()
    if (dot(normal, unit(sub([0, 0, 4.5], mid))) < 0.17) continue
    const top = die.sides === 6 ? center([vertices[face[0]], vertices[face[1]]]) : vertices[face[0]]
    const up = unit(sub(top, mid))
    const right = unit(cross(normal, up))
    const down = up.map((n) => -n) as Vec3
    const origin = project(mid)
    const pu = project(mid.map((n, j) => n + right[j] * 0.1) as Vec3)
    const pv = project(mid.map((n, j) => n + down[j] * 0.1) as Vec3)
    const radius = Math.min(...face.map((v, j) => {
      const edge = unit(sub(vertices[face[(j + 1) % face.length]], vertices[v]))
      return Math.hypot(...cross(sub(mid, vertices[v]), edge))
    }))
    const label = die.percentile === 'tens' ? String(i * 10).padStart(2, '0') : die.percentile === 'units' ? String(i) : String(i + 1)
    ctx.save()
    ctx.transform((pu[0] - origin[0]) / 10, (pu[1] - origin[1]) / 10, (pv[0] - origin[0]) / 10, (pv[1] - origin[1]) / 10, origin[0], origin[1])
    ctx.fillStyle = '#fff5d6'
    ctx.strokeStyle = '#071b22'
    ctx.lineWidth = 1.8
    ctx.font = `bold ${radius * (label.length > 1 ? 112 : 140)}px Georgia`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.strokeText(label, 0, 2)
    ctx.fillText(label, 0, 2)
    if (label === '6' || label === '9') {
      ctx.beginPath()
      ctx.moveTo(-radius * 30, radius * 62)
      ctx.lineTo(radius * 30, radius * 62)
      ctx.strokeStyle = '#fff5d6'
      ctx.lineWidth = 2
      ctx.stroke()
    }
    ctx.restore()
    visibleLabels++
  }
  canvas.dataset.visibleLabels = String(visibleLabels)
}
