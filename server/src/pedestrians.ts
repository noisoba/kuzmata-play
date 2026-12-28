import { angle, clamp, distance, yawTo } from './map.ts'
import type { Point, Pose, Sidewalk } from './map.ts'

interface Pedestrian extends Pose {
  id: number
  route: Sidewalk
  progress: number
  direction: number
  speed: number
  hp: number
  hitAt?: number
  downAt?: number
  reaction?: { kind: 'flee' | 'defend'; until: number; attacker: string }
  call?: { at: number; attacker: string; origin: Point }
  punchAt?: number
  punchLanded: boolean
}

interface StreetPlayer extends Pose {
  interior: number | null
  vehicleId: string
}

interface StreetContext {
  time: number
  players: ReadonlyMap<string, StreetPlayer>
  canMove: (from: Point, to: Point) => boolean
  clearLine: (from: Point, to: Point) => boolean
  damage: (attacker: string, from: Point) => void
  report: (attacker: string, at: Point) => void
}

const SPAWN_RADIUS = 50
const RETAIN_RADIUS = 67
const PER_AREA = 8
const MAX_ACTIVE = 64

function positionAt(route: Sidewalk, progress: number) {
  const fraction = progress / route.length
  return { x: route.a.x + (route.b.x - route.a.x) * fraction, z: route.a.z + (route.b.z - route.a.z) * fraction }
}

export class Pedestrians {
  readonly #routes: Sidewalk[]
  readonly #actors = new Map<number, Pedestrian>()
  readonly #nextReport = new Map<string, number>()
  #nextSpawn = 0
  #nextId = 0

  constructor(routes: Sidewalk[]) {
    this.#routes = routes
  }

