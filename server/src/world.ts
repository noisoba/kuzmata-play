import type { InitialPlacement } from './city-map.ts'
import { boxContact, circleContact, dot } from './contact.ts'
import type { Contact } from './contact.ts'
import { angle, clamp, distance, offset, routeAt, StaticCity, yawTo } from './map.ts'
import type { Box, CityMap, Point, Pose, Route, TrafficModel } from './map.ts'

export const SIMULATION_HZ = 60
export const SIMULATION_STEP = 1 / SIMULATION_HZ
const INPUT_TIMEOUT = SIMULATION_HZ * 0.45
const TAKE_DISTANCE = 3.35
const RELEASE_SPEED = 1.8
const RUN_SPEED = 3.85
const FOOT_RADIUS = 0.31
const PATROL_VIEW_DISTANCE = 36
const SEARCH_TIMEOUT = SIMULATION_HZ * 40
const WANTED_THRESHOLDS = [30, 65, 110, 170, 240]

type VehicleKind = 'tesla' | 'moped' | 'traffic' | 'police'
type Model = TrafficModel | 'moped' | 'patrol'
type Seat = '' | 'driver' | 'passenger'

interface Input {
  throttle: number
  steer: number
  brake: boolean
  moveX: number
  moveZ: number
  yaw: number
}

interface Outfit {
  capColor: string
  jacketColor: string
}

interface Player extends Pose, Outfit {
  playerName: string
  velocity: Point
  impulse: Point
  input: Input
  lastInput: number
  vehicleId: string
  seat: Seat
  wanted: number
  lastSeen: number
  lastKnown: Point
  heat: number
  heatDecayAt: number
  speedingTicks: number
  compliantTicks: number
  speedingReported: boolean
  lastSignal: number
}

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
}

export interface CityEffect {
  kind: 'collision'
  x: number
  z: number
  vehicles: string[]
  playerId?: string
  obstacle?: 'wall'
}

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
}

