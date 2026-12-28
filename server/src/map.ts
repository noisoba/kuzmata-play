import type { PoolRules } from './pool.ts'
import type { CombatRules } from './combat.ts'
import type { PoliceRules } from './police.ts'
import type { TalgatData } from './talgat.ts'
import type { BarReactionRules } from './interiors.ts'

export interface Point {
  x: number
  z: number
}

export interface Pose extends Point {
  yaw: number
}

export interface Box extends Pose {
  w: number
  d: number
}

export interface Road {
  a: Point
  b: Point
  width: number
  bridge: boolean
}

export interface Sidewalk {
  a: Point
  b: Point
  center: Point
  length: number
}

export type TrafficModel = 'tesla' | 'prius' | 'bus' | 'camry' | 'fit' | 'taxi' | 'transit' | 'mercedes' | 'bmw' | 'forester'

export interface Route {
  name: string
  length: number
  samples: Array<Point & { progress: number; speed: number }>
  fleet: TrafficModel[]
  starts?: number[]
  busNumber?: string
  stops?: Array<{ progress: number; signal: number; vertical: boolean }>
  phase: number
}

export type MenuItem = 'beer' | 'cocktail' | 'tequila' | 'khinkali' | 'fish' | 'pho'

export interface Interior extends Pose {
  name: string
  items: MenuItem[]
  room: { x: number; z: number; width: number; back: number; front: number; pool?: Box }
  walls: Box[]
  entry: Point
  exit: Point
  counter: Point
  counterHeight: number
}

export interface MetroStation extends Pose {
  name: string
}

export interface Meal {
  name: string
  energy: number
  color: number
}

export interface Delivery {
  services: Array<{ name: string; color: number; ink: string }>
  meals: Meal[]
}

export interface MapData {
  mapVersion: string
  roads: Road[]
  buildings: Array<{ contour: Point[] }>
  blockers: Box[]
  trees: Array<{ point: Point; r: number } | (Point & { r: number })>
  bounds: { left: number; top: number; right: number; bottom: number }
  spawn: Pose
  teslaSpawn: Pose
  mopedSpawn?: Pose
  pickupSpawn?: Pose
  signals: Point[]
  routes: Route[]
  sidewalks?: Sidewalk[]
  interiors: Interior[]
  metro: MetroStation[]
  portals: Array<Point & { name: string }>
  menu: Record<MenuItem, { name: string; energy: number; intox: number; duration: number }>
  orderSounds: Record<MenuItem, Array<[fraction: number, sound: string]>>
  blackoutRecovery: number
  combat?: CombatRules
  police: PoliceRules
  talgat?: TalgatData
  barReactions?: BarReactionRules
  delivery?: Delivery
  guests?: Array<Array<Pose & { poolPlayer?: { name: string; skill: string } }>>
}

export interface CityMap extends MapData {
  height: (x: number, z: number) => number
  path: (from: Point, to: Point) => Point[]
  isOnRoad: (point: Point) => boolean
  redSignal: (time: number, index: number, vertical: boolean) => boolean
  interiorHeight: (interior: number, point: Point) => number
  poolRules?: PoolRules
}

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
export const angle = (n: number) => Math.atan2(Math.sin(n), Math.cos(n))
export const yawTo = (from: Point, to: Point) => Math.atan2(from.x - to.x, from.z - to.z)

export function offset(pose: Pose, x: number, z: number): Point {
  const sin = Math.sin(pose.yaw)
  const cos = Math.cos(pose.yaw)
  return { x: pose.x + x * cos + z * sin, z: pose.z - x * sin + z * cos }
}

export function routeAt(route: Route, progress: number) {
  const position = ((progress % route.length) + route.length) % route.length
  let lower = 0
  let upper = route.samples.length
  while (upper - lower > 1) {
    const middle = (upper + lower) >> 1
    if (route.samples[middle].progress <= position) lower = middle
    else upper = middle
  }
  const first = route.samples[lower]
  const second = route.samples[upper % route.samples.length]
  const sectionLength = (upper === route.samples.length ? route.length : second.progress) - first.progress
  const fraction = sectionLength > 0 ? (position - first.progress) / sectionLength : 0
  return {
    x: first.x + (second.x - first.x) * fraction,
    z: first.z + (second.z - first.z) * fraction,
    yaw: yawTo(first, second),
    speed: first.speed + (second.speed - first.speed) * fraction,
  }
}

export class StaticCity {
  readonly #cells = new Map<string, Box[]>()
  readonly #cellSize = 12

  constructor(map: MapData) {
    for (const { contour } of map.buildings) {
      for (let index = 0; index < contour.length; index += 1) {
        const a = contour[index]
        const b = contour[(index + 1) % contour.length]
        const length = distance(a, b)
        if (length <= 0.09) continue
        this.#insert({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, yaw: yawTo(a, b), w: 0.17, d: length + 0.14 })
      }
    }
    for (const box of map.blockers) this.#insert(box)
    for (const tree of map.trees) {
      const point = 'point' in tree ? tree.point : tree
      this.#insert({ ...point, w: 0.38, d: 0.38, yaw: 0 })
    }
    const { left, right, top, bottom } = map.bounds
    this.#insert({ x: left, z: (top + bottom) / 2, w: 1, d: bottom - top, yaw: 0 })
    this.#insert({ x: right, z: (top + bottom) / 2, w: 1, d: bottom - top, yaw: 0 })
    this.#insert({ x: (left + right) / 2, z: top, w: right - left, d: 1, yaw: 0 })
    this.#insert({ x: (left + right) / 2, z: bottom, w: right - left, d: 1, yaw: 0 })
  }

  #insert(box: Box) {
    const sin = Math.abs(Math.sin(box.yaw))
    const cos = Math.abs(Math.cos(box.yaw))
    const radiusX = (box.w * cos + box.d * sin) / 2
    const radiusZ = (box.w * sin + box.d * cos) / 2
    for (let x = this.#cell(box.x - radiusX); x <= this.#cell(box.x + radiusX); x += 1) {
      for (let z = this.#cell(box.z - radiusZ); z <= this.#cell(box.z + radiusZ); z += 1) {
        const key = `${x}:${z}`
        const cell = this.#cells.get(key)
        if (cell) cell.push(box)
        else this.#cells.set(key, [box])
      }
    }
  }

  #cell(value: number) {
    return Math.floor(value / this.#cellSize)
  }

  near(point: Point, radius: number) {
    const boxes = new Set<Box>()
    for (let x = this.#cell(point.x - radius); x <= this.#cell(point.x + radius); x += 1) {
      for (let z = this.#cell(point.z - radius); z <= this.#cell(point.z + radius); z += 1) {
        for (const box of this.#cells.get(`${x}:${z}`) ?? []) boxes.add(box)
      }
    }
    return boxes
  }
}
