import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { CityWorld, SIMULATION_HZ } from '../src/world.ts'
import type { CityEffect } from '../src/world.ts'
import type { CityMap, Point, Pose, Route } from '../src/map.ts'
import { distance } from '../src/map.ts'
import { loadCityMap, MAP_VERSION } from '../src/city-map.ts'

const waypoints = [
  { x: 14, z: 15, progress: 0, speed: 8 },
  { x: 14, z: -35, progress: 50, speed: 8 },
  { x: 36, z: -35, progress: 72, speed: 8 },
  { x: 36, z: 15, progress: 122, speed: 8 },
]
const loop: Route = { name: 'loop', length: 144, samples: waypoints, fleet: ['tesla'], phase: 0.1 }
const point = (x: number, z: number, yaw = 0): Pose => ({ x, z, yaw })
const flat: CityMap = {
  mapVersion: MAP_VERSION,
  roads: [], buildings: [], blockers: [], trees: [], routes: [loop, loop], signals: [],
  bounds: { left: -60, right: 60, top: -60, bottom: 60 },
  spawn: point(2.2, 0), teslaSpawn: point(0, 0),
  height: () => 0,
  path: (from, to) => [{ x: from.x, z: to.z }, to],
  isOnRoad: () => false,
  redSignal: () => false,
}

function run(world: CityWorld, frames: number, inputs: Record<string, unknown> = {}) {
  for (let frame = 0; frame < frames; frame += 1) {
    for (const [id, input] of Object.entries(inputs)) world.input(id, input)
    world.step()
  }
}

test('seat assignments are atomic, move with one Tesla and release on leave', () => {
  const world = new CityWorld(flat)
  world.join('a')
  world.join('b')
  world.action('a', { type: 'drive', vehicleId: 'tesla-1' })
  world.action('b', { type: 'drive', vehicleId: 'tesla-1' })
  assert.equal(world.snapshot('same').vehicles['tesla-1'].driver, 'a')
  assert.equal(world.snapshot('same').players.b.seat, '')
  world.action('b', { type: 'ride', vehicleId: 'tesla-1' })
  run(world, 75, { a: { throttle: 1 }, b: { throttle: -1, steer: 1 } })
  let state = world.snapshot('same')
  assert.equal(state.players.b.seat, 'passenger')
  assert.ok(state.vehicles['tesla-1'].speed > 6)
  assert.ok(distance(state.players.a, state.players.b) < 1)
  assert.ok(distance(state.players.b, state.vehicles['tesla-1']) < 1)
  world.action('b', 'exit')
  assert.equal(world.snapshot('same').players.b.seat, 'passenger')
  world.leave('a')
  run(world, 200)
  state = world.snapshot('same')
  assert.equal(state.vehicles['tesla-1'].driver, '')
  assert.ok(Math.abs(state.vehicles['tesla-1'].speed) < 0.1)
  assert.ok(!state.players.a)
  assert.equal(state.players.b.vehicleId, 'tesla-1')
  world.action('b', 'exit')
  assert.equal(world.snapshot('same').vehicles['tesla-1'].passenger, '')
  assert.equal(world.snapshot('same').players.b.vehicleId, '')
})

test('moped theft assigns a world patrol, remains visible to a late join and clears on disconnect', () => {
  const world = new CityWorld(flat, undefined, { vehicles: { 'moped-1': point(4, 0) } })
  world.join('suspect')
  world.join('observer')
  world.action('suspect', { type: 'drive', vehicleId: 'moped-1' })
  run(world, 1)
  const initial = world.snapshot('same')
  const patrol = Object.entries(initial.vehicles).find(([, v]) => v.target === 'suspect')
  assert.ok(patrol)
  run(world, 180, { suspect: { throttle: 0.25, steer: 0.15 } })
  world.join('late')
  const during = world.snapshot('same')
  assert.equal(during.roomId, 'same')
  assert.equal(during.players.suspect.wanted, 1)
  assert.equal(during.players.observer.wanted, 0)
  assert.equal(during.players.late.wanted, 0)
  assert.equal(during.vehicles['moped-1'].driver, 'suspect')
  assert.equal(during.vehicles[patrol[0]].target, 'suspect')
  assert.ok(distance(during.vehicles[patrol[0]], patrol[1]) > 1)
  world.leave('suspect')
  assert.equal(world.snapshot('same').vehicles[patrol[0]].target, '')
})

test('a patrol searches the last known spot and clears wanted after losing sight', () => {
  const destinations: Point[] = []
  const world = new CityWorld({
    ...flat,
    blockers: [{ x: 6, z: 0, w: 0.32, d: 120, yaw: 0 }],
    path: (_from, to) => { destinations.push(to); return [] },
  }, undefined, {
    vehicles: { 'moped-1': point(4, 0), 'police-1': point(8, -7, Math.PI) },
  })
  world.join('suspect')
  world.action('suspect', { type: 'drive', vehicleId: 'moped-1' })
  const reported = world.snapshot('same').players.suspect
  run(world, 2 * SIMULATION_HZ, { suspect: { throttle: 1 } })
  const searching = world.snapshot('same')
  assert.equal(searching.cityTime, 2)
  assert.ok(distance(searching.players.suspect, reported) > 2)
  assert.ok(destinations.length > 1)
  assert.ok(destinations.every(destination => distance(destination, reported) < 0.001))
  assert.equal(searching.vehicles['police-1'].pursuit, 'search')
  run(world, 38 * SIMULATION_HZ)
  const cleared = world.snapshot('same')
  assert.equal(cleared.players.suspect.wanted, 0)
  assert.equal(cleared.vehicles['police-1'].target, '')
  assert.equal(cleared.vehicles['police-1'].pursuit, 'patrol')
})

