import { angle, distance, offset, yawTo } from './map.ts'
import type { Point, Pose } from './map.ts'

export type Weapon = 'fists' | 'cue' | 'baton' | 'pistol' | 'rifle'

export interface CombatRules {
  attacks: Record<Weapon, { duration: number; windup: number; cooldown: number; damage: number; energy: number }>
  weapons: Weapon[]
  guardOffsets: Point[]
  burst: { count: number; interval: number }
}

export interface Fighter extends Pose {
  interior: number | null
  vehicleId: string
  blackedOut: boolean
  rollUntil: number
  recoverUntil: number
}

type Critter = 0 | 1 | 2
type TaskKind = 'capture' | 'defend' | 'route'
type Task = { portal: number; kind: TaskKind; leg: number; defending: boolean }

interface Guard extends Pose {
  id: number
  portal: number
  kind: Critter
  hp: number
  phase: number
  arrived: number
  recoil: number
  windup: number
  hurt: number
  pushed: Point
  target: string
}

interface Encounter {
  index: number
  guards: Guard[]
  contributors: Set<string>
  task?: Task
  owned: boolean
}

export interface PortalContext {
  time: number
  tick: number
  clear: (point: Point, radius: number) => boolean
  players: ReadonlyMap<string, Fighter>
  damage: (id: string, amount: number) => void
  kill: (id: string, guard: Guard, direction: Point, driving: boolean) => void
  wave: (point: Point) => void
  capture: (index: number, contributors: Set<string>) => void
}

const windup = [0.46, 0.28, 0.57]
const reach = [1.52, 2.3, 1.75]
const speed = [1.42, 2.31, 1.73]
const damage = [9, 6, 7]
const cool = [1.25, 1.02, 1.45]

export class Portals {
  #encounters: Encounter[]
  #map: Point[]
  #offsets: Point[]
  #nextGuard = 0
  #taskCount = 0
  task: Task = { portal: 0, kind: 'capture', leg: 0, defending: false }

