import type { InitialPlacement } from './city-map.ts'
import { boxContact, circleContact, dot } from './contact.ts'
import type { Contact } from './contact.ts'
import { Portals } from './combat.ts'
import type { PortalContext, Weapon } from './combat.ts'
import { clearInterior, nearbyPlace, soberUp } from './interiors.ts'
import type { Visit } from './interiors.ts'
import { angle, clamp, distance, offset, routeAt, StaticCity, yawTo } from './map.ts'
import type { Box, CityMap, Delivery, Meal, MenuItem, Point, Pose, Route, TrafficModel } from './map.ts'
import { PoolTable } from './pool.ts'
import { Pedestrians } from './pedestrians.ts'
import { officerWeapon, raisesLevel } from './police.ts'
import type { OfficerWeapon, PoliceUnit, Violation } from './police.ts'
import { TalgatEncounter } from './talgat.ts'
import type { TalgatContext } from './talgat.ts'

export const SIMULATION_HZ = 60
export const SIMULATION_STEP = 1 / SIMULATION_HZ
const INPUT_TIMEOUT = SIMULATION_HZ * 0.45
const TAKE_DISTANCE = 3.35
const RELEASE_SPEED = 1.8
const RUN_SPEED = 3.85
const FOOT_RADIUS = 0.31
const PATROL_VIEW_DISTANCE = 36
const SEARCH_GRACE = 1.25

type VehicleKind = 'tesla' | 'moped' | 'traffic' | 'police' | 'pickup'
type Model = TrafficModel | 'moped' | 'patrol' | 'pickup'
type Seat = '' | 'driver' | 'passenger'

interface SeatTransition {
  type: 'enter' | 'exit'
  vehicleId: string
  startedAt: number
  duration: number
  side: number
  width: number
  outside: Pose
  mopedFrom?: Pose
}

interface Input {
  throttle: number
  steer: number
  brake: boolean
  moveX: number
  moveZ: number
  yaw: number
  hit: boolean
}

interface Outfit {
  capColor: string
  jacketColor: string
}

interface Player extends Pose, Outfit, Visit {
  playerName: string
  velocity: Point
  impulse: Point
  input: Input
  lastInput: number
  vehicleId: string
  seat: Seat
  seatTransition?: SeatTransition
  wanted: number
  lastSeen: number
  lastKnown: Point
  sawSuspect: boolean
  searchTime: number
  nextDispatch: number
  offenses: Partial<Record<Violation, number>>
  heat: number
  heatDecayAt: number
  speedingTicks: number
  compliantTicks: number
  speedingReported: boolean
  lastSignal: number
  sceneVersion: number
  orderRequest: number
  stats: ReturnType<typeof playerStats>
  score: number
  borrowedCue: boolean
  talgatPoolVisit: boolean
  recoverUntil: number
  arrestTicks: number
  chaseCenter: Point
  hornAt: number
  weapon: Weapon
  weapons: Set<Weapon>
  attack?: { weapon: Weapon; started: number; next: number; strikes: number }
  attackUntil: number
  attackSide: number
  rolledAt: number
  rollUntil: number
  rollYaw: number
  combo: number
  previousWeapon?: Weapon
  barReaction?: { key: 'beer' | 'khinkali'; startedAt: number } |
    { key: 'hush'; startedAt: number; guest: number; turn: number }
  barFight?: { index: number; lastHitAt: number; caller?: number; reported: boolean }
  barCounterHit?: { time: number; side: number }
}

type BodySide = 'front' | 'rear' | 'left' | 'right'

const newDamage = () => ({ total: 0, dents: { front: 0, rear: 0, left: 0, right: 0 }, wheels: 0, doors: 0 })
type Damage = ReturnType<typeof newDamage> & { burningAt?: number; explodedAt?: number }

interface Vehicle extends Box {
  id: string
  kind: VehicleKind
  model: Model
  busNumber?: string
  wheel: number
  mass: number
  axle: number
  speed: number
  throttle: number
  brake: boolean
  velocity: Point
  driver: string
  passenger: string
  target: string
  route?: Route
  progress: number
  path: Point[]
  planAt: number
  stoppedAt: number
  reverseUntil: number
  collisionAt: number
  wallContactAt: number
  color?: number
  claimed: boolean
  damage: Damage
  startPose: Pose
  officer?: Officer
  unit?: PoliceUnit
  slot?: number
  bulletHits: number
  courier?: { service: Delivery['services'][number]; order?: Meal }
}

interface Officer extends Pose {
  id: string
  hp: number
  startedAt: number
  nextStrike: number
  speed: number
  side: number
  weapon: OfficerWeapon
  staggerUntil: number
  returningAt?: number
  attack?: { weapon: OfficerWeapon; startedAt: number; firedAt?: number; strikes: number; pitch: number }
  diedAt?: number
}

interface Civilian extends Pose {
  vehicleId: string
  suspect: string
  side: number
  startedAt: number
  hp: number
  courier?: Vehicle['courier']
  reaction: 'reclaim' | 'fight' | 'flee' | 'fall'
  nextPunch: number
  fight?: { punch?: { time: number } }
  downAt?: number
  hurtAt?: number
  goal: Point
  callAt?: number
}

interface BarGuest extends Pose {
  id: number
  hp: number
  floor: number
  hitAt?: number
  hitSide?: number
  fightAt?: number
  callAt?: number
  counterAt?: number
  counter?: { startAt: number; side: number; resolved: boolean }
  target?: string
  poolPlayer?: { name: string; skill: string }
}

interface BarLaughter {
  playerId: string
  startedAt: number
  played: boolean
  nextLine: number
}

export interface CityEffect {
  kind: 'collision'
  x: number
  z: number
  vehicles: string[]
  playerId?: string
  pedestrianId?: number
  officerId?: string
  obstacle?: 'wall'
}

export interface PlayerEvent {
  kind: string
  text?: string
  toastSeconds?: number
  position?: Point
  index?: number
  sound?: string
  force?: number
  vehicleId?: string
  origin?: Point
  weapon?: Weapon
  impact?: boolean
  knockout?: boolean
  startedAt?: number
  capture?: { portal: number; time: number }
  critterKind?: number
  pedestrianId?: number
  critterDeath?: { id: number; x: number; z: number; yaw: number; kind: number; time: number; direction: Point; driving: boolean }
}

const playerStats = () => ({ best: 0, driven: 0, walked: 0, drinks: 0, meals: 0, people: 0, escapes: 0 })

const MODELS = {
  tesla: { w: 1.9, d: 4.56, axle: 2.78, mass: 1850, engine: 3760, limit: 160 / 3.6, brake: 8.5, steer: 0.49, grip: 6.6 },
  moped: { w: 0.74, d: 1.98, axle: 1.34, mass: 210, engine: 840, limit: 20, brake: 8.5, steer: 0.49, grip: 6.6 },
  prius: { w: 1.74, d: 4.38, axle: 2.64, mass: 1540, engine: 2630, limit: 27, brake: 8.5, steer: 0.49, grip: 6.6 },
  bus: { w: 2.17, d: 7.18, axle: 4.36, mass: 5300, engine: 5400, limit: 18, brake: 8.5, steer: 0.49, grip: 6.6 },
  camry: { w: 1.84, d: 4.84, axle: 2.82, mass: 1580, engine: 2920, limit: 28, brake: 8.8, steer: 0.46, grip: 6.4 },
  fit: { w: 1.69, d: 3.94, axle: 2.52, mass: 1120, engine: 1970, limit: 23, brake: 8.6, steer: 0.53, grip: 6.8 },
  taxi: { w: 1.74, d: 4.38, axle: 2.64, mass: 1580, engine: 2510, limit: 24, brake: 8.4, steer: 0.49, grip: 6.4 },
  transit: { w: 2.02, d: 5.52, axle: 3.3, mass: 2690, engine: 3690, limit: 21, brake: 7.9, steer: 0.41, grip: 5.3 },
  mercedes: { w: 1.86, d: 4.92, axle: 2.94, mass: 1830, engine: 3530, limit: 31, brake: 9.4, steer: 0.47, grip: 7.1 },
  bmw: { w: 1.86, d: 4.96, axle: 2.96, mass: 1760, engine: 3860, limit: 34, brake: 9.9, steer: 0.48, grip: 7.6 },
  forester: { w: 1.82, d: 4.62, axle: 2.68, mass: 1630, engine: 3050, limit: 26, brake: 8.7, steer: 0.51, grip: 6.2 },
  patrol: { w: 1.89, d: 4.58, axle: 2.68, mass: 1540, engine: 2970, limit: 29, brake: 9.25, steer: 0.48, grip: 7.05 },
  pickup: { w: 1.8, d: 4.75, axle: 2.88, mass: 1970, engine: 3420, limit: 24, brake: 8.15, steer: 0.465, grip: 5.95 },
}

const IDLE: Input = { throttle: 0, steer: 0, brake: false, moveX: 0, moveZ: 0, yaw: 0, hit: false }
const ORIGIN: Point = { x: 0, z: 0 }
const velocityAt = (yaw: number, speed: number): Point => ({ x: -Math.sin(yaw) * speed, z: -Math.cos(yaw) * speed })
const blend = (from: number, to: number, rate: number) => from + (to - from) * (1 - Math.exp(-SIMULATION_STEP * rate))
const quantize = (value: number, precision = 1000) => Math.round(value * precision) / precision
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
const axis = (value: unknown) => clamp(finite(value), -1, 1)
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const DEFAULT_OUTFIT = { capColor: '#efba04', jacketColor: '#285f9e' }
const color = (value: unknown, fallback: string) =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback

function outfit(payload: unknown, current: Outfit = DEFAULT_OUTFIT): Outfit {
  const values = isRecord(payload) ? payload : {}
  return {
    capColor: color(values.capColor, current.capColor),
    jacketColor: color(values.jacketColor, current.jacketColor),
  }
}

function playerName(value: unknown): string {
  if (typeof value !== 'string') return 'Кузьма'
  const allowed = value.normalize('NFC').replace(/\p{Default_Ignorable_Code_Point}|[^\p{L}\p{Nd}_-]/gu, '')
  return Array.from(allowed).slice(0, 24).join('') || 'Кузьма'
}

export class CityWorld {
  tick = 0
  readonly #colliders: StaticCity
  readonly #players = new Map<string, Player>()
  readonly #vehicles = new Map<string, Vehicle>()
  readonly #tables = new Map<number, PoolTable>()
  readonly #portals: Portals
  readonly #pedestrians: Pedestrians
  readonly #talgat?: TalgatEncounter
  readonly #weaponDrops = new Map<number, Pose & { id: number; weapon: Weapon }>()
  readonly #foodDrops = new Map<number, Pose & { id: number; meal: Meal; at: number; from: Point }>()
  readonly #civilians = new Map<string, Civilian>()
  readonly #guests: BarGuest[][]
  readonly #barLaughter = new Map<number, BarLaughter>()
  #dropId = 0

  readonly map: CityMap
  readonly effect: (effect: CityEffect) => void
  readonly playerEvent: (ids: string[], event: PlayerEvent) => void
  readonly #spawn: Pose
  readonly #placement?: InitialPlacement