test('a red light and distinct speeding incidents increase wanted on server poses', () => {
  const world = new CityWorld({
    ...flat,
    bounds: { ...flat.bounds, top: -1500 },
    signals: [{ x: 0, z: -12 }],
    isOnRoad: () => true,
    redSignal: (_time, signal, vertical) => signal === 0 && vertical,
  })
  world.join('driver')
  world.action('driver', { type: 'drive', vehicleId: 'tesla-1' })
  run(world, 5 * SIMULATION_HZ, { driver: { throttle: 1 } })
  const first = world.snapshot('same')
  assert.ok(first.vehicles['tesla-1'].z < -12)
  assert.ok(first.vehicles['tesla-1'].speed > 18)
  assert.equal(first.players.driver.wanted, 0)
  run(world, 5 * SIMULATION_HZ, { driver: { brake: true } })
  run(world, 5 * SIMULATION_HZ, { driver: { throttle: 1 } })
  assert.equal(world.snapshot('same').players.driver.wanted, 1)
})

test('civilian traffic waits at a red route signal and moves on green', () => {
  const guarded: Route = {
    ...loop,
    samples: [
      ...Array.from({ length: 50 }, (_, progress) => ({ x: 14, z: 15 - progress, progress, speed: 8 })),
      ...waypoints.slice(1),
    ],
    stops: [{ progress: 30, signal: 0, vertical: true }],
  }
  const world = new CityWorld({
    ...flat,
    routes: [guarded],
    signals: [{ x: 14, z: -15 }],
    redSignal: time => time < 8,
  }, undefined, { vehicles: { 'traffic-1': point(14, 10) } })
  run(world, 7 * SIMULATION_HZ)
  const red = world.snapshot('same').vehicles['traffic-1']
  assert.ok(red.z > -13 && red.z < -8, JSON.stringify(red))
  assert.ok(Math.abs(red.speed) < 0.25, JSON.stringify(red))
  run(world, 5 * SIMULATION_HZ)
  const green = world.snapshot('same').vehicles['traffic-1']
  assert.ok(green.z < -16, JSON.stringify(green))
})

test('vehicle contact displaces a moped and civilian traffic, wall and pedestrian have physical consequences', () => {
  const effects: CityEffect[] = []
  const world = new CityWorld({
    ...flat,
    spawn: point(1.05, 0),
    blockers: [{ x: 0, z: -24, w: 12, d: 0.4, yaw: 0 }],
  }, effect => effects.push(effect), {
    vehicles: {
      'moped-1': point(0, -7, Math.PI),
      'traffic-1': { ...point(0, -13), parked: true },
    },
  })
  world.join('driver')
  world.join('pedestrian')
  world.action('driver', { type: 'drive', vehicleId: 'tesla-1' })
  run(world, 80, { pedestrian: { moveX: -0.34, moveZ: 1 } })
  run(world, 45, { pedestrian: { moveX: 0, moveZ: 0 } })
  run(world, 320, { driver: { throttle: 1 } })
  const end = world.snapshot('same')
  assert.ok(effects.some(event => event.vehicles.includes('moped-1')), JSON.stringify(effects))
  assert.ok(effects.some(event => event.vehicles.includes('traffic-1')), JSON.stringify(effects))
  assert.ok(effects.some(event => event.obstacle === 'wall'), JSON.stringify(effects))
  assert.ok(effects.some(event => event.playerId === 'pedestrian'), JSON.stringify(effects))
  assert.ok(end.vehicles['tesla-1'].z > -24)
  assert.ok(end.vehicles['moped-1'].z < -7.5)
  assert.ok(end.vehicles['traffic-1'].z < -13.1)
})

test('the exported 0.75 city runs a global fleet before and after the last player leaves', async () => {
  const map = await loadCityMap()
  assert.equal(map.mapVersion, MAP_VERSION)
  assert.ok(map.routes.some(route => route.name === 'Руставели · Свобода'))
  assert.ok(map.routes.some(route => route.name === 'Орбелиани · Пушкина'))
  const world = new CityWorld(map)
  const before = world.snapshot('same')
  assert.equal(Object.values(before.vehicles).filter(v => v.kind === 'traffic').length, 24)
  assert.equal(Object.values(before.vehicles).filter(v => v.kind === 'police').length, 2)
  world.join('driver')
  const { x, z } = before.vehicles['moped-1']
  const start = world.snapshot('same').players.driver
  const length = Math.hypot(start.x - x, start.z - z)
  run(world, 38, { driver: { moveX: (x - start.x) / length, moveZ: (start.z - z) / length } })
  world.action('driver', { type: 'drive', vehicleId: 'moped-1' })
  run(world, 60, { driver: { throttle: 0.7 } })
  const chase = world.snapshot('same')
  assert.equal(chase.vehicles['police-1'].target, 'driver')
  assert.ok(distance(chase.vehicles['police-1'], before.vehicles['police-1']) > 1)
  world.leave('driver')
  run(world, 60)
  const after = world.snapshot('same')
  assert.deepEqual(Object.keys(after.players), [])
  assert.deepEqual(Object.keys(after.vehicles), Object.keys(chase.vehicles))
  assert.ok(distance(after.vehicles['traffic-1'], chase.vehicles['traffic-1']) > 1)
})
