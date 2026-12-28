import { angle, distance, offset, yawTo } from './map.ts'
import type { Point, Pose } from './map.ts'

export interface TalgatData {
  position: Pose
  name: string
  champagne: { take: number; sip: number; giveBack: number; end: number }
  fans: Point[]
}

interface Visitor extends Pose {
  vehicleId: string
  interior: number | null
  blackedOut: boolean
}

interface EncounterActor extends Pose {
  kind: 'talgat' | 'fan'
  hp: number
}

interface Fan extends EncounterActor {
  kind: 'fan'
  id: number
  arrives: number
  nextPunch: number
  punch?: { time: number; resolved: boolean }
  hurtAt?: number
  hurtSide?: number
}

export interface TalgatContext {
  time: number
  players: ReadonlyMap<string, Visitor>
  clear: (point: Point, radius: number) => boolean
  visible: (from: Point, to: Point) => boolean
  ableToDrink: (id: string, player: Visitor) => boolean
  begin: (id: string, at: Point) => void
  damage: (id: string, at: Point) => void
  serve: (id: string) => void
  fansArrive: (at: Point) => void
}

export class TalgatEncounter {
  readonly #data: TalgatData
  readonly #talgat: EncounterActor
  readonly #visited = new Set<string>()
  #fans: Fan[] = []
  #target = ''
  #hit?: { time: number; side: number }
  #offer?: { id: string; startedAt: number; served: boolean }

  constructor(data: TalgatData) {
    this.#data = data
    this.#talgat = { ...data.position, kind: 'talgat', hp: 3 }
  }

  get available() {
    return this.#talgat.hp > 0
  }

  get visitor() {
    return this.#offer?.id
  }

  leave(id: string) {
    this.#visited.delete(id)
    if (this.#offer?.id === id) this.#offer = undefined
  }

  targets(time: number) {
    return [...(this.available ? [this.#talgat] : []), ...this.#fans.filter(fan => fan.hp && time >= fan.arrives)]
  }

  hit(actor: EncounterActor, damage: number, id: string, attacker: Pose, side: number, context: TalgatContext) {
    if (!actor.hp) return false
    actor.hp = Math.max(0, actor.hp - damage)
    this.#target = id
    const time = context.time
    if (actor.kind === 'talgat') {
      this.#offer = undefined
      this.#visited.add(id)
      this.#hit = { time, side }
      if (!this.#fans.some(fan => fan.hp)) {
        this.#fans = this.#data.fans.flatMap((point, index) => {
          if (!context.clear(point, 0.3)) return []
          const arrives = time + 0.28 + index * 0.12
          return [{ ...point, kind: 'fan', yaw: yawTo(point, attacker), id: index, hp: 3, arrives, nextPunch: arrives + 0.4 }]
        })
        if (this.#fans.length) context.fansArrive(this.#talgat)
      }
    } else {
      const fan = this.#fans.find(fan => fan === actor)
      if (fan) {
        fan.hurtAt = time
        fan.hurtSide = side
        fan.nextPunch = time + 0.52
        fan.punch = undefined
      }
    }
    return actor.hp === 0
  }

  step(dt: number, context: TalgatContext) {
    const guests = [...context.players].filter(([, player]) => player.interior === null && !player.vehicleId &&
      distance(player, this.#talgat) < 2.5)
    for (const id of this.#visited) if (!guests.some(([guest]) => guest === id)) this.#visited.delete(id)
    this.#stepOffer(guests, context)

    const outside = [...context.players.values()].some(player => player.interior === null && distance(player, this.#talgat) < 24)
    if (!outside) this.#fans = []
    const target = context.players.get(this.#target)
    if (!target || target.interior !== null || target.vehicleId || target.blackedOut || distance(target, this.#talgat) >= 24) return
    for (const fan of this.#fans) this.#stepFan(fan, target, dt, context)
  }

  #stepOffer(guests: Array<[string, Visitor]>, context: TalgatContext) {
    if (!this.available || this.#fans.some(fan => fan.hp)) return
    const offer = this.#offer
    if (offer) {
      const player = guests.find(([id]) => id === offer.id)?.[1]
      if (!player || (!offer.served && !context.ableToDrink(offer.id, player))) {
        this.#offer = undefined
        if (player) this.#visited.add(offer.id)
        return
      }
      const elapsed = context.time - offer.startedAt
      if (!offer.served && elapsed >= this.#data.champagne.sip) {
        offer.served = true
        this.#visited.add(offer.id)
        context.serve(offer.id)
      }
      if (elapsed >= this.#data.champagne.end) this.#offer = undefined
      return
    }
    const candidate = guests.find(([id, player]) => {
      const gap = distance(player, this.#talgat)
      return gap >= 0.55 && gap < 1.26 && !player.blackedOut && !this.#visited.has(id) &&
        context.ableToDrink(id, player) && context.visible(player, this.#talgat)
    })
    if (candidate) {
      const [id] = candidate
      this.#offer = { id, startedAt: context.time, served: false }
      context.begin(id, this.#talgat)
    }
  }

  #stepFan(fan: Fan, target: Visitor, dt: number, context: TalgatContext) {
    const time = context.time
    if (!fan.hp || time < fan.arrives || time - (fan.hurtAt ?? -Infinity) < 0.25) return
    const range = distance(fan, target)
    const facing = yawTo(fan, target)
    if (fan.punch) {
      const elapsed = time - fan.punch.time
      if (!fan.punch.resolved && elapsed >= 0.13) {
        fan.punch.resolved = true
        if (range <= 1.5 && Math.abs(angle(facing - fan.yaw)) < 0.55 && context.visible(fan, target)) context.damage(this.#target, fan)
      }
      if (elapsed >= 0.34) fan.punch = undefined
      return
    }
    fan.yaw = facing
    if (range < 1.35 && time >= fan.nextPunch && context.visible(fan, target)) {
      fan.punch = { time, resolved: false }
      fan.nextPunch = time + 1.1 + fan.id % 3 * 0.14
      return
    }
    if (range <= 0.92) return
    const stride = Math.min(dt * 3.3, range - 0.92)
    const side = fan.id % 2 ? 1 : -1
    for (const turn of [0, side * 0.64, -side * 0.64, side * 1.24, -side * 1.24]) {
      const yaw = facing + turn
      const next = offset({ ...fan, yaw }, 0, -stride)
      if (!context.clear(next, 0.23) || !context.visible(fan, next) || this.#fans.some(other => other !== fan && other.hp &&
          time >= other.arrives && distance(other, next) < 0.53 && distance(other, next) < distance(other, fan))) continue
      Object.assign(fan, next, { yaw })
      break
    }
  }

  snapshot() {
    return {
      position: this.#data.position, name: this.#data.name, hp: this.#talgat.hp, hit: this.#hit,
      offer: this.#offer && { id: this.#offer.id, startedAt: this.#offer.startedAt },
      fans: this.#fans.map(({ id, hp, arrives, x, z, yaw, hurtAt, hurtSide, punch }) =>
        ({ id, hp, arrives, x, z, yaw, hurtAt, hurtSide, punch: punch && { time: punch.time } })),
    }
  }
}