  constructor(map: CityMap, effect: (effect: CityEffect) => void = () => {}, placement?: InitialPlacement,
    playerEvent: (ids: string[], event: PlayerEvent) => void = () => {}) {
    this.map = map
    this.effect = effect
    this.playerEvent = playerEvent
    this.#placement = placement
    this.#spawn = placement?.spawn ?? map.spawn
    this.#colliders = new StaticCity(map)
    this.#portals = new Portals(map.portals, map.combat?.guardOffsets ?? [], placement?.routeStart)
    this.#pedestrians = new Pedestrians(map.sidewalks ?? [])
    if (map.talgat) this.#talgat = new TalgatEncounter(map.talgat)
    this.#guests = map.guests?.map((guests, index) => guests.map((guest, id) => ({
      ...guest, id, floor: map.interiorHeight(index, guest), hp: id === 0 ? 4 : 3,
    }))) ?? []
    if (map.poolRules) {
      for (const [index, bar] of map.interiors.entries()) {
        if (bar.room.pool) {
          const guests = this.#guests[index]?.flatMap(guest => guest.poolPlayer ? [guest.poolPlayer] : []) ?? []
          if (index === 1 && map.talgat) guests.push({ name: map.talgat.name, skill: 'Знаток' })
          this.#tables.set(index, new PoolTable(map.poolRules, index, guests))
        }
      }
    }
    this.#addVehicle('tesla-1', 'tesla', 'tesla', map.teslaSpawn)
    const mopedSpot = offset(map.teslaSpawn, -1.2, 4.7)
    this.#addVehicle('moped-1', 'moped', 'moped', map.mopedSpawn ?? { ...mopedSpot, yaw: map.teslaSpawn.yaw })
    if (map.delivery) this.#vehicles.get('moped-1')!.courier = { service: map.delivery.services[0], order: map.delivery.meals[1] }
    if (map.pickupSpawn) this.#addVehicle('pickup-1', 'pickup', 'pickup', map.pickupSpawn)

    let traffic = 0
    for (const [index, route] of map.routes.entries()) {
      // Keep several local cars around the meeting place and a continuous fleet elsewhere.
      const slots = [3, 2, 2, 1, 1, 1, 2, 6, 6][index] ?? 1
      for (let slot = 0; slot < Math.min(slots, route.fleet.length); slot += 1) {
        const progress = (route.starts?.[slot] ?? route.phase + slot / route.fleet.length) * route.length
        const model = index === 0 && route.fleet[slot] === 'bus' ? 'tesla' : route.fleet[slot]
        const id = `traffic-${++traffic}`
        const car = this.#addVehicle(id, 'traffic', model, routeAt(route, progress), route, progress)
        car.color = model === 'taxi' ? 0xf4f2e8 : model === 'transit' ? 0xe9ad32
          : [0x9ba5ae, 0xf0eee6, 0x375364, 0xa39d80, 0x536a7b][traffic % 5]
      }
    }
    const localRoute = map.routes[0]
    const northRoute = map.routes[6] ?? map.routes[1]
    if (localRoute) {
      this.#addPatrol(0, localRoute, localRoute.length * 0.32)
    }
    if (northRoute) {
      this.#addPatrol(1, northRoute, northRoute.length * 0.74)
    }
  }

  #addVehicle(id: string, kind: VehicleKind, model: Model, pose: Pose, route?: Route, progress = 0): Vehicle {
    const { w, d, mass, axle } = MODELS[model]
    const initial = this.#placement?.vehicles?.[id]
    const initialPose = initial ?? pose
    if (initial?.parked === true) route = undefined
    const vehicle: Vehicle = {
      id, kind, model, ...initialPose, w, d, mass, axle, wheel: 0, speed: 0, throttle: 0, brake: false,
      busNumber: model === 'bus' ? route?.busNumber : undefined,
      claimed: false, damage: newDamage(), startPose: initialPose, bulletHits: 0,
      velocity: { ...ORIGIN }, driver: '', passenger: '', target: '', route, progress, path: [],
      planAt: 0, stoppedAt: 0, reverseUntil: 0, collisionAt: -SIMULATION_HZ, wallContactAt: -SIMULATION_HZ,
    }
    if (initialPose !== pose && route) vehicle.progress = this.#nearestRoute(vehicle, route).progress
    this.#vehicles.set(id, vehicle)
    return vehicle
  }

  #addPatrol(slot: number, route: Route, progress: number) {
    const car = this.#addVehicle(`police-${slot + 1}`, 'police', 'patrol', routeAt(route, progress), route, progress)
    car.unit = this.map.police.units[slot]
    car.slot = slot
    return car
  }

  join(id: string, profile?: unknown) {
    if (this.#players.has(id)) return
    const slot = this.#players.size % 6
    const initial = this.#placement?.spawns?.[slot]
    const spawn = initial ?? this.#spawn
    const shifted = initial ?? offset(spawn, (slot % 3) * 0.66, Math.floor(slot / 3) * 0.66)
    const wanted = clamp(Math.floor(initial?.wanted ?? 0), 0, this.map.police.levels.length - 1)
    this.#players.set(id, {
      ...shifted, yaw: spawn.yaw, ...outfit(profile),
      playerName: playerName(isRecord(profile) ? profile.playerName : undefined),
      input: { ...IDLE, yaw: spawn.yaw }, lastInput: -Infinity,
      velocity: { ...ORIGIN }, impulse: { ...ORIGIN }, vehicleId: '', seat: '', wanted, lastSeen: this.tick,
      lastKnown: shifted, heat: this.map.police.levels[wanted].heat, heatDecayAt: 0, speedingTicks: 0, compliantTicks: 0,
      sawSuspect: false, searchTime: 0, nextDispatch: 0, offenses: {},
      speedingReported: false, lastSignal: -1,
      interior: initial?.interior ?? null, sceneVersion: 0, orderRequest: 0,
      energy: 100, intox: 0, soberRate: 0.67, blackedOut: false,
      poddonOrders: new Set(), cucumber: false, stats: playerStats(), score: 0,
      borrowedCue: false, talgatPoolVisit: initial?.interior === 1,
      recoverUntil: 0, arrestTicks: 0, chaseCenter: shifted, hornAt: -Infinity,
      weapon: 'fists', weapons: new Set(['pistol']), attackUntil: 0, attackSide: 1,
      rolledAt: -Infinity, rollUntil: 0, rollYaw: spawn.yaw, combo: 0,
    })
  }

  dress(id: string, appearance: unknown) {
    const player = this.#players.get(id)
    if (player) Object.assign(player, outfit(appearance, player))
  }

  rename(id: string, value: unknown) {
    const player = this.#players.get(id)
    if (player && typeof value === 'string') player.playerName = playerName(value)
  }

  leave(id: string) {
    const player = this.#players.get(id)
    if (!player) return
    this.#talgat?.leave(id)
    this.#release(id, player)
    if (player.interior !== null) this.#tables.get(player.interior)?.release(id)
    this.#players.delete(id)
    for (const car of this.#vehicles.values()) {
      if (car.target === id) this.#clearTarget(car)
    }
  }

  input(id: string, payload: unknown) {
    const player = this.#players.get(id)
    if (!player || !isRecord(payload)) return
    player.input = {
      throttle: axis(payload.throttle), steer: axis(payload.steer), brake: payload.brake === true || payload.brake === 1,
      hit: payload.hit === true,
      moveX: axis(payload.moveX), moveZ: axis(payload.moveZ), yaw: angle(finite(payload.yaw)),
    }
    player.lastInput = this.tick
  }

  action(id: string, payload: unknown) {
    const player = this.#players.get(id)
    if (!player || player.blackedOut || player.order || this.tick < player.recoverUntil) return
    const type = isRecord(payload) ? payload.type : payload
    if (this.#talgat?.visitor === id && type !== 'roll') return
    if (type === 'bar' || type === 'leaveBar' || type === 'metro' || type === 'order') {
      if (isRecord(payload)) this.#visit(id, player, payload)
      return
    }
    if (type === 'poolStart' || type === 'poolLeave' || type === 'poolShoot' || type === 'cue') {
      if (isRecord(payload)) this.#poolAction(id, player, payload)
      return
    }
    if (type === 'roll' || type === 'weapon' || type === 'pickupWeapon') {
      if (isRecord(payload)) this.#combatAction(player, payload)
      return
    }
    if (player.interior !== null) return
    if (type === 'pickupFood') {
      const food = this.#reachableFood(player)
      if (!food || player.vehicleId || !isRecord(payload) || payload.id !== food.id || payload.sceneVersion !== player.sceneVersion) return
      this.#foodDrops.delete(food.id)
      player.energy = Math.min(100, player.energy + food.meal.energy)
      player.stats.meals++
      this.playerEvent([id], { kind: 'info', text: `${food.meal.name} · +${food.meal.energy} энергии` })
      return
    }
    if (type === 'horn') {
      const car = this.#vehicles.get(player.vehicleId)
      if (car?.driver === id && car.damage.explodedAt === undefined && this.tick - player.hornAt >= SIMULATION_HZ / 2) {
        player.hornAt = this.tick
        this.playerEvent(this.#streetAudience(car, 80), { kind: 'horn', position: { x: car.x, z: car.z } })
      }
      return
    }
    if (type === 'exit') {
      const car = this.#vehicles.get(player.vehicleId)
      if (!car || car.damage.explodedAt !== undefined ||
          Math.abs(car.speed) > (car.damage.burningAt === undefined ? RELEASE_SPEED : 9)) return
      const side = player.seat === 'passenger' ? 1 : -1
      const candidates = [
        offset(car, side * (car.w / 2 + 0.62), 0),
        offset(car, -side * (car.w / 2 + 0.62), 0),
        offset(car, 0, car.d / 2 + 0.62),
        offset(car, 0, -car.d / 2 - 0.62),
      ]
      const spot = candidates.find(point => this.#canStand(point))
      if (!spot) return
      this.#release(id, player)
      Object.assign(player, spot, { yaw: car.yaw })
      this.#transitionSeat(player, car, 'exit', player, side)
      this.playerEvent([id], { kind: 'vehicleExit' })
      return
    }
    if ((type !== 'drive' && type !== 'ride') || player.vehicleId) return
    const vehicleId = isRecord(payload) && typeof payload.vehicleId === 'string' ? payload.vehicleId : undefined
    const near = [...this.#vehicles.values()]
      .filter(car => car.model !== 'bus' && (!vehicleId || car.id === vehicleId) && car.damage.burningAt === undefined)
      .filter(car => distance(player, car) <= TAKE_DISTANCE && Math.abs(car.speed) < (car.kind === 'traffic' ? 0.8 : RELEASE_SPEED))
      .sort((a, b) => distance(player, a) - distance(player, b))
    const car = near[0]
    if (!car || !this.#seatReachable(player, car)) return
    const seat = type === 'drive' ? 'driver' : 'passenger'
    if (car[seat] || (seat === 'passenger' && car.kind !== 'tesla')) return
    this.#transitionSeat(player, car, 'enter', player, seat === 'driver' ? -1 : 1)
    car[seat] = id
    player.vehicleId = car.id
    player.seat = seat
    this.#resetMotion(player)
    this.#placePassenger(player, car)
    if (seat === 'driver' && !car.claimed) {
      car.claimed = true
      if (car.kind === 'traffic' || car.kind === 'moped') this.#reportViolation(player, 'civilianTheft', player)
      if (car.kind === 'pickup') this.#reportViolation(player, 'pickupTheft', player)
      if (car.kind === 'traffic' || car.kind === 'moped') this.#ejectCivilian(id, car)
      if (car.kind === 'police') {
        this.#reportViolation(player, 'patrolTheft', car)
        car.officer = undefined
        this.#clearTarget(car)
      }
    }
  }

  #transitionSeat(player: Player, car: Vehicle, type: SeatTransition['type'], outside: Pose, seatSide: number) {
    const moped = car.kind === 'moped'
    const place = { x: outside.x, z: outside.z, yaw: outside.yaw }
    const lateral = (place.x - car.x) * Math.cos(car.yaw) - (place.z - car.z) * Math.sin(car.yaw)
    const side = type === 'exit' && Math.abs(lateral) > 0.5 ? Math.sign(lateral) : seatSide
    player.seatTransition = {
      type, vehicleId: car.id, startedAt: this.tick / SIMULATION_HZ, duration: moped ? 0.32 : 0.72,
      side, width: car.w / 2, outside: place,
      mopedFrom: moped ? type === 'enter' ? place : { x: car.x, z: car.z, yaw: car.yaw } : undefined,
    }
    if (!moped) this.playerEvent(this.#streetAudience(car, 42), {
      kind: 'carDoor', vehicleId: car.id, position: { x: car.x, z: car.z },
    })
  }

  #ejectCivilian(id: string, car: Vehicle) {
    if (!this.map.combat) return
    const side = [-1, 1].find(side => this.#canStand(offset(car, side * (car.w / 2 + 0.78), 0), 0.26))
    if (!side) return
    const spot = { ...offset(car, side * (car.w / 2 + 0.78), 0), yaw: car.yaw }
    const time = this.tick / SIMULATION_HZ
    const suffix = Number(car.id.split('-').at(-1))
    const reaction = car.courier ? 'fall' : (['flee', 'reclaim', 'fight'] as const)[suffix % 3]
    const goal = offset(spot, side * 12, 0)
    const npc: Civilian = { ...spot, vehicleId: car.id, suspect: id, side, startedAt: time, hp: 3, goal,
      reaction, nextPunch: time + 1.4,
      courier: car.courier && { service: car.courier.service },
      fight: reaction === 'fight' ? {} : undefined,
      callAt: car.courier ? time + 3 : undefined,
      downAt: time,
    }
    this.#civilians.set(car.id, npc)
    if (car.courier?.order) this.#spillFood(car)
  }

  #spillFood(car: Vehicle) {
    const meal = car.courier?.order
    if (!meal || !car.courier) return
    const spot = [0, 1, -1, 2, -2, 3, -3, 4].map(step => offset({ ...car, yaw: car.yaw + step * Math.PI / 4 }, 0, car.d / 2 + 0.85))
      .find(point => this.#canStand(point, 0.23) && Math.abs(this.map.height(point.x, point.z) - this.map.height(car.x, car.z)) < 0.65)
    if (!spot) return
    const id = this.#dropId++
    this.#foodDrops.set(id, { ...spot, id, yaw: car.yaw, meal, at: this.tick / SIMULATION_HZ, from: { x: car.x, z: car.z } })
    car.courier.order = undefined
  }

  #reachableFood(player: Player) {
    return [...this.#foodDrops.values()].filter(drop => distance(player, drop) < 1.65 && this.#clearLine(player, drop, 0.06))
      .sort((left, right) => distance(player, left) - distance(player, right))[0]
  }

  #stepCivilians(time: number) {
    for (const [vehicleId, civilian] of this.#civilians) {
      if (!civilian.hp || time - civilian.startedAt > 18) {
        if (time - (civilian.hurtAt ?? civilian.startedAt) > 3) this.#civilians.delete(vehicleId)
        continue
      }
      const car = this.#vehicles.get(vehicleId)
      const suspect = this.#players.get(civilian.suspect)
      if (civilian.callAt !== undefined && time >= civilian.callAt) {
        civilian.callAt = undefined
        if (suspect) this.#reportViolation(suspect, 'courierCall', civilian)
      }
      if (!car || time - civilian.startedAt < 1.05) continue
      civilian.downAt = undefined
      if ((civilian.reaction === 'reclaim' || civilian.reaction === 'fight') &&
          (!suspect || suspect.interior !== null || distance(civilian, suspect) > 12 || car.damage.burningAt !== undefined)) {
        civilian.reaction = 'flee'
        civilian.fight = undefined
      }
      const boarding = civilian.reaction === 'reclaim'
      const fight = civilian.reaction === 'fight' && suspect
      const destination = boarding ? offset(car, civilian.side * (car.w / 2 + 0.6), 0) : fight ? suspect : civilian.goal
      const gap = distance(civilian, destination)
      civilian.yaw = yawTo(civilian, destination)
      if (boarding && gap < 0.6 && time - civilian.startedAt > 2.1 && Math.abs(car.speed) < 1.6) {
        if (suspect?.vehicleId === vehicleId) {
          if (!this.#canStand(destination)) continue
          this.#release(civilian.suspect, suspect)
          this.#relocate(suspect, { ...destination, yaw: car.yaw }, null)
          this.playerEvent([civilian.suspect], { kind: 'notice', text: 'Водитель забрал свою машину' })
        }
        if (!car.driver) {
          car.claimed = false
          this.#civilians.delete(vehicleId)
        }
        continue
      }
      if (fight && gap < 1.45 && time >= civilian.nextPunch) {
        civilian.nextPunch = time + 1.25
        civilian.fight = { punch: { time } }
        if (this.tick >= fight.rollUntil) {
          fight.energy = Math.max(0, fight.energy - 6)
          if (!fight.energy) this.#resetAfterOutcome(civilian.suspect, fight, 'wasted', 'Кузьма вырубился · −60 очков', 60)
        }
      }
      if (gap <= (fight ? 1.05 : 0.25)) continue
      const next = offset(civilian, 0, -Math.min(gap, SIMULATION_STEP * (boarding ? 3.6 : 3.3)))
      if (this.#canStand(next, 0.23)) Object.assign(civilian, next)
    }
  }

  #combatAction(player: Player, payload: Record<string, unknown>) {
    const rules = this.map.combat
    if (!rules || player.vehicleId || player.sceneVersion !== payload.sceneVersion ||
        (player.interior !== null && this.#tables.get(player.interior)?.owner)) return
    if (payload.type === 'roll' && this.tick >= player.rolledAt + 0.8 * SIMULATION_HZ && player.intox <= 70 && player.energy >= 7) {
      player.energy -= 7
      player.rolledAt = this.tick
      player.rollUntil = this.tick + 0.34 * SIMULATION_HZ
      player.rollYaw = player.yaw
      player.attack = undefined
    } else if (payload.type === 'weapon') {
      const weapons = rules.weapons.filter(weapon => weapon === 'fists' || player.weapons.has(weapon) || (weapon === 'cue' && player.borrowedCue))
      const current = player.weapon
      player.weapon = weapons[(weapons.indexOf(current) + 1) % weapons.length]
      player.attack = undefined
    } else if (payload.type === 'pickupWeapon' && player.interior === null) {
      const drop = this.#reachableWeapon(player)
      if (!drop || drop.id !== payload.id) return
      this.#weaponDrops.delete(drop.id)
      player.weapons.add(drop.weapon)
      player.weapon = drop.weapon
    }
  }

  #reachableWeapon(player: Player) {
    return [...this.#weaponDrops.values()].filter(drop => distance(player, drop) < 1.65 && this.#clearLine(player, drop, 0.06))
      .sort((left, right) => distance(player, left) - distance(player, right))[0]
  }

  #clearLine(from: Point, to: Point, radius: number) {
    const steps = Math.max(1, Math.ceil(distance(from, to) / 0.28))
    for (let step = 1; step <= steps; step++) {
      const fraction = step / steps
      const point = { x: from.x + (to.x - from.x) * fraction, z: from.z + (to.z - from.z) * fraction }
      for (const wall of this.#colliders.near(point, radius)) if (circleContact(point, radius, wall)) return false
    }
    return true
  }

  #portalContext(): PortalContext {
    const time = this.tick / SIMULATION_HZ
    return {
      time, tick: this.tick, players: this.#players, clear: (point, radius) => this.#canStand(point, radius),
      damage: (id, amount) => {
        const player = this.#players.get(id)
        if (!player) return
        player.energy = Math.max(0, player.energy - amount)
        this.playerEvent([id], { kind: 'monster' })
        if (!player.energy) this.#resetAfterOutcome(id, player, 'wasted', 'Кузьма вырубился · −60 очков', 60)
      },
      kill: (id, guard, direction, driving) => {
        const player = this.#players.get(id)
        if (player) this.#award(player, 20)
        const { x, z, yaw, kind, id: guardId } = guard
        this.playerEvent(this.#streetAudience(guard, 110), {
          kind: 'critterDeath', critterKind: kind, critterDeath: { x, z, yaw, kind, id: guardId, time, direction, driving },
        })
      },
      wave: point => this.playerEvent(this.#streetAudience(point, 110), { kind: 'info', text: 'Подкрепление у портала!' }),
      capture: (portal, contributors) => {
        this.playerEvent(this.#streetAudience(this.map.portals[portal], 110), { kind: 'capture', capture: { portal, time } })
        for (const id of contributors) {
          const player = this.#players.get(id)
          if (!player) continue
          this.#award(player, 120 * Math.min(++player.combo, 5))
          this.playerEvent([id], { kind: 'info', text: `Портал захвачен · серия ×${player.combo}` })
        }
      },
    }
  }

  #award(player: Player, points: number) {
    player.score += points
    player.stats.best = Math.max(player.stats.best, player.score)
  }

  #talgatContext(time: number): TalgatContext {
    const height = (point: Point) => this.map.height(point.x, point.z)
    return {
      time, players: this.#players,
      clear: (point, radius) => this.#canStand(point, radius),
      visible: (from, to) => Math.abs(height(from) - height(to)) < 0.65 && this.#clearLine(from, to, 0.08),
      ableToDrink: id => {
        const player = this.#players.get(id)!
        return !player.blackedOut && !player.attack && !this.#freshInput(player).hit &&
          this.tick >= player.rollUntil && this.tick >= player.recoverUntil
      },
      begin: (id, point) => {
        const player = this.#players.get(id)!
        player.yaw = yawTo(player, point)
        this.#resetMotion(player)
      },
      damage: (id, point) => {
        const player = this.#players.get(id)!
        if (this.tick < player.rollUntil || this.tick < player.recoverUntil) return
        player.energy = Math.max(0, player.energy - 6)
        this.playerEvent(this.#streetAudience(point, 45), { kind: 'hit', impact: true, weapon: 'fists', position: point })
        if (!player.energy) this.#resetAfterOutcome(id, player, 'wasted', 'Кузьма вырубился · −60 очков', 60)
      },
      serve: id => {
        const player = this.#players.get(id)!
        player.stats.drinks++
        player.energy = 100
        player.intox = 100
        player.soberRate = 100 / 180
        player.blackedOut = true
        player.barReaction = undefined
        this.#resetMotion(player)
        this.playerEvent([id], { kind: 'drink', text: `${this.map.talgat!.name} угостил шампанским · Здоровье восстановлено, опьянение 100%` })
      },
      fansArrive: point => this.playerEvent(this.#streetAudience(point, 45), {
        kind: 'notice', text: 'Фанаты «Спартака» бегут на помощь Талгату!',
      }),
    }
  }

  #stepAttack(id: string, player: Player, context: PortalContext) {
    const rules = this.map.combat
    if (!rules || player.blackedOut || player.order || player.vehicleId || this.tick < player.recoverUntil ||
        this.tick < player.rollUntil || (player.interior !== null && this.#tables.get(player.interior)?.owner)) return
    const attack = player.attack
    if (attack && context.time >= attack.started + rules.attacks[attack.weapon].duration) player.attack = undefined
    if (!player.attack && context.time >= player.attackUntil && this.#freshInput(player).hit) {
      const weapon = player.weapon
      const rule = rules.attacks[weapon]
      player.attack = { weapon, started: context.time, next: context.time + rule.windup, strikes: weapon === 'rifle' ? rules.burst.count : 1 }
      player.attackSide *= -1
      player.attackUntil = context.time + rule.cooldown
    }
    const swing = player.attack
    if (!swing || !swing.strikes || context.time < swing.next) return
    swing.strikes--
    swing.next += rules.burst.interval
    const weapon = swing.weapon
    const params = rules.attacks[weapon]
    const armed = weapon === 'rifle' || weapon === 'pistol'
    const audience = player.interior === null ? this.#streetAudience(player, 80) : this.#barAudience(player.interior)
    if (armed) this.playerEvent(audience, { kind: 'gunshot', weapon, origin: { x: player.x, z: player.z } })
    if (player.interior !== null) {
      const index = player.interior
      const floor = this.map.interiorHeight(index, player)
      const guest = this.#guests[index]?.filter(guest => guest.hp && Math.abs(guest.floor - floor) < 0.82 &&
        distance(guest, player) < (armed ? 14 : weapon === 'cue' ? 2.32 : 1.75) &&
        Math.abs(angle(yawTo(player, guest) - player.yaw)) < (armed ? 0.32 : 1.15))
        .sort((a, b) => distance(a, player) - distance(b, player))[0]
      if (guest) {
        guest.hp = Math.max(0, guest.hp - params.damage)
        guest.hitAt = context.time
        guest.hitSide = player.attackSide
        guest.target = guest.hp ? id : undefined
        guest.fightAt = guest.hp ? guest.fightAt ?? context.time : undefined
        guest.counter = undefined
        guest.counterAt = context.time + 0.65
        let fight = player.barFight
        if (!fight || fight.index !== index || (fight.caller === undefined && context.time - fight.lastHitAt >= 4)) {
          fight = player.barFight = { index, lastHitAt: context.time, reported: false }
        }
        fight.lastHitAt = context.time
        if (!fight.reported && fight.caller === undefined) {
          const witnesses = this.#guests[index].filter(other => other !== guest && other.hp && !other.target &&
            other.id > 0 && other.callAt === undefined && Math.abs(guest.floor - other.floor) < 0.82 && distance(guest, other) < 11)
            .sort((left, right) => distance(guest, right) - distance(guest, left))
          if (witnesses.length >= 2) {
            const caller = witnesses[0]
            caller.callAt = context.time + 3.3
            fight.caller = caller.id
          }
        }
        if (!guest.hp) player.stats.people++
        if (!armed) player.energy = Math.max(0, player.energy - 2)
      }
      if (!armed) this.playerEvent(audience, { kind: 'hit', weapon, impact: Boolean(guest), position: { x: player.x, z: player.z } })
      return
    }
    const inReach = (target: Point, range: number, cone: number) => distance(player, target) < range &&
      Math.abs(angle(yawTo(player, target) - player.yaw)) < cone && this.#clearLine(player, target, 0.08)
    const guard = this.#portals.targets().filter(target => inReach(target, armed ? 14 : weapon === 'baton' ? 2.65 : 2.25, armed ? 0.32 : Math.PI + 1))
      .sort((left, right) => distance(player, left) - distance(player, right))[0]
    const patrol = [...this.#vehicles.values()].filter(car => car.officer?.hp && inReach(car.officer, armed ? 14 : 2.15, armed ? 0.32 : 1.07))
      .sort((left, right) => distance(player, left.officer!) - distance(player, right.officer!))[0]
    const officer = patrol?.officer
    const civilian = [...this.#civilians.values()].filter(npc => npc.hp && inReach(npc, armed ? 14 : 1.75, armed ? 0.32 : 1.07))
      .sort((left, right) => distance(left, player) - distance(right, player))[0]
    const height = this.map.height(player.x, player.z)
    const pedestrian = this.#pedestrians.targets().filter(npc =>
      inReach(npc, armed ? 14 : 1.75, armed ? 0.32 : 1.07) &&
      Math.abs(height - this.map.height(npc.x, npc.z)) < 0.8)
      .sort((left, right) => distance(left, player) - distance(right, player))[0]
    const nearer = (target: Point, other?: Point) => !other || distance(player, target) < distance(player, other)
    const talgat = this.#talgat?.targets(context.time).filter(npc =>
      inReach(npc, armed ? 14 : 1.75, armed ? 0.32 : 1.07) &&
      Math.abs(height - this.map.height(npc.x, npc.z)) < 0.65)
      .sort((left, right) => distance(left, player) - distance(right, player))[0]
    if (talgat && nearer(talgat, civilian) && nearer(talgat, officer) && nearer(talgat, guard) && nearer(talgat, pedestrian)) {
      const knockout = this.#talgat!.hit(talgat, params.damage, id, player, player.attackSide, this.#talgatContext(context.time))
      if (knockout) player.stats.people++
      if (!armed) player.energy = Math.max(0, player.energy - 2)
      this.playerEvent(audience, { kind: 'hit', weapon, knockout, impact: true, position: { x: talgat.x, z: talgat.z } })
      return
    }
    if (pedestrian && nearer(pedestrian, civilian) && nearer(pedestrian, officer) && nearer(pedestrian, guard)) {
      this.#pedestrians.hit(pedestrian, params.damage, id, player, context.time, (from, to) => this.#clearLine(from, to, 0.06))
      if (!pedestrian.hp) player.stats.people++
      if (!armed) player.energy = Math.max(0, player.energy - 2)
      this.playerEvent(audience, { kind: 'hit', weapon, impact: true, pedestrianId: pedestrian.id,
        position: { x: pedestrian.x, z: pedestrian.z } })
      return
    }
    if (civilian && (!officer || distance(player, civilian) < distance(player, officer)) &&
        (!guard || distance(player, civilian) < distance(player, guard))) {
      civilian.hp = Math.max(0, civilian.hp - params.damage)
      civilian.hurtAt = context.time
      civilian.nextPunch = context.time + 0.58
      if (!civilian.hp) player.stats.people++
      this.#reportViolation(player, 'streetFight', civilian)
    } else if (officer && (!guard || (armed && distance(player, officer) < distance(player, guard)))) {
      player.yaw = yawTo(player, officer)
      officer.hp = Math.max(0, officer.hp - params.damage)
      officer.attack = undefined
      officer.nextStrike = context.time + 0.65
      officer.staggerUntil = context.time + 0.65
      this.#reportViolation(player, 'officerAttack', officer)
      if (!officer.hp) this.#knockOutOfficer(player, officer)
    } else if (guard) {
      player.yaw = yawTo(player, guard)
      this.#portals.hit(id, guard, params.damage, player, false, context)
    } else if (armed) {
      const car = [...this.#vehicles.values()].find(candidate => inReach(candidate, 14, 0.16))
      if (car && car.damage.burningAt === undefined) {
        car.bulletHits++
        if (car.kind === 'police') this.#reportViolation(player, 'patrolShot', car)
        if (car.bulletHits >= 6) {
          car.damage.total = 100
          car.damage.burningAt = context.time
        }
      }
    }
    if (officer || guard || civilian) player.energy = Math.max(0, player.energy - params.energy)
    if (!armed) this.playerEvent(audience, { kind: 'hit', weapon, impact: Boolean(officer || guard || civilian), position: { x: player.x, z: player.z } })
  }

  #stepGuests(time: number) {
    for (const [id, player] of this.#players) {
      const fight = player.barFight
      if (fight?.caller === undefined) continue
      const caller = this.#guests[fight.index][fight.caller]
      if (!caller.hp || caller.callAt === undefined) {
        caller.callAt = undefined
        fight.caller = undefined
      } else if (time >= caller.callAt) {
        fight.caller = undefined
        fight.reported = true
        if (this.tick >= player.recoverUntil) {
          this.#reportViolation(player, 'streetFight', this.map.interiors[fight.index])
          this.playerEvent([id], { kind: 'notice', text: 'Посетитель вызвал полицию' })
        }
      }
    }
    for (const [index, guests] of this.#guests.entries()) {
      for (const guest of guests) {
        if (guest.callAt !== undefined && time >= guest.callAt + 1.55) guest.callAt = undefined
        const id = guest.target
        if (!guest.hp || !id) continue
        const player = this.#players.get(id)
        if (!player || player.interior !== index || distance(guest, player) > 6) {
          guest.target = undefined
          guest.fightAt = undefined
          guest.counter = undefined
          continue
        }
        const gap = distance(guest, player)
        const counter = guest.counter
        if (counter) {
          const elapsed = time - counter.startAt
          if (!counter.resolved && elapsed >= 0.13) {
            counter.resolved = true
            const hit = gap < 1.45 && Math.abs(guest.floor - this.map.interiorHeight(index, player)) < 0.6 &&
              Math.abs(angle(yawTo(guest, player) - guest.yaw)) <= 0.95 && this.tick >= player.rollUntil
            this.playerEvent(this.#barAudience(index), { kind: 'hit', weapon: 'fists', impact: hit })
            if (hit) {
              player.barCounterHit = { time, side: counter.side }
              player.energy = Math.max(0, player.energy - 7)
              if (!player.energy) this.#resetAfterOutcome(id, player, 'wasted', 'Кузьма вырубился · −60 очков', 60)
            }
          }
          if (elapsed >= 0.34) guest.counter = undefined
          continue
        }
        if ((guest.counterAt ?? Infinity) > time) continue
        guest.yaw = yawTo(guest, player)
        if (gap > 1.25) {
          const spot = offset(guest, 0, -SIMULATION_STEP * 2.58)
          if (clearInterior(this.map, index, guest, spot)) Object.assign(guest, spot, { floor: this.map.interiorHeight(index, spot) })
        } else {
          guest.counterAt = time + 1.15
          guest.counter = { startAt: time, side: guest.id % 2 ? 1 : -1, resolved: false }
        }
      }
    }
  }

  #streetAudience(point: Point, radius: number) {
    return [...this.#players].filter(([, player]) => player.interior === null && distance(player, point) < radius).map(([id]) => id)
  }

  #poolAction(id: string, player: Player, payload: Record<string, unknown>) {
    const index = player.interior
    if (index === null || index !== payload.index || player.sceneVersion !== payload.sceneVersion) return
    const table = this.#tables.get(index)
    if (!table) return
    if (payload.type === 'poolLeave') {
      table.release(id)
      return
    }
    if (nearbyPlace(this.map, player)?.type !== 'pool') return
    if (payload.type === 'poolStart') {
      const guest = this.#guests[index]?.find(guest => guest.poolPlayer?.name === payload.opponent)
      if (guest?.poolPlayer && !table.continuing(guest.poolPlayer.name) &&
          (!guest.hp || guest.target || guest.callAt !== undefined)) return
      const name = this.map.talgat?.name
      if (index === 1 && name && payload.opponent === name && !table.continuing(name) &&
          (!player.talgatPoolVisit || !this.#talgat?.available)) return
      if (table.claim(id, payload.opponent)) {
        this.#returnCue(player)
        this.#resetMotion(player)
      }
    } else if (payload.type === 'poolShoot') table.shoot(id, payload, this.#poolSound(index))
    else if (payload.type === 'cue' && !table.owner) {
      if (player.borrowedCue) this.#returnCue(player)
      else if (![...this.#players.values()].some(other => other.interior === index && other.borrowedCue)) {
        player.previousWeapon = player.weapon
        player.borrowedCue = true
        player.weapon = 'cue'
      }
    }
  }

  #returnCue(player: Player) {
    if (player.weapon === 'cue') player.weapon = player.previousWeapon ?? 'fists'
    player.borrowedCue = false
    player.previousWeapon = undefined
  }

  #poolSound(index: number) {
    const audience = this.#barAudience(index)
    return (sound: string, force: number) => this.playerEvent(audience, { kind: 'pool-sound', index, sound, force })
  }

  #barAudience(index: number) {
    return [...this.#players].filter(([, player]) => player.interior === index).map(([id]) => id)
  }

  #canLaugh(index: number, guest: BarGuest) {
    return guest.id > 0 && guest.hp > 0 && !guest.target && guest.callAt === undefined &&
      Math.abs(guest.floor - this.map.interiors[index].counterHeight) < 0.82
  }

  #stepBarLaughter(time: number) {
    const rules = this.map.barReactions
    if (!rules) return
    for (const [index, scene] of this.#barLaughter) {
      const speaker = this.#players.get(scene.playerId)
      const guests = this.#guests[index].filter(guest => this.#canLaugh(index, guest))
      const elapsed = time - scene.startedAt
      const reaction = speaker?.barReaction
      const hushAt = scene.startedAt + rules.hushStart
      const followsScene = (reaction?.key === 'beer' && reaction.startedAt === scene.startedAt) ||
        (reaction?.key === 'hush' && reaction.startedAt === hushAt)
      if (!speaker || speaker.interior !== index || speaker.blackedOut || !guests.length ||
          elapsed >= rules.hushStart + rules.hushEnds || (!followsScene && elapsed >= rules.laughEnds)) {
        if (speaker && reaction?.key === 'hush') speaker.barReaction = undefined
        this.#barLaughter.delete(index)
        continue
      }
      if (!scene.played && elapsed >= rules.laughDelay) {
        scene.played = true
        this.playerEvent(this.#barAudience(index), { kind: 'barLaugh', index, startedAt: scene.startedAt })
      }
      if (reaction?.key === 'beer' && followsScene && time >= hushAt) {
        const guest = guests.sort((left, right) => Number(right.z > speaker.z) - Number(left.z > speaker.z) ||
          distance(speaker, left) - distance(speaker, right))[0]
        speaker.barReaction = {
          key: 'hush', startedAt: hushAt,
          guest: guest.id, turn: angle(yawTo(speaker, guest) - speaker.yaw),
        }
      } else if (reaction?.key === 'hush' && followsScene) {
        if (!guests.some(guest => guest.id === reaction.guest)) {
          speaker.barReaction = undefined
          continue
        }
        const cue = rules.cues[scene.nextLine]
        if (cue && time - reaction.startedAt >= cue.at) {
          scene.nextLine++
          this.playerEvent(this.#barAudience(index), cue)
        }
      }
    }
  }

  #visit(id: string, player: Player, payload: Record<string, unknown>) {
    if (player.vehicleId || player.sceneVersion !== payload.sceneVersion) return
    const action = this.#interaction(player)
    if (!action || action.type !== payload.type || action.index !== payload.index) return
    const { index, type } = action
    if (type === 'order') {
      const bar = this.map.interiors[index]
      const key = bar.items.find(item => item === payload.key)
      const request = payload.request
      if (!key || typeof request !== 'number' || !Number.isSafeInteger(request) || request <= player.orderRequest) return
      player.orderRequest = request
      this.#resetMotion(player)
      player.barReaction = undefined
      player.yaw = 0
      player.order = { key, startedAt: this.tick / SIMULATION_HZ, nextSound: 0 }
      return
    }
    if (type === 'bar') {
      if (index === 1) player.talgatPoolVisit = !player.talgatPoolVisit
      this.#relocate(player, { ...this.map.interiors[index].entry, yaw: 0 }, index)
      return
    }
    if (type === 'leaveBar') {
      const door = this.map.interiors[index]
      const spot = this.#outdoorLanding(door, index === 0 ? [2.15, 1.65, 1.15] : [1.35, 2.2, 3.35], [0, -0.8, 0.8, -1.55, 1.55])
      if (spot) {
        this.#tables.get(index)?.release(id)
        this.#returnCue(player)
        this.#relocate(player, spot, null)
      }
      else this.playerEvent([id], { kind: 'notice', text: 'Проход у двери перекрыт' })
      return
    }
    if (type === 'metro') {
      const stop = this.map.metro[1 - index]
      const spot = this.#outdoorLanding(stop, [1.8, 2.6, 3.3], [0, 1, -1, 1.7, -1.7], point =>
        ![...this.#vehicles.values()].some(car => car.officer?.hp && distance(car.officer, point) < 1.2))
      if (!spot) {
        this.playerEvent([id], { kind: 'notice', text: 'Выход занят · попробуй ещё раз' })
        return
      }
      this.#relocate(player, spot, null)
      let reinforced = false
      if (player.wanted) {
        player.chaseCenter = spot
        player.lastKnown = spot
        player.lastSeen = this.tick
        player.sawSuspect = true
        player.searchTime = 0
        player.arrestTicks = 0
        if (player.wanted >= 3) reinforced = this.#respondAtStation(id, player.wanted, spot)
      }
      this.playerEvent([id], { kind: 'info', text: `Метро · ${stop.name}${reinforced ? ' · полиция у выхода!' : ''}` })
    }
  }

  #interaction(player: Player) {
    const action = nearbyPlace(this.map, player)
    if (action?.type === 'order' && this.#guests[action.index]?.[0].hp === 0) return
    if (this.tick < player.rollUntil || this.tick < player.recoverUntil) return
    return action
  }

  #outdoorLanding(door: Pose, depths: number[], sides: number[], available = (_point: Point) => true) {
    for (const depth of depths) {
      for (const side of sides) {
        const spot = offset(door, side, depth)
        if (this.#canStand(spot, 0.43) && available(spot)) return { ...spot, yaw: angle(door.yaw + Math.PI) }
      }
    }
  }

  #resetMotion(player: Player) {
    player.input = { ...IDLE, yaw: player.yaw }
    player.lastInput = -Infinity
    player.velocity = { ...ORIGIN }
    player.impulse = { ...ORIGIN }
  }

  #relocate(player: Player, pose: Pose, interior: number | null) {
    Object.assign(player, pose, { interior })
    this.#resetMotion(player)
    player.seatTransition = undefined
    player.barReaction = undefined
    player.barCounterHit = undefined
    player.sceneVersion++
  }

  #stepOrder(id: string, player: Player) {
    const order = player.order
    if (!order) return
    const elapsed = this.tick / SIMULATION_HZ - order.startedAt + 1e-9
    const { key } = order
    const item = this.map.menu[key]
    const sounds = this.map.orderSounds[key]
    const audience = [...this.#players].filter(([, guest]) => guest.interior === player.interior).map(([id]) => id)
    for (let cue = sounds[order.nextSound]; cue && elapsed >= item.duration * cue[0]; cue = sounds[++order.nextSound]) {
      this.playerEvent(audience, { kind: cue[1], position: { x: player.x, z: player.z } })
    }
    if (elapsed < item.duration) return
    player.order = undefined
    const time = this.tick / SIMULATION_HZ
    if (key === 'beer' || key === 'khinkali') player.barReaction = { key, startedAt: time }
    const index = player.interior
    if (key === 'beer' && index !== null && this.map.barReactions && !this.#barLaughter.has(index) &&
        this.#guests[index]?.some(guest => this.#canLaugh(index, guest))) {
      this.#barLaughter.set(index, { playerId: id, startedAt: time, played: false, nextLine: 0 })
    }
    player.energy = Math.min(100, player.energy + item.energy)
    let text = `${item.name} · +${item.energy} энергии`
    if (item.intox > 0) {
      player.stats.drinks++
      player.intox = Math.min(100, player.intox + item.intox)
      player.soberRate = player.intox / (player.intox <= 22 ? 150 : 180)
      if (Math.ceil(player.intox) === 100) player.blackedOut = true
    } else player.stats.meals++
    if (player.interior === 3 && (key === 'beer' || key === 'fish')) player.poddonOrders.add(key)
    if (key === 'pho') {
      player.intox = player.soberRate = 0
      player.blackedOut = false
      text = 'Фо бо · полные силы и ясная голова'
      if (!player.cucumber && player.interior === 4 && player.poddonOrders.size === 2) {
        player.cucumber = true
        player.score += 500
        player.stats.best = Math.max(player.stats.best, player.score)
        text = 'Достижение «Как огурчик» · +500 очков'
      }
    }
    this.playerEvent([id], { kind: 'info', text, toastSeconds: 5 })
  }

  #seatReachable(player: Point, car: Vehicle) {
    const length = distance(player, car)
    for (let along = 0.35; along < length; along += 0.35) {
      const t = along / length
      const point = { x: player.x + (car.x - player.x) * t, z: player.z + (car.z - player.z) * t }
      for (const box of this.#colliders.near(point, 0.15)) {
        if (circleContact(point, 0.15, box)) return false
      }
    }
    return true
  }

  #canStand(point: Point, radius = FOOT_RADIUS, ignored?: Vehicle) {
    for (const box of this.#colliders.near(point, radius)) if (circleContact(point, radius, box)) return false
    for (const car of this.#vehicles.values()) if (car !== ignored && circleContact(point, radius, car)) return false
    return true
  }

  #release(id: string, player: Player) {
    const car = this.#vehicles.get(player.vehicleId)
    if (car && player.seat && car[player.seat] === id) car[player.seat] = ''
    player.vehicleId = ''
    player.seat = ''
    player.seatTransition = undefined
    player.input = { ...IDLE, yaw: player.yaw }
    player.lastInput = -Infinity
    player.speedingTicks = 0
    player.compliantTicks = 0
    player.speedingReported = false
    player.lastSignal = -1
  }

  #freshInput(player: Player) {
    return this.tick - player.lastInput <= INPUT_TIMEOUT ? player.input : IDLE
  }

  step() {
    this.tick += 1
    this.#dispatchPolice()
    for (const [index, table] of this.#tables) {
      if (table.revision) table.step(SIMULATION_STEP, this.tick / SIMULATION_HZ, this.#poolSound(index))
    }
    for (const car of this.#vehicles.values()) {
      const driver = this.#players.get(car.driver)
      let input = driver ? this.#freshInput(driver) : IDLE
      if (car.route && !car.claimed && !car.officer) input = this.#autopilot(car)
      if ((!driver && (!car.route || car.claimed || car.officer)) || car.damage.burningAt !== undefined) input = { ...IDLE, brake: true }
      const previous = driver ? { x: car.x, z: car.z } : undefined
      this.#drive(car, input)
      if (driver && previous) {
        driver.stats.driven += distance(previous, car)
        this.#checkDriving(driver, car, previous)
        if (Math.abs(car.speed) > 2) this.#runIntoFootActors(driver, car, previous)
      }
    }
    this.#resolveVehicles()
    this.#stepVehicleDamage()
    const combat = this.#portalContext()
    this.#portals.step(SIMULATION_STEP, combat)
    this.#pedestrians.step(SIMULATION_STEP, {
      time: combat.time, players: this.#players,
      canMove: (from, to) => this.#canStand(to, 0.24) && ![...this.#players.values()].some(player =>
        player.interior === null && !player.vehicleId && distance(player, to) < 0.88 && distance(player, to) <= distance(player, from)),
      clearLine: (from, to) => this.#clearLine(from, to, 0.06),
      report: (id, point) => {
        const player = this.#players.get(id)
        if (!player) return
        this.#reportViolation(player, 'streetFight', point)
        this.playerEvent([id], { kind: 'notice', text: 'Свидетель вызвал полицию' })
      },
      damage: (id, from) => {
        const player = this.#players.get(id)
        if (!player || this.tick < player.rollUntil || this.tick < player.recoverUntil) return
        player.energy = Math.max(0, player.energy - 6)
        this.playerEvent(this.#streetAudience(from, 45), { kind: 'hit', impact: true, weapon: 'fists', position: from })
        if (!player.energy) this.#resetAfterOutcome(id, player, 'wasted', 'Кузьма вырубился · −60 очков', 60)
      },
    })
    this.#stepCivilians(combat.time)
    this.#stepGuests(combat.time)
    this.#talgat?.step(SIMULATION_STEP, this.#talgatContext(combat.time))
    for (const [id, player] of this.#players) {
      soberUp(player, this.map.blackoutRecovery, SIMULATION_STEP)
      player.energy = Math.min(100, player.energy + SIMULATION_STEP * (!player.vehicleId && Math.hypot(player.velocity.x, player.velocity.z) < 0.38 ? 1.2 : 0.34))
      const car = this.#vehicles.get(player.vehicleId)
      if (car) {
        this.#placePassenger(player, car)
        if (car.driver === id && Math.abs(car.speed) > 2.45) {
          for (const guard of this.#portals.targets()) {
            if (circleContact(guard, 0.59, car)) this.#portals.hit(id, guard, guard.hp, car, true, combat)
          }
        }
      }
      else if (player.order) this.#stepOrder(id, player)
      else if (!player.blackedOut && this.tick >= player.recoverUntil && this.#talgat?.visitor !== id &&
          (player.interior === null || this.#tables.get(player.interior)?.owner !== id)) {
        const before = { x: player.x, z: player.z }
        this.#walk(id, player)
        if (player.interior === null) this.#resolvePedestrian(id, player)
        player.stats.walked += distance(before, player)
        this.#stepAttack(id, player, combat)
      }
    }
    this.#stepBarLaughter(combat.time)
  }

  #knockOutOfficer(player: Player, officer: Officer) {
    officer.hp = 0
    officer.attack = undefined
    officer.diedAt = this.tick / SIMULATION_HZ
    player.stats.people++
    const drop = this.#dropId++
    this.#weaponDrops.set(drop, { x: officer.x, z: officer.z, yaw: officer.yaw, id: drop, weapon: officer.weapon })
  }

  #runIntoFootActors(driver: Player, car: Vehicle, previous: Point) {
    const travel = distance(previous, car)
    if (travel < 0.02 || travel > 6) return
    const forward = velocityAt(car.yaw, 1)
    const size = Math.hypot(car.w, car.d) / 2 + 0.31 + travel
    const height = this.map.height(car.x, car.z)
    const direction = { x: (car.x - previous.x) / travel, z: (car.z - previous.z) / travel }
    const hits = (npc: Point) => {
      if (distance(npc, car) > size || Math.abs(this.map.height(npc.x, npc.z) - height) > 0.8) return false
      const fraction = clamp(dot({ x: npc.x - previous.x, z: npc.z - previous.z }, direction), 0, travel)
      const center = { x: previous.x + direction.x * fraction, z: previous.z + direction.z * fraction }
      const difference = { x: npc.x - center.x, z: npc.z - center.z }
      return Math.abs(dot(difference, forward)) <= car.d / 2 + 0.06 &&
        Math.abs(dot(difference, { x: forward.z, z: -forward.x })) <= car.w / 2 + 0.24 && this.#clearLine(center, npc, 0.06)
    }
    for (const npc of this.#pedestrians.targets()) {
      if (!hits(npc)) continue
      this.#pedestrians.knockDown(npc, this.tick / SIMULATION_HZ)
      driver.stats.people++
      this.#reportViolation(driver, 'pedestrianHit', npc)
      this.effect({ kind: 'collision', x: npc.x, z: npc.z, vehicles: [car.id], pedestrianId: npc.id })
    }
    for (const patrol of this.#vehicles.values()) {
      const officer = patrol.officer
      if (!officer?.hp || this.tick / SIMULATION_HZ - officer.startedAt < 0.68 || !hits(officer)) continue
      this.#knockOutOfficer(driver, officer)
      this.#reportViolation(driver, 'officerHit', officer)
      this.effect({ kind: 'collision', x: officer.x, z: officer.z, vehicles: [car.id], officerId: officer.id })
    }
  }

  #drive(car: Vehicle, input: Input) {
    const tuning = MODELS[car.model]
    const thrust = tuning.engine * (car.model === 'moped' ? 2 : 4) / tuning.mass
    const vx = car.velocity.x
    const vz = car.velocity.z
    const forward = velocityAt(car.yaw, 1)
    const speed = dot(car.velocity, forward)
    const steeringLimit = Math.min(tuning.steer, Math.atan2(car.axle * tuning.grip, Math.max(speed * speed, 8)))
    car.wheel = blend(car.wheel, -input.steer * steeringLimit, 9.6)
    car.yaw = angle(car.yaw + Math.tan(car.wheel) * speed / car.axle * SIMULATION_STEP)
    const newForward = velocityAt(car.yaw, 1)
    const opposing = Math.abs(speed) > 0.3 && speed * input.throttle < 0
    const brake = input.brake || opposing
    const throttle = brake ? 0 : input.throttle
    const drag = brake ? tuning.brake : throttle === 0 ? Math.abs(speed) > 0.5 ? 0.85 + Math.abs(speed) * 0.032 : 3.8 : 0.14
    const driving = throttle >= 0
      ? thrust * throttle * clamp((tuning.limit - speed) / 8, 0, 1)
      : thrust * 0.46 * throttle * clamp((8.5 + speed) / 4, 0, 1)
    const speedAfter = Math.sign(speed) * Math.max(0, Math.abs(speed) - drag * SIMULATION_STEP) + driving * SIMULATION_STEP
    const sideDecay = Math.exp(-SIMULATION_STEP * (car.collisionAt + 12 > this.tick ? 4.5 : 12))
    car.velocity.x = newForward.x * speedAfter + (vx - forward.x * speed) * sideDecay
    car.velocity.z = newForward.z * speedAfter + (vz - forward.z * speed) * sideDecay
    car.x += car.velocity.x * SIMULATION_STEP
    car.z += car.velocity.z * SIMULATION_STEP
    car.speed = dot(car.velocity, newForward)
    car.throttle = throttle
    car.brake = brake
  }

  #checkDriving(player: Player, car: Vehicle, previous: Point) {
    const onRoad = this.map.isOnRoad(car)
    if (onRoad && car.speed > 18) {
      player.speedingTicks += 1
      player.compliantTicks = 0
      if (!player.speedingReported && player.speedingTicks >= 2 * SIMULATION_HZ) {
        this.#reportViolation(player, 'speeding', car)
        player.speedingReported = true
      }
    } else {
      player.speedingTicks = 0
      if (!onRoad || car.speed < 17) player.compliantTicks += 1
      else player.compliantTicks = 0
      if (player.compliantTicks >= 1.5 * SIMULATION_HZ) player.speedingReported = false
    }

    const signalIndex = this.map.signals.findIndex(signal => distance(signal, car) < 8.5)
    if (signalIndex < 0) player.lastSignal = -1
    if (!onRoad || signalIndex < 0 || signalIndex === player.lastSignal || car.speed <= 2) return
    const signal = this.map.signals[signalIndex]
    if (distance(signal, previous) < 7.3 || distance(signal, car) >= 7.3) return
    player.lastSignal = signalIndex
    const vertical = Math.abs(car.z - previous.z) > Math.abs(car.x - previous.x)
    if (this.map.redSignal(this.tick / SIMULATION_HZ, signalIndex, vertical)) this.#reportViolation(player, 'redLight', car)
  }

  #reportViolation(player: Player, violation: Violation, position: Point) {
    const { levels, violations } = this.map.police
    const rule = violations[violation]
    const time = this.tick / SIMULATION_HZ
    if (time - (player.offenses[violation] ?? -Infinity) < rule.cooldown) return
    player.offenses[violation] = time
    const previous = player.wanted
    const max = levels.length - 1
    const floor = raisesLevel.has(violation) ? levels[Math.min(previous + 1, max)].heat : 0
    player.heat = clamp(player.heat + rule.points, floor, levels[max].heat)
    player.heatDecayAt = this.tick + SIMULATION_HZ * 12
    while (player.wanted < max && player.heat >= levels[player.wanted + 1].heat) player.wanted++
    if (!player.wanted) return
    if (!previous) player.chaseCenter = { x: position.x, z: position.z }
    player.lastSeen = this.tick
    player.lastKnown = { x: position.x, z: position.z }
    player.searchTime = 0
    if (player.wanted > previous) player.nextDispatch = 0
  }

  #walk(id: string, player: Player) {
    const input = this.#freshInput(player)
    const strength = Math.hypot(input.moveX, input.moveZ)
    const reaction = player.barReaction
    const laughter = player.interior === null ? undefined : this.#barLaughter.get(player.interior)
    if (reaction && (strength > 0.06 || input.hit || this.tick < player.rollUntil ||
        (reaction.key !== 'hush' && !(reaction.key === 'beer' && laughter?.playerId === id && laughter.startedAt === reaction.startedAt) &&
          this.tick / SIMULATION_HZ - reaction.startedAt >= (this.map.barReactions?.reactions[reaction.key] ?? 2.47)))) {
      player.barReaction = undefined
    }
    const normalizer = Math.max(1, strength)
    const imbalance = Math.min(1, player.intox / 90)
    const crawling = Math.ceil(player.intox) >= 90
    const time = this.tick / SIMULATION_HZ
    const sway = imbalance ** 1.5 * (0.74 * Math.sin(3.2 * time) + 0.26 * Math.sin(5.1 * time))
    const desired = offset({ ...ORIGIN, yaw: input.yaw + sway * (crawling ? 0.21 : 0.44) }, input.moveX / normalizer, -input.moveZ / normalizer)
    const speed = crawling ? 0.55 + 0.015 * (100 - player.intox)
      : (player.interior === null ? RUN_SPEED : 2.68) * (1 - 0.28 * imbalance - 0.47 * imbalance ** 2)
    const rate = strength > 0.06 ? 8.4 - 5.3 * imbalance : 12.1 - 5 * imbalance
    player.velocity.x = blend(player.velocity.x, desired.x * speed, rate)
    player.velocity.z = blend(player.velocity.z, desired.z * speed, rate)
    if (Math.hypot(desired.x, desired.z) > 0.1) {
      const turn = angle(yawTo(ORIGIN, desired) - player.yaw)
      const limit = (crawling ? 3 : 13 - 9 * imbalance) * SIMULATION_STEP
      player.yaw = angle(player.yaw + clamp(turn, -limit, limit))
    }
    if (this.tick < player.rollUntil) {
      const remaining = (player.rollUntil - this.tick) / (0.34 * SIMULATION_HZ)
      player.velocity = velocityAt(player.rollYaw, (4.1 + Math.sin(remaining * Math.PI) * 2.8) * (1 - 0.66 * imbalance))
    }
    const dx = (player.velocity.x + player.impulse.x) * SIMULATION_STEP
    const dz = (player.velocity.z + player.impulse.z) * SIMULATION_STEP
    if (player.interior === null) {
      player.x += dx
      player.z += dz
    } else if (clearInterior(this.map, player.interior, player, { x: player.x + dx, z: player.z + dz })) {
      player.x += dx
      player.z += dz
    } else if (clearInterior(this.map, player.interior, player, { x: player.x + dx, z: player.z })) {
      player.x += dx
    } else if (clearInterior(this.map, player.interior, player, { x: player.x, z: player.z + dz })) {
      player.z += dz
    }
    player.impulse.x = blend(player.impulse.x, 0, 5)
    player.impulse.z = blend(player.impulse.z, 0, 5)
  }

  #resolveVehicles() {
    const cars = [...this.#vehicles.values()]
    for (let iteration = 0; iteration < 3; iteration += 1) {
      for (const [index, car] of cars.entries()) {
        for (const wall of this.#colliders.near(car, car.d / 2 + 1)) {
          const contact = boxContact(car, wall)
          if (contact) this.#resolvePair(car, contact)
        }
        for (let next = index + 1; next < cars.length; next += 1) {
          const other = cars[next]
          const contact = boxContact(car, other)
          if (contact) this.#resolvePair(car, contact, other)
        }
      }
    }
    for (const car of cars) car.speed = dot(car.velocity, velocityAt(car.yaw, 1))
  }

  #resolvePair(car: Vehicle, contact: Contact, other?: Vehicle) {
    const { normal, depth } = contact
    const invMass = 1 / car.mass
    const otherMass = other ? 1 / other.mass : 0
    const total = invMass + otherMass
    const displacement = (depth + 0.001) * invMass / total
    car.x += normal.x * displacement
    car.z += normal.z * displacement
    if (other) {
      const otherDisplacement = (depth + 0.001) * otherMass / total
      other.x -= normal.x * otherDisplacement
      other.z -= normal.z * otherDisplacement
    }
    const approach = dot(car.velocity, normal) - (other ? dot(other.velocity, normal) : 0)
    if (approach >= 0) return
    if (!other) car.wallContactAt = this.tick
    const impulse = -approach * (other ? 1.14 : 1.02) / total
    car.velocity.x += normal.x * impulse * invMass
    car.velocity.z += normal.z * impulse * invMass
    if (other) {
      other.velocity.x -= normal.x * impulse * otherMass
      other.velocity.z -= normal.z * impulse * otherMass
    }
    if (-approach > 1.0 && car.collisionAt + 24 <= this.tick) {
      car.collisionAt = this.tick
      if (other) other.collisionAt = this.tick
      this.effect({
        kind: 'collision', x: car.x, z: car.z,
        vehicles: other ? [car.id, other.id] : [car.id], obstacle: other ? undefined : 'wall',
      })
      this.#damageCar(car, -approach * (other ? otherMass / total : 1), normal)
      if (car.courier && -approach >= 5.5) this.#spillFood(car)
      if (other) {
        this.#damageCar(other, -approach * invMass / total, { x: -normal.x, z: -normal.z })
        if (other.courier && -approach >= 5.5) this.#spillFood(other)
        if (other.kind === 'police' && car.driver) {
          const driver = this.#players.get(car.driver)
          if (driver && -approach >= 3) this.#reportViolation(driver, 'patrolRam', car)
        }
        if (car.kind === 'police' && other.driver) {
          const driver = this.#players.get(other.driver)
          if (driver && -approach >= 3) this.#reportViolation(driver, 'patrolRam', other)
        }
      }
    }
  }

  #damageCar(car: Vehicle, impact: number, normal: Point) {
    if (impact < 2.75 || car.damage.burningAt !== undefined) return
    const forward = velocityAt(car.yaw, 1)
    const along = dot(normal, forward)
    const across = dot(normal, offset({ ...ORIGIN, yaw: car.yaw }, 1, 0))
    const side: BodySide = Math.abs(along) >= Math.abs(across) ? along < 0 ? 'front' : 'rear' : across < 0 ? 'right' : 'left'
    const damage = impact >= 8 && Math.abs(car.speed) >= 25 ? 100 : clamp((impact - 1.9) * 3.2, 3, 100)
    const state = car.damage
    state.total = Math.min(100, state.total + damage)
    state.dents[side] = Math.min(85, state.dents[side] + damage * (side === 'left' || side === 'right' ? 1 : 0.85))
    if (state.dents[side] >= 41) {
      state.wheels |= { front: 3, rear: 12, left: 5, right: 10 }[side]
      if (side === 'left' || side === 'right') state.doors |= side === 'left' ? 1 : 2
    }
    if (state.total === 100) {
      state.burningAt = this.tick / SIMULATION_HZ
      this.playerEvent([car.driver, car.passenger], { kind: 'notice', text: 'Машина горит! Выбирайся!' })
    }
  }

  #stepVehicleDamage() {
    const time = this.tick / SIMULATION_HZ
    for (const car of this.#vehicles.values()) {
      const damage = car.damage
      if (damage.burningAt === undefined) continue
      if (damage.explodedAt === undefined && time >= damage.burningAt + 6) {
        damage.explodedAt = time
        damage.wheels = 15
        damage.doors = 3
        const origin = { x: car.x, z: car.z }
        this.playerEvent(this.#streetAudience(car, 85), { kind: 'vehicleExplosion', origin })
        for (const id of [car.driver, car.passenger]) {
          const player = this.#players.get(id)
          if (player) player.energy = 0
        }
      }
      if (damage.explodedAt === undefined || time < damage.explodedAt + 1.25) continue
      for (const id of [car.driver, car.passenger]) {
        const player = this.#players.get(id)
        if (player) this.#resetAfterOutcome(id, player, 'wasted', 'Кузьма погиб при взрыве машины · −60 очков', 60)
      }
      if (time >= damage.explodedAt + 15 && this.#canStand(car.startPose, 1.1, car)) {
        Object.assign(car, car.startPose, { damage: newDamage(), speed: 0, velocity: { ...ORIGIN }, bulletHits: 0 })
      }
    }
  }

  #resetAfterOutcome(id: string, player: Player, kind: 'busted' | 'wasted', text: string, penalty: number) {
    this.#talgat?.leave(id)
    player.barFight = undefined
    this.#release(id, player)
    if (player.interior !== null) this.#tables.get(player.interior)?.release(id)
    const spawn = this.#outdoorLanding(this.#spawn, [0, 1.5, 3], [0, 1.5, -1.5]) ?? this.#spawn
    this.#relocate(player, { ...spawn, yaw: this.#spawn.yaw }, null)
    this.#endPursuit(id, player)
    player.score = Math.max(0, player.score - penalty)
    player.combo = 0
    player.attack = undefined
    player.rollUntil = 0
    player.energy = kind === 'wasted' ? 65 : 100
    player.recoverUntil = this.tick + 3 * SIMULATION_HZ
    player.borrowedCue = false
    this.playerEvent([id], { kind, text })
  }

  #resolvePedestrian(id: string, player: Player) {
    for (const car of this.#vehicles.values()) {
      const contact = circleContact(player, FOOT_RADIUS, car)
      if (!contact) continue
      this.#pushFoot(player, contact)
      const speed = dot(car.velocity, contact.normal)
      if (speed > 1.15 && car.collisionAt + 16 <= this.tick) {
        player.impulse.x += contact.normal.x * Math.min(speed, 5.5)
        player.impulse.z += contact.normal.z * Math.min(speed, 5.5)
        car.collisionAt = this.tick
        this.effect({ kind: 'collision', x: player.x, z: player.z, vehicles: [car.id], playerId: id })
        if (car.driver && speed >= 2.45) {
          const driver = this.#players.get(car.driver)
          if (driver) {
            driver.stats.people++
            this.#reportViolation(driver, 'pedestrianHit', player)
          }
        }
      }
    }
    for (let iteration = 0; iteration < 3; iteration += 1) {
      for (const wall of this.#colliders.near(player, FOOT_RADIUS)) {
        const contact = circleContact(player, FOOT_RADIUS, wall)
        if (contact) this.#pushFoot(player, contact)
      }
    }
  }

  #pushFoot(player: Player, { normal, depth }: Contact) {
    player.x += normal.x * (depth + 0.001)
    player.z += normal.z * (depth + 0.001)
    for (const velocity of [player.velocity, player.impulse]) {
      const impact = dot(velocity, normal)
      if (impact < 0) {
        velocity.x -= normal.x * impact
        velocity.z -= normal.z * impact
      }
    }
  }

  #placePassenger(player: Player, car: Vehicle) {
    const seatOffset = car.kind !== 'tesla' ? 0 : player.seat === 'driver' ? -0.43 : 0.43
    Object.assign(player, offset(car, seatOffset, -0.35), { yaw: car.yaw })
  }

  #dispatchPolice() {
    const { levels } = this.map.police
    const patrols = [...this.#vehicles.values()].filter(car => car.kind === 'police' && !car.claimed)
    for (const car of patrols) if (!car.target && car.officer) this.#retireOfficer(car, car.officer)
    for (const [id, player] of this.#players) {
      if (!player.wanted) {
        if (this.tick >= player.heatDecayAt) player.heat = Math.max(0, player.heat - 0.35 * SIMULATION_STEP)
        continue
      }
      const max = levels.length - 1
      const level = levels[player.wanted]
      const unit = player.wanted === max ? 'swat' : 'patrol'
      const assigned = []
      for (const car of patrols) {
        if (car.target !== id) continue
        if (car.unit !== unit || car.damage.explodedAt !== undefined) this.#clearTarget(car)
        else if (car.officer?.hp !== 0) {
          const officer = car.officer
          const onFoot = officer && this.tick / SIMULATION_HZ - officer.startedAt >= 0.68
          assigned.push({ car, seen: this.#seesPlayer(onFoot ? officer : car, player, onFoot ? 26 : PATROL_VIEW_DISTANCE) })
        }
      }
      const seen = assigned.some(patrol => patrol.seen)
      if (seen) {
        player.lastSeen = this.tick
        player.lastKnown = { x: player.x, z: player.z }
        player.sawSuspect = true
        player.searchTime = 0
      } else if (player.interior !== null || player.sawSuspect || distance(player, player.lastKnown) > 8 ||
        assigned.some(({ car }) => distance(car.officer ?? car, player.lastKnown) < 12)) {
        player.searchTime += SIMULATION_STEP
      }
      const escaped = player.interior === null && distance(player, player.chaseCenter) > level.radius
      if (escaped || player.searchTime >= level.searchSeconds + SEARCH_GRACE) {
        this.#endPursuit(id, player)
        player.stats.escapes++
        this.#award(player, 75)
        const text = escaped ? (unit === 'swat' ? 'Спецназ отстал' : 'Патруль отстал') : 'Полиция прекратила поиски'
        this.playerEvent([id], { kind: 'info', text: `${text} · +75 очков` })
        continue
      }
      let arrest = false
      for (const { car, seen } of assigned) {
        arrest = this.#stepOfficer(id, car, player, seen) || arrest
        if (!player.wanted) break
      }
      if (!player.wanted) continue
      player.arrestTicks = arrest ? player.arrestTicks + 1 : 0
      if (player.arrestTicks >= 7 * SIMULATION_HZ) {
        this.#resetAfterOutcome(id, player, 'busted', 'Кузьму поймали · штраф 100 очков', 100)
        continue
      }
      if (assigned.length >= player.wanted || this.tick < player.nextDispatch) continue
      player.nextDispatch = this.tick + SIMULATION_HZ / 2
      const spare = patrols.filter(car => car.unit === unit && !car.target && car.officer?.hp !== 0 && car.damage.burningAt === undefined)
        .sort((a, b) => distance(a, player.lastKnown) - distance(b, player.lastKnown))[0]
      const reserve = spare ?? this.#reinforcement(unit, player.lastKnown)
      if (reserve) {
        reserve.target = id
        reserve.planAt = 0
        if (reserve.officer) reserve.officer.returningAt = undefined
      }
    }
  }

  #retireOfficer(car: Vehicle, officer: Officer) {
    const time = this.tick / SIMULATION_HZ
    const returningAt = officer.returningAt ??= time
    const door = offset(car, officer.side * (car.w / 2 + 0.72), -0.35)
    const gap = distance(officer, door)
    if (car.damage.explodedAt !== undefined || time - returningAt >= 12 || (officer.hp ? gap < 0.35 : time - (officer.diedAt ?? time) >= 3)) {
      car.officer = undefined
      return
    }
    if (!officer.hp) return
    this.#moveOfficer(officer, door, 1.85)
  }

  #reinforcement(unit: PoliceUnit, destination: Point) {
    const slot = this.map.police.units.findIndex((kind, index) => kind === unit && !this.#vehicles.has(`police-${index + 1}`))
    if (slot < 0) return
    const available = this.map.routes.flatMap(route => route.samples.flatMap((sample, index) => {
      if (index % 5 || sample.speed < 3) return []
      const gap = distance(sample, destination)
      return gap >= 35 && gap <= 85 ? [{ route, progress: sample.progress, gap }] : []
    })).sort((a, b) => a.gap - b.gap)
    for (const { route, progress } of available) {
      const pose = routeAt(route, progress)
      const parking = { ...pose, w: 2.1, d: 4.9 }
      if ([...this.#players.values()].some(player => player.interior === null && distance(player, pose) < 24)) continue
      if ([...this.#vehicles.values()].some(car => distance(car, pose) < 7)) continue
      if ([...this.#colliders.near(pose, 3)].some(wall => boxContact(parking, wall))) continue
      return this.#addPatrol(slot, route, progress)
    }
  }

  #respondAtStation(id: string, wanted: number, destination: Point) {
    const unit = wanted === this.map.police.levels.length - 1 ? 'swat' : 'patrol'
    const assigned = [...this.#vehicles.values()].filter(car => car.target === id)
    const distant = assigned.filter(car => distance(car, destination) > 85)
    const nearby = [...this.#vehicles.values()].filter(car => car.unit === unit && !car.target && !car.claimed &&
      car.damage.burningAt === undefined && car.officer?.hp !== 0 && distance(car, destination) <= 85)
      .sort((a, b) => distance(a, destination) - distance(b, destination))
    let reinforced = false
    const responses = Math.min(wanted === 3 ? 1 : 2, wanted - assigned.length + distant.length)
    for (let index = 0; index < responses; index++) {
      const reserve = nearby.shift() ?? this.#reinforcement(unit, destination)
      if (!reserve) break
      const previous = distant.shift()
      if (previous) this.#clearTarget(previous)
      reserve.target = id
      reserve.planAt = 0
      if (reserve.officer) reserve.officer.returningAt = undefined
      reinforced = true
    }
    return reinforced
  }

  #endPursuit(id: string, player: Player) {
    player.wanted = player.heat = player.arrestTicks = player.searchTime = 0
    player.sawSuspect = false
    for (const car of this.#vehicles.values()) {
      if (car.target === id) this.#clearTarget(car)
    }
  }

  #stepOfficer(id: string, car: Vehicle, player: Player, seen: boolean) {
    const targetVehicle = this.#vehicles.get(player.vehicleId)
    const onFootOrStopped = !targetVehicle || Math.abs(targetVehicle.speed) < 1.8
    const weapon = officerWeapon(car.unit ?? 'patrol', player.wanted)
    const armed = weapon !== 'baton'
    const time = this.tick / SIMULATION_HZ
    if (!car.officer && seen && Math.abs(car.speed) < 0.65 && distance(car, player) < (armed ? 14 : 9) && (armed || onFootOrStopped)) {
      const spot = [-1, 1].map(side => ({ ...offset(car, side * (car.w / 2 + 0.72), -0.35), side }))
        .find(point => this.#canStand(point))
      if (spot) car.officer = { ...spot, yaw: car.yaw, id: `${car.id}-officer`, hp: car.unit === 'swat' ? 5 : 3,
        weapon, speed: 0, startedAt: time, nextStrike: time + 1.4, staggerUntil: 0 }
    }
    const officer = car.officer
    if (!officer || !officer.hp || time - officer.startedAt < 0.68 || time < officer.staggerUntil) return false
    const target = seen ? player : player.lastKnown
    const range = distance(officer, target)
    officer.yaw = yawTo(officer, target)
    officer.weapon = weapon
    if (officer.attack?.weapon !== weapon) officer.attack = undefined
    const rule = this.map.police.officerAttacks[weapon]
    const burst = weapon === 'rifle' ? this.map.combat?.burst ?? { count: 3, interval: 0.12 } : { count: 1, interval: 0 }
    const attack = officer.attack
    if (attack && attack.strikes < burst.count && time >= attack.startedAt + rule.windup + attack.strikes * burst.interval) {
      attack.strikes++
      attack.firedAt = time
      if (armed && range < rule.range) this.playerEvent(this.#streetAudience(officer, 75), { kind: 'gunshot', weapon, origin: { x: officer.x, z: officer.z } })
      if (seen && range < rule.range && (armed || !targetVehicle) && this.tick >= player.rollUntil && player.energy > 0) {
        player.energy = Math.max(0, player.energy - rule.damage)
        if (!player.energy) {
          this.#resetAfterOutcome(id, player, 'wasted', 'Кузьма вырубился · −60 очков', 60)
          return false
        }
      }
    }
    if (attack && time >= attack.startedAt + rule.duration) officer.attack = undefined
    if (seen && range < rule.range && time >= officer.nextStrike && !officer.attack && (armed || !targetVehicle)) {
      const difference = this.map.height(player.x, player.z) - this.map.height(officer.x, officer.z)
      const pitch = Math.atan2(difference + (targetVehicle ? 1.1 : 1.25) - 1.38, Math.max(0.5, range))
      officer.attack = { weapon, startedAt: time, strikes: 0, pitch }
      officer.nextStrike = time + rule.cooldown
    }
    officer.speed = 0
    if (range > 1.1 && !officer.attack) this.#moveOfficer(officer, target, 2.85)
    return seen && onFootOrStopped && range < 2.2 && this.#clearLine(officer, player, 0.12)
  }

  #moveOfficer(officer: Officer, target: Point, speed: number) {
    officer.yaw = yawTo(officer, target)
    const next = [0, 0.55, -0.55, 1.05, -1.05, 1.55, -1.55]
      .map(turn => offset({ ...officer, yaw: officer.yaw + turn }, 0, -speed * SIMULATION_STEP))
      .find(point => this.#canStand(point, 0.26))
    officer.speed = next ? speed : 0
    if (next) Object.assign(officer, next)
  }

  #seesPlayer(patrol: Point, player: Player, maximumDistance: number) {
    if (player.interior !== null) return false
    const length = distance(patrol, player)
    if (length > maximumDistance) return false
    const sight = {
      x: (patrol.x + player.x) / 2,
      z: (patrol.z + player.z) / 2,
      yaw: yawTo(patrol, player),
      w: 0.01,
      d: length,
    }
    for (const wall of this.#colliders.near(sight, length / 2)) {
      if (boxContact(sight, wall)) return false
    }
    return true
  }

  #clearTarget(car: Vehicle) {
    car.target = ''
    if (car.officer) {
      car.officer.attack = undefined
      car.officer.returningAt = this.tick / SIMULATION_HZ
    }
    car.path = []
    car.planAt = 0
    if (car.route) {
      const entry = this.#nearestRoute(car, car.route)
      car.progress = entry.progress
    }
  }

  #nearestRoute(car: Vehicle, route: Route) {
    let best = route.samples[0]
    for (const sample of route.samples) {
      if (distance(car, sample) < distance(car, best)) best = sample
    }
    return best
  }

  #autopilot(car: Vehicle): Input {
    const route = car.route!
    const target = this.#players.get(car.target)
    let destination: Point
    let speedLimit: number
    if (target) {
      if (this.tick >= car.planAt) {
        car.path = this.map.path(car, target.lastKnown)
        car.planAt = this.tick + SIMULATION_HZ / 2
      }
      while (car.path.length > 1 && distance(car, car.path[0]) < Math.max(2.2, Math.abs(car.speed) * 0.38)) car.path.shift()
      if (!car.path.length) return { ...IDLE, brake: true }
      destination = car.path[0]
      const gap = distance(car, target.lastKnown)
      const keepDistance = car.unit === 'swat' || target.wanted >= 4 ? 8.5 : 0
      speedLimit = Math.min(this.map.police.levels[target.wanted].speed, Math.max(0, gap - keepDistance) * 1.15)
    } else {
      const nearest = this.#nearestRoute(car, route)
      // Reacquire from the simulated position after an impact, with no change to position.
      const current = routeAt(route, car.progress)
      if (distance(car, current) > 5 || distance(car, nearest) < 1.4) car.progress = nearest.progress
      const lookAhead = Math.min(4.6, 1.7 + Math.abs(car.speed) * 0.42)
      const aim = routeAt(route, car.progress + lookAhead)
      destination = aim
      const curve = Math.min(current.speed, aim.speed, routeAt(route, car.progress + 2.2).speed)
      speedLimit = Math.min(car.kind === 'police' ? 8.5 : car.model === 'bus' ? 7.5 : 8.2, curve)
      for (const stop of route.stops ?? []) {
        const remaining = (stop.progress - car.progress + route.length) % route.length
        if (remaining < car.d / 2 + 0.45 || remaining > 22) continue
        if (this.map.redSignal(this.tick / SIMULATION_HZ, stop.signal, stop.vertical)) {
          speedLimit = Math.min(speedLimit, Math.sqrt(7.8 * Math.max(0, remaining - car.d / 2 - 2.7)))
        }
      }
    }

    const remaining = distance(car, destination)
    const turn = remaining > 0.18 ? angle(yawTo(car, destination) - car.yaw) : 0
    speedLimit = Math.min(speedLimit, Math.max(1.3, (Math.PI - Math.abs(turn)) * 3.8))
    if (target && remaining < 1) speedLimit = Math.min(speedLimit, remaining * 1.6)
    const obstacleDistance = this.#obstacleAhead(car)
    speedLimit = Math.min(speedLimit, Math.max(0, (obstacleDistance - 0.7) * 2.1))

    // Pull back and turn only after repeated contact with a static object. Moving
    // traffic and parked vehicles can hold a pursuer in place until the lane clears.
    if (this.tick - car.wallContactAt < 45 && obstacleDistance > 2.2 && Math.abs(car.speed) < 0.65 && remaining > 1.1) {
      if (!car.stoppedAt) car.stoppedAt = this.tick
      if (this.tick - car.stoppedAt > 28 && this.tick >= car.reverseUntil) {
        car.reverseUntil = this.tick + SIMULATION_HZ
        car.stoppedAt = 0
      }
    } else {
      car.stoppedAt = 0
    }

    if (this.tick < car.reverseUntil || (Math.abs(turn) > 1.95 && Math.abs(car.speed) < 1.4 && obstacleDistance > 2.2)) {
      return { ...IDLE, steer: clamp(turn * 1.5 || 0.75, -1, 1), throttle: -0.55 }
    }
    return {
      ...IDLE,
      steer: clamp(-turn * 1.72, -1, 1),
      throttle: clamp((speedLimit - car.speed) * 0.53, 0, 1),
      brake: speedLimit + 0.45 < car.speed || speedLimit < 0.1,
    }
  }

  #obstacleAhead(car: Vehicle) {
    let nearest = Infinity
    const front = velocityAt(car.yaw, 1)
    const side = { x: -front.z, z: front.x }
    for (const other of this.#vehicles.values()) {
      if (other === car) continue
      const delta = { x: other.x - car.x, z: other.z - car.z }
      const advance = dot(delta, front)
      if (advance <= 0 || advance > 20) continue
      const direction = angle(other.yaw - car.yaw)
      const along = (other.d * Math.abs(Math.cos(direction)) + other.w * Math.abs(Math.sin(direction))) / 2
      const across = (other.w * Math.abs(Math.cos(direction)) + other.d * Math.abs(Math.sin(direction))) / 2
      if (Math.abs(dot(delta, side)) > car.w / 2 + across + 0.18) continue
      nearest = Math.min(nearest, Math.max(0, advance - car.d / 2 - along))
    }
    for (const player of this.#players.values()) {
      if (player.vehicleId) continue
      const delta = { x: player.x - car.x, z: player.z - car.z }
      const advance = dot(delta, front)
      if (advance > 0 && Math.abs(dot(delta, side)) < car.w / 2 + FOOT_RADIUS) {
        nearest = Math.min(nearest, Math.max(0, advance - car.d / 2 - FOOT_RADIUS))
      }
    }
    return nearest
  }

  #pursuit(car: Vehicle) {
    if (car.kind !== 'police') return
    const target = this.#players.get(car.target)
    if (!target) return 'patrol'
    return this.tick - target.lastSeen < SIMULATION_HZ ? 'chase' : 'search'
  }

  snapshot(roomId: string) {
    return {
      roomId, tick: this.tick, cityTime: this.tick / SIMULATION_HZ,
      portals: this.#portals.snapshot(), weaponDrops: [...this.#weaponDrops.values()], foodDrops: [...this.#foodDrops.values()],
      pedestrians: this.#pedestrians.snapshot(this.map.height),
      talgat: this.#talgat?.snapshot(),
      civilians: [...this.#civilians.values()].map(({ suspect: _suspect, goal: _goal, ...pose }) => ({ ...pose, fight: pose.fight && { ...pose.fight } })),
      guests: this.#guests.map(guests => guests.map(({ target: _target, counter, ...guest }) =>
        ({ ...guest, counter: counter && { startAt: counter.startAt, side: counter.side } }))),
      barLaughter: Object.fromEntries([...this.#barLaughter].map(([index, { playerId, startedAt, played }]) => [index, {
        playerId, startedAt, sounded: played && this.tick / SIMULATION_HZ - startedAt < (this.map.barReactions?.laughEnds ?? 0),
      }])),
      tables: Object.fromEntries([...this.#tables].flatMap(([index, table]) => {
        const state = table.snapshot()
        return state ? [[index, state] as const] : []
      })),
      players: Object.fromEntries([...this.#players].map(([id, player]) => [id, {
        x: quantize(player.x), z: quantize(player.z), yaw: quantize(player.yaw),
        y: quantize(player.interior === null ? this.map.height(player.x, player.z) : this.map.interiorHeight(player.interior, player)),
        vehicleId: player.vehicleId, seat: player.seat, wanted: player.wanted,
        seatTransition: player.seatTransition && this.tick / SIMULATION_HZ < player.seatTransition.startedAt + player.seatTransition.duration
          ? player.seatTransition : undefined,
        capColor: player.capColor, jacketColor: player.jacketColor, playerName: player.playerName,
        moving: quantize(Math.hypot(player.velocity.x, player.velocity.z) / (player.interior === null ? RUN_SPEED : 2.68), 100),
        interior: player.interior, sceneVersion: player.sceneVersion,
        portalTask: { ...(player.interior === null ? this.#portals.focus(player) : this.#portals.task) },
        interaction: !player.vehicleId && !player.order && !player.blackedOut ? this.#interaction(player) : undefined,
        energy: quantize(player.energy), intox: quantize(player.intox), soberRate: player.soberRate, blackedOut: player.blackedOut,
        order: player.order && { key: player.order.key, startedAt: player.order.startedAt },
        beer: player.poddonOrders.has('beer'), fish: player.poddonOrders.has('fish'), cucumber: player.cucumber,
        score: player.score,
        borrowedCue: player.borrowedCue, talgatPoolVisit: player.talgatPoolVisit,
        weapon: player.weapon, weapons: [...player.weapons], combo: player.combo,
        attack: player.attack && { weapon: player.attack.weapon, started: player.attack.started, side: player.attackSide },
        rollUntil: player.rollUntil / SIMULATION_HZ, rollYaw: player.rollYaw,
        weaponDrop: player.interior === null && !player.vehicleId ? this.#reachableWeapon(player) : undefined,
        foodDrop: player.interior === null && !player.vehicleId ? this.#reachableFood(player) : undefined,
        barReaction: player.barReaction,
        barCounterHit: player.barCounterHit,
        chaseX: quantize(player.chaseCenter.x), chaseZ: quantize(player.chaseCenter.z),
        searchTime: quantize(player.searchTime),
        arrestTicks: player.arrestTicks,
        stats: { ...player.stats, driven: quantize(player.stats.driven, 10), walked: quantize(player.stats.walked, 10) },
      }])),
      vehicles: Object.fromEntries([...this.#vehicles].map(([id, car]) => [id, {
        kind: car.kind, model: car.model, color: car.color, busNumber: car.busNumber, unit: car.unit, slot: car.slot,
        x: quantize(car.x), y: quantize(this.map.height(car.x, car.z) + 0.7), z: quantize(car.z),
        yaw: quantize(car.yaw), speed: quantize(car.speed), wheel: quantize(car.wheel), brake: car.brake, throttle: car.throttle,
        driver: car.driver, passenger: car.passenger, target: car.target,
        pursuit: this.#pursuit(car),
        claimed: car.claimed,
        damage: { ...car.damage, dents: { ...car.damage.dents } },
        officer: car.officer && { ...car.officer, attack: car.officer.attack && { ...car.officer.attack },
          exit: Math.min(1, this.tick / SIMULATION_HZ - car.officer.startedAt) },
      }])),
    }
  }
}

export type Snapshot = ReturnType<CityWorld['snapshot']>