  constructor(points: Point[], offsets: Point[], routeStart?: number) {
    this.#map = points
    this.#offsets = [...offsets, ...[2.3, 3.3, 4.6, 5.4, 6.6].flatMap(radius =>
      Array.from({ length: 12 }, (_, index) => ({ x: radius * Math.cos(index * Math.PI / 6), z: radius * Math.sin(index * Math.PI / 6) }))) ]
    this.#encounters = points.map((_, index) => ({ index, guards: [], contributors: new Set(), owned: false }))
    if (routeStart !== undefined && Number.isInteger(routeStart) && this.#encounters[routeStart]) {
      this.task = { portal: routeStart, kind: 'route', leg: 0, defending: false }
      this.#taskCount = 2
    }
  }

  #spawn(index: number, count: number, context: PortalContext) {
    const center = this.#map[index]
    const guards: Guard[] = []
    for (const shift of this.#offsets) {
      if (guards.length >= count) break
      const point = { x: center.x + shift.x, z: center.z + shift.z }
      if (!context.clear(point, 0.65) || guards.some(guard => distance(guard, point) < 1.55)) continue
      if ([...context.players.values()].some(player => player.interior === null && distance(player, point) < 1.05)) continue
      guards.push({ ...point, id: this.#nextGuard++, portal: index, kind: (guards.length + index) % 3 as Critter, hp: 2,
        yaw: yawTo(point, center), phase: guards.length * 3, arrived: context.time, recoil: 0,
        windup: 0, hurt: 1.15, pushed: { x: 0, z: 0 }, target: '' })
    }
    return guards
  }

  step(elapsed: number, context: PortalContext) {
    for (const encounter of this.#encounters) {
      if (encounter.owned) continue
      const center = this.#map[encounter.index]
      const nearby = [...context.players].filter(([, player]) => player.interior === null && distance(player, center) < 13)
      if (!encounter.task && nearby.some(([, player]) => distance(player, center) < 12)) {
        const index = encounter.index
        encounter.task = index === this.task.portal ? this.task : {
          portal: index, kind: index === 1 || index === 4 ? 'defend' : 'capture', leg: 0, defending: false,
        }
        encounter.guards = this.#spawn(index, 3, context)
      }
      const targets = nearby.filter(([, player]) => !player.vehicleId && !player.blackedOut && context.tick >= player.recoverUntil)
      for (const guard of encounter.guards) {
        if (guard.hp <= 0) continue
        const move = (point: Point) => {
          if (!context.clear(point, 0.55) || targets.some(([, player]) => distance(player, point) < 0.9) ||
            encounter.guards.some(other => other !== guard && other.hp > 0 && distance(other, point) < 1.07)) return false
          Object.assign(guard, point)
          return true
        }
        guard.hurt -= elapsed
        if (guard.recoil > 0) {
          guard.recoil = Math.max(0, guard.recoil - elapsed)
          move({ x: guard.x + guard.pushed.x * elapsed * 3.8, z: guard.z + guard.pushed.z * elapsed * 3.8 })
          continue
        }
        if (context.time - guard.arrived < 0.65) continue
        if (guard.windup > 0) {
          guard.windup = Math.max(0, guard.windup - elapsed)
          if (guard.windup) continue
          const player = targets.find(([id]) => id === guard.target)?.[1]
          if (!player) continue
          const lunge = Math.min(guard.kind === 1 ? 1.14 : 0.54, Math.max(0, distance(guard, player) - 1.01))
          move(offset(guard, 0, -lunge))
          guard.hurt = cool[guard.kind]
          if (distance(guard, player) < 1.54 && context.tick >= player.rollUntil &&
              Math.abs(angle(yawTo(guard, player) - guard.yaw)) < 1.02) context.damage(guard.target, damage[guard.kind])
          continue
        }
        const target = targets.slice().sort(([, left], [, right]) => distance(left, guard) - distance(right, guard))[0]
        if (!target) continue
        const [id, player] = target
        const gap = distance(guard, player)
        guard.yaw = yawTo(guard, player)
        if (gap < reach[guard.kind] && guard.hurt <= 0) {
          guard.windup = windup[guard.kind]
          guard.target = id
        } else if (gap > 1.06) {
          const stride = elapsed * speed[guard.kind]
          const side = guard.phase % 2 === 0 ? 1 : -1
          move(offset(guard, 0, -stride)) || move(offset(guard, stride * side, 0)) || move(offset(guard, -stride * side, 0))
        }
      }
    }
  }

  targets() {
    return this.#encounters.flatMap(encounter => encounter.guards.filter(guard => guard.hp > 0))
  }

  focus(point: Point) {
    let task = this.task
    if (!this.#map.length) return task
    let nearest = Math.min(12, distance(point, this.#map[task.portal]))
    for (const encounter of this.#encounters) {
      if (encounter.owned || !encounter.task || encounter.task === task) continue
      const gap = distance(point, this.#map[encounter.index])
      if (gap < nearest) {
        task = encounter.task
        nearest = gap
      }
    }
    return task
  }

  hit(id: string, guard: Guard, damage: number, source: Point, driving: boolean, context: PortalContext) {
    const encounter = this.#encounters.find(portal => portal.guards.includes(guard))
    if (!encounter?.task || encounter.owned || !guard.hp) return
    encounter.contributors.add(id)
    const size = Math.max(0.01, distance(guard, source))
    const direction = { x: (guard.x - source.x) / size, z: (guard.z - source.z) / size }
    guard.hp = Math.max(0, guard.hp - damage)
    guard.windup = 0
    guard.pushed = direction
    guard.recoil = 0.24
    guard.hurt = Math.max(guard.hurt, 0.36)
    if (guard.hp) return
    context.kill(id, guard, direction, driving)
    if (encounter.guards.some(enemy => enemy.hp > 0)) return
    if (encounter.task.kind === 'defend' && !encounter.task.defending) {
      encounter.task.defending = true
      encounter.guards = this.#spawn(encounter.index, 4, context)
      if (encounter.guards.length) {
        context.wave(this.#map[encounter.index])
        return
      }
    }
    encounter.owned = true
    context.capture(encounter.index, encounter.contributors)
    const task = encounter.task
    if (this.task.kind === 'route' && task !== this.task) return
    const routeLeg = task.kind === 'route' && task.leg === 0
    const successors = this.#encounters.map((_, index) => (encounter.index + index + 1) % this.#encounters.length).slice(0, -1)
    const free = successors.filter(index => !this.#encounters[index].owned)
    if (routeLeg) free.sort((a, b) => distance(this.#map[a], source) - distance(this.#map[b], source))
    const next = free[0] ?? successors[0] ?? encounter.index
    const candidate = this.#encounters[next]
    if (candidate.owned) Object.assign(candidate, { owned: false, task: undefined, guards: [], contributors: new Set() })
    if (routeLeg) {
      this.task = { portal: next, kind: 'route', leg: 1, defending: false }
      if (candidate.task) candidate.task = this.task
      return
    }
    const kinds: TaskKind[] = ['capture', 'defend', 'route']
    const kind = kinds[++this.#taskCount % kinds.length]
    this.task = candidate.task ?? { portal: next, kind, leg: 0, defending: false }
  }

  snapshot() {
    return { task: { ...this.task }, owned: this.#encounters.filter(encounter => encounter.owned).map(encounter => encounter.index),
      guards: this.targets().map(guard => ({ ...guard })) }
  }
}
