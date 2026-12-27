import { clamp, offset } from './map.ts'
import type { Box, Point, Pose } from './map.ts'

export interface Contact {
  normal: Point
  depth: number
}

export const dot = (a: Point, b: Point) => a.x * b.x + a.z * b.z

function axes(box: Box): [Point, Point] {
  const cos = Math.cos(box.yaw)
  const sin = Math.sin(box.yaw)
  return [{ x: cos, z: -sin }, { x: sin, z: cos }]
}

function radius(box: Box, basis: [Point, Point], axis: Point) {
  return (Math.abs(dot(basis[0], axis)) * box.w + Math.abs(dot(basis[1], axis)) * box.d) / 2
}

export function boxContact(a: Box, b: Box): Contact | undefined {
  const center = { x: a.x - b.x, z: a.z - b.z }
  if (Math.hypot(center.x, center.z) > (Math.hypot(a.w, a.d) + Math.hypot(b.w, b.d)) / 2) return
  const first = axes(a)
  const second = axes(b)
  let contact: Contact | undefined
  for (const axis of [...first, ...second]) {
    const advance = dot(center, axis)
    const depth = radius(a, first, axis) + radius(b, second, axis) - Math.abs(advance)
    if (depth <= 0) return
    if (!contact || depth < contact.depth) {
      const direction = advance < 0 ? -1 : 1
      contact = { depth, normal: { x: axis.x * direction, z: axis.z * direction } }
    }
  }
  return contact
}

export function circleContact(center: Point, radius: number, box: Box): Contact | undefined {
  const local = offset({ x: 0, z: 0, yaw: -box.yaw }, center.x - box.x, center.z - box.z)
  const edge = { x: clamp(local.x, -box.w / 2, box.w / 2), z: clamp(local.z, -box.d / 2, box.d / 2) }
  const dx = local.x - edge.x
  const dz = local.z - edge.z
  const distance = Math.hypot(dx, dz)
  if (distance >= radius) return
  const rotation: Pose = { x: 0, z: 0, yaw: box.yaw }
  if (distance > 1e-8) return { depth: radius - distance, normal: offset(rotation, dx / distance, dz / distance) }
  const sideX = box.w / 2 - Math.abs(local.x)
  const sideZ = box.d / 2 - Math.abs(local.z)
  if (sideX < sideZ) {
    return { depth: radius + sideX, normal: offset(rotation, Math.sign(local.x) || 1, 0) }
  }
  return { depth: radius + sideZ, normal: offset(rotation, 0, Math.sign(local.z) || 1) }
}