const IDLE: Input = { throttle: 0, steer: 0, brake: false, moveX: 0, moveZ: 0, yaw: 0 }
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

  readonly map: CityMap
  readonly effect: (effect: CityEffect) => void
  readonly #spawn: Pose
  readonly #placement?: InitialPlacement

  constructor(map: CityMap, effect: (effect: CityEffect) => void = () => {}, placement?: InitialPlacement) {
    this.map = map
    this.effect = effect
    this.#placement = placement
    this.#spawn = placement?.spawn ?? map.spawn
    this.#colliders = new StaticCity(map)
    this.#addVehicle('tesla-1', 'tesla', 'tesla', map.teslaSpawn)
    const mopedSpot = offset(map.teslaSpawn, -1.2, 4.7)
    this.#addVehicle('moped-1', 'moped', 'moped', map.mopedSpawn ?? { ...mopedSpot, yaw: map.teslaSpawn.yaw })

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
      this.#addVehicle('police-1', 'police', 'patrol', routeAt(localRoute, localRoute.length * 0.32), localRoute, localRoute.length * 0.32)
    }
    if (northRoute) {
      this.#addVehicle('police-2', 'police', 'patrol', routeAt(northRoute, northRoute.length * 0.74), northRoute, northRoute.length * 0.74)
    }
  }

  #addVehicle(id: string, kind: VehicleKind, model: Model, pose: Pose, route?: Route, progress = 0): Vehicle {
    const { w, d, mass, axle } = MODELS[model]
    const initial = this.#placement?.vehicles?.[id]
    const initialPose = initial ?? pose
    if (kind === 'traffic' && initial?.parked === true) route = undefined
    const vehicle: Vehicle = {
      id, kind, model, ...initialPose, w, d, mass, axle, wheel: 0, speed: 0, throttle: 0, brake: false,
      busNumber: model === 'bus' ? route?.busNumber : undefined,
      velocity: { ...ORIGIN }, driver: '', passenger: '', target: '', route, progress, path: [],
      planAt: 0, stoppedAt: 0, reverseUntil: 0, collisionAt: -SIMULATION_HZ, wallContactAt: -SIMULATION_HZ,
    }
    if (initialPose !== pose && route) vehicle.progress = this.#nearestRoute(vehicle, route).progress
    this.#vehicles.set(id, vehicle)
    return vehicle
  }

  join(id: string, profile?: unknown) {
    if (this.#players.has(id)) return
    const slot = this.#players.size % 6
    const shifted = offset(this.#spawn, (slot % 3) * 0.66, Math.floor(slot / 3) * 0.66)
    this.#players.set(id, {
      ...this.#spawn, ...shifted, ...outfit(profile),
      playerName: playerName(isRecord(profile) ? profile.playerName : undefined),
      input: { ...IDLE, yaw: this.#spawn.yaw }, lastInput: -Infinity,
      velocity: { ...ORIGIN }, impulse: { ...ORIGIN }, vehicleId: '', seat: '', wanted: 0, lastSeen: 0,
      lastKnown: shifted, heat: 0, heatDecayAt: 0, speedingTicks: 0, compliantTicks: 0,
      speedingReported: false, lastSignal: -1,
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
    this.#release(id, player)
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
      moveX: axis(payload.moveX), moveZ: axis(payload.moveZ), yaw: angle(finite(payload.yaw)),
    }
    player.lastInput = this.tick
  }

  action(id: string, payload: unknown) {
    const player = this.#players.get(id)
    if (!player) return
    const type = isRecord(payload) ? payload.type : payload
    if (type === 'exit') {
      const car = this.#vehicles.get(player.vehicleId)
      if (!car || Math.abs(car.speed) > RELEASE_SPEED) return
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
      return
    }
    if ((type !== 'drive' && type !== 'ride') || player.vehicleId) return
    const vehicleId = isRecord(payload) && typeof payload.vehicleId === 'string' ? payload.vehicleId : undefined
    const near = [...this.#vehicles.values()]
      .filter(car => (car.kind === 'tesla' || car.kind === 'moped') && (!vehicleId || car.id === vehicleId))
      .filter(car => distance(player, car) <= TAKE_DISTANCE && Math.abs(car.speed) < RELEASE_SPEED)
      .sort((a, b) => distance(player, a) - distance(player, b))
    const car = near[0]
    if (!car || !this.#seatReachable(player, car)) return
    const seat = type === 'drive' ? 'driver' : 'passenger'
    if (car[seat] || (seat === 'passenger' && car.kind !== 'tesla')) return
    car[seat] = id
    player.vehicleId = car.id
    player.seat = seat
    player.input = { ...IDLE, yaw: player.yaw }
    player.lastInput = -Infinity
    player.velocity = { ...ORIGIN }
    player.impulse = { ...ORIGIN }
    this.#placePassenger(player, car)
    if (car.kind === 'moped' && seat === 'driver') {
      this.#reportViolation(player, Math.max(0, WANTED_THRESHOLDS[0] - player.heat), player)
    }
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

  #canStand(point: Point) {
    for (const box of this.#colliders.near(point, FOOT_RADIUS)) if (circleContact(point, FOOT_RADIUS, box)) return false
    for (const car of this.#vehicles.values()) if (circleContact(point, FOOT_RADIUS, car)) return false
    return true
  }

  #release(id: string, player: Player) {
    const car = this.#vehicles.get(player.vehicleId)
    if (car && player.seat && car[player.seat] === id) car[player.seat] = ''
    player.vehicleId = ''
    player.seat = ''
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
    for (const car of this.#vehicles.values()) {
      const driver = this.#players.get(car.driver)
      let input = driver ? this.#freshInput(driver) : IDLE
      if (car.route) input = this.#autopilot(car)
      if (!driver && !car.route) input = { ...IDLE, brake: true }
      const previous = driver ? { x: car.x, z: car.z } : undefined
      this.#drive(car, input)
      if (driver && previous) this.#checkDriving(driver, car, previous)
    }
    for (const player of this.#players.values()) if (!player.vehicleId) this.#walk(player)
    this.#resolveVehicles()
    for (const [id, player] of this.#players) {
      const car = this.#vehicles.get(player.vehicleId)
      if (car) this.#placePassenger(player, car)
      else this.#resolvePedestrian(id, player)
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
        this.#reportViolation(player, 11, car)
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
    if (this.map.redSignal(this.tick / SIMULATION_HZ, signalIndex, vertical)) this.#reportViolation(player, 17, car)
  }

  #reportViolation(player: Player, amount: number, position: Point) {
    player.heat = Math.min(WANTED_THRESHOLDS[WANTED_THRESHOLDS.length - 1], player.heat + amount)
    player.heatDecayAt = this.tick + SIMULATION_HZ * 12
    player.wanted = WANTED_THRESHOLDS.filter(threshold => player.heat >= threshold).length
    if (!player.wanted) return
    player.lastSeen = this.tick
    player.lastKnown = { x: position.x, z: position.z }
  }

  #walk(player: Player) {
    const input = this.#freshInput(player)
    const strength = Math.max(1, Math.hypot(input.moveX, input.moveZ))
    const desired = offset({ ...ORIGIN, yaw: input.yaw }, input.moveX / strength, -input.moveZ / strength)
    player.velocity.x = blend(player.velocity.x, desired.x * RUN_SPEED, 8.4)
    player.velocity.z = blend(player.velocity.z, desired.z * RUN_SPEED, 8.4)
    if (Math.hypot(desired.x, desired.z) > 0.1) {
      const turn = angle(yawTo(ORIGIN, desired) - player.yaw)
      player.yaw = angle(player.yaw + clamp(turn, -13 * SIMULATION_STEP, 13 * SIMULATION_STEP))
    }
    player.x += (player.velocity.x + player.impulse.x) * SIMULATION_STEP
    player.z += (player.velocity.z + player.impulse.z) * SIMULATION_STEP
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
    }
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
    const patrols = [...this.#vehicles.values()].filter(car => car.kind === 'police')
    for (const [id, player] of this.#players) {
      if (!player.wanted) {
        if (this.tick >= player.heatDecayAt) player.heat = Math.max(0, player.heat - 0.35 * SIMULATION_STEP)
        continue
      }
      const assigned = patrols.find(car => car.target === id)
      if (assigned && this.#seesPlayer(assigned, player)) {
        player.lastSeen = this.tick
        player.lastKnown = { x: player.x, z: player.z }
      }
      if (this.tick - player.lastSeen >= SEARCH_TIMEOUT) {
        player.wanted = 0
        player.heat = 0
        if (assigned) this.#clearTarget(assigned)
      }
      if (assigned || !player.wanted) continue
      const spare = patrols.filter(car => !car.target)
      spare.sort((a, b) => distance(a, player) - distance(b, player))
      if (spare[0]) {
        spare[0].target = id
        spare[0].planAt = 0
      }
    }
  }

  #seesPlayer(patrol: Vehicle, player: Player) {
    const length = distance(patrol, player)
    if (length > PATROL_VIEW_DISTANCE) return false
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
      speedLimit = Math.min(13, distance(car, target.lastKnown) * 1.15)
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
      players: Object.fromEntries([...this.#players].map(([id, player]) => [id, {
        x: quantize(player.x), y: quantize(this.map.height(player.x, player.z)), z: quantize(player.z), yaw: quantize(player.yaw),
        vehicleId: player.vehicleId, seat: player.seat, wanted: player.wanted,
        capColor: player.capColor, jacketColor: player.jacketColor, playerName: player.playerName,
        moving: quantize(Math.hypot(player.velocity.x, player.velocity.z) / RUN_SPEED, 100),
      }])),
      vehicles: Object.fromEntries([...this.#vehicles].map(([id, car]) => [id, {
        kind: car.kind, model: car.model, color: car.color, busNumber: car.busNumber,
        x: quantize(car.x), y: quantize(this.map.height(car.x, car.z) + 0.7), z: quantize(car.z),
        yaw: quantize(car.yaw), speed: quantize(car.speed), wheel: quantize(car.wheel), brake: car.brake, throttle: car.throttle,
        driver: car.driver, passenger: car.passenger, target: car.target,
        pursuit: this.#pursuit(car),
      }])),
    }
  }
}

export type Snapshot = ReturnType<CityWorld['snapshot']>