  targets() {
    return [...this.#actors.values()].filter(actor => actor.hp > 0)
  }

  #populate(time: number, players: StreetPlayer[], canMove: StreetContext['canMove']) {
    this.#nextSpawn = time + 0.7
    for (const [id, actor] of this.#actors) {
      const observed = players.some(player => distance(player, actor.route.center) < RETAIN_RADIUS)
      if (!observed && (actor.downAt === undefined || time - actor.downAt >= 20)) this.#actors.delete(id)
    }
    for (const player of players) {
      const nearby = [...this.#actors.values()].filter(actor => distance(player, actor.route.center) < SPAWN_RADIUS)
      if (nearby.length >= PER_AREA || this.#actors.size >= MAX_ACTIVE) continue
      const routes = this.#routes.filter(route => distance(route.center, player) < SPAWN_RADIUS)
        .sort((a, b) => distance(a.center, player) - distance(b.center, player))
      for (const route of routes) {
        if (nearby.length >= PER_AREA || this.#actors.size >= MAX_ACTIVE) break
        if (nearby.some(actor => distance(actor.route.center, route.center) < 3.7)) continue
        const id = this.#nextId
        const progress = route.length * (0.25 + id % 4 * 0.16)
        const spot = positionAt(route, progress)
        if (!canMove(spot, spot) || players.some(other => distance(other, spot) < 1)) continue
        const direction = id % 2 === 0 ? 1 : -1
        const actor: Pedestrian = {
          ...spot, id, progress, direction, route, hp: 3, speed: 0, punchLanded: false,
          yaw: angle(yawTo(route.a, route.b) + (direction < 0 ? Math.PI : 0)),
        }
        this.#nextId++
        this.#actors.set(id, actor)
        nearby.push(actor)
      }
    }
  }

  step(dt: number, context: StreetContext) {
    const time = context.time
    if (time >= this.#nextSpawn && this.#routes.length) {
      this.#populate(time, [...context.players.values()].filter(player => player.interior === null), context.canMove)
    }
    for (const actor of this.#actors.values()) {
      if (!actor.hp) continue
      if (actor.call && time >= actor.call.at) {
        context.report(actor.call.attacker, actor.call.origin)
        actor.call = undefined
      }
      if (actor.reaction && time >= actor.reaction.until) actor.reaction = undefined
      if (actor.hitAt !== undefined && time - actor.hitAt < 0.3) continue
      const target = actor.reaction?.kind === 'defend' ? context.players.get(actor.reaction.attacker) : undefined
      if (target?.interior === null && !target.vehicleId && distance(actor, target) < 4) {
        this.#defend(actor, target, dt, context)
        continue
      }
      actor.punchAt = undefined
      this.#walk(actor, dt, time, context.canMove)
    }
    for (const [id, until] of this.#nextReport) if (until <= time) this.#nextReport.delete(id)
  }

  #defend(actor: Pedestrian, target: StreetPlayer, dt: number, context: StreetContext) {
    const time = context.time
    const elapsed = time - (actor.punchAt ?? -Infinity)
    const turn = angle(yawTo(actor, target) - actor.yaw)
    actor.speed = 0
    if (elapsed >= 0.34) actor.yaw = angle(actor.yaw + clamp(turn, -dt * 10, dt * 10))
    if (elapsed >= 0.95 && distance(actor, target) <= 1.5 && Math.abs(turn) < 0.28 && context.clearLine(actor, target)) {
      actor.punchAt = time
      actor.punchLanded = false
    } else if (elapsed >= 0.13 && elapsed < 0.34 && !actor.punchLanded) {
      actor.punchLanded = true
      if (distance(actor, target) <= 1.5 && Math.abs(turn) < 0.55 && context.clearLine(actor, target)) {
        context.damage(actor.reaction!.attacker, actor)
      }
    }
  }

  #walk(actor: Pedestrian, dt: number, time: number, canMove: StreetContext['canMove']) {
    const fled = actor.reaction?.kind === 'flee'
    const path = actor.route
    let remaining = actor.direction > 0 ? path.length - actor.progress : actor.progress
    if (remaining < 0.04 && !fled) {
      actor.direction *= -1
      remaining = path.length - remaining
    }
    const facing = yawTo(path.a, path.b) + (actor.direction < 0 ? Math.PI : 0)
    const turn = angle(facing - actor.yaw)
    const turnRate = fled ? 9 : 3.8
    actor.yaw = angle(actor.yaw + clamp(turn, -dt * turnRate, dt * turnRate))
    const alignment = clamp((Math.cos(turn) - 0.72) / 0.28, 0, 1)
    const walking = actor.call && time >= actor.call.at - 1.3 ? 1.15 : fled ? 3.45 : 1.02 + actor.id % 4 * 0.13
    const targetSpeed = walking * alignment * Math.min(1, Math.sqrt(remaining / 0.65))
    const speed = actor.speed + clamp(targetSpeed - actor.speed, -4.5 * dt, (fled ? 8 : 2.4) * dt)
    const progress = clamp(actor.progress + (alignment > 0 ? speed : 0) * dt * actor.direction, 0, path.length)
    const next = positionAt(path, progress)
    if (!canMove(actor, next) || [...this.#actors.values()].some(other =>
      other !== actor && other.hp && distance(other, next) < 0.83 && distance(other, next) < distance(other, actor))) {
      actor.speed = 0
      return
    }
    Object.assign(actor, next, { progress, speed })
  }

  #flee(actor: Pedestrian, source: Point, attacker: string, time: number) {
    if (actor.reaction?.kind !== 'flee') {
      const path = actor.route
      const projection = (actor.x - source.x) * (path.b.x - path.a.x) + (actor.z - source.z) * (path.b.z - path.a.z)
      actor.direction = Math.abs(projection) / path.length > 0.15 ? Math.sign(projection) : actor.progress < path.length / 2 ? 1 : -1
    }
    actor.reaction = { kind: 'flee', until: time + 4, attacker }
  }

  hit(actor: Pedestrian, amount: number, attacker: string, from: Point, time: number,
    clearLine: StreetContext['clearLine']) {
    actor.hp = Math.max(0, actor.hp - amount)
    actor.hitAt = time
    actor.speed = 0
    actor.punchAt = undefined
    if (!actor.hp) this.knockDown(actor, time)
    else if (actor.id % 3 === 1) actor.reaction = { kind: 'defend', until: time + 4, attacker }
    else this.#flee(actor, from, attacker, time)

    let caller: Pedestrian | undefined
    for (const witness of this.#actors.values()) {
      if (witness === actor || !witness.hp || witness.reaction?.kind === 'defend' ||
        distance(witness, actor) >= 18 || !clearLine(witness, actor)) continue
      this.#flee(witness, from, attacker, time)
      if (witness.id % 4 === 1 && !witness.call) caller ??= witness
    }
    const cooldown = this.#nextReport.get(attacker) ?? 0
    if (caller && time >= cooldown) {
      caller.call = { at: time + 2.4, attacker, origin: { x: actor.x, z: actor.z } }
      this.#nextReport.set(attacker, time + 4)
    }
  }

  knockDown(actor: Pedestrian, time: number) {
    actor.hp = 0
    actor.speed = 0
    actor.downAt = time
    actor.call = actor.reaction = undefined
    actor.punchAt = undefined
  }

  snapshot(height: (x: number, z: number) => number) {
    const round = (value: number) => Math.round(value * 1000) / 1000
    return Object.fromEntries([...this.#actors.values()].map(actor => [actor.id, {
      x: round(actor.x), z: round(actor.z), y: round(height(actor.x, actor.z) + 0.027), yaw: round(actor.yaw),
      hp: actor.hp, speed: round(actor.speed), reaction: actor.reaction?.kind,
      hitAt: actor.hitAt, downAt: actor.downAt, punchAt: actor.punchAt, callAt: actor.call?.at,
    }]))
  }
}
