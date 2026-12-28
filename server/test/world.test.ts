import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { CityWorld, SIMULATION_HZ } from '../src/world.ts'
import type { CityEffect } from '../src/world.ts'
import type { CityMap, Point, Pose, Route } from '../src/map.ts'
import { distance } from '../src/map.ts'
import { loadCityMap, MAP_VERSION } from '../src/city-map.ts'
import { Portals } from '../src/combat.ts'
import type { Fighter, PortalContext } from '../src/combat.ts'

const waypoints = [
  { x: 14, z: 15, progress: 0, speed: 8 },
  { x: 14, z: -35, progress: 50, speed: 8 },
  { x: 36, z: -35, progress: 72, speed: 8 },
  { x: 36, z: 15, progress: 122, speed: 8 },
]
const loop: Route = { name: 'loop', length: 144, samples: waypoints, fleet: ['tesla'], phase: 0.1 }
const point = (x: number, z: number, yaw = 0): Pose => ({ x, z, yaw })
const { police } = await loadCityMap()
const flat: CityMap = {
  mapVersion: MAP_VERSION,
  roads: [], buildings: [], blockers: [], trees: [], routes: [loop, loop], signals: [],
  interiors: [], metro: [], portals: [], menu: {} as CityMap['menu'], orderSounds: {} as CityMap['orderSounds'], blackoutRecovery: 95,
  police,
  bounds: { left: -60, right: 60, top: -60, bottom: 60 },
  spawn: point(2.2, 0), teslaSpawn: point(0, 0),
  height: () => 0,
  path: (from, to) => [{ x: from.x, z: to.z }, to],
  isOnRoad: () => false,
  redSignal: () => false,
  interiorHeight: () => 0,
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

test('orders are local and PhoBo awards the completed Poddon route once', async () => {
  const map = await loadCityMap()
  const interiors = map.interiors.map((bar, index) => index === 3 ? { ...bar, ...point(0, 0) }
    : index === 4 ? { ...bar, ...point(10, 0) } : bar)
  const world = new CityWorld({ ...flat, interiors, menu: map.menu, orderSounds: map.orderSounds, interiorHeight: map.interiorHeight },
    undefined, { spawns: [{ ...interiors[3].counter, yaw: 0, interior: 3 }, point(2.2, 0)],
      vehicles: { 'tesla-1': point(-30, -30), 'moped-1': point(-34, -30) } })
  world.join('a')
  world.join('b')
  const player = (id = 'a') => world.snapshot('test').players[id]
  function interact(type: string, index: number, extra: Record<string, unknown> = {}) {
    world.action('a', { type, index, sceneVersion: player().sceneVersion, ...extra })
  }
  interact('order', 3, { key: 'pho', request: 1 })
  assert.equal(player().order, undefined)
  interact('order', 3, { key: 'beer', request: 1 })
  interact('leaveBar', 3)
  assert.equal(player().interior, 3)
  run(world, 205)
  assert.ok(player().intox > 21)
  assert.equal(player('b').intox, 0)
  interact('order', 3, { key: 'beer', request: 1 })
  assert.equal(player().order, undefined)
  interact('order', 3, { key: 'fish', request: 2 })
  run(world, 255)
  assert.ok(player().fish && player().beer)
  run(world, 154, { a: { moveZ: -1 } })
  assert.equal(player().interaction?.type, 'leaveBar')
  interact('leaveBar', 3)
  assert.equal(player().interior, null)
  run(world, 156, { a: { moveX: 1 } })
  assert.equal(player().interaction?.index, 4)
  interact('bar', 4)
  assert.equal(player().interior, 4)
  // Sobering changes speed and heading, so center the approach after each short walk.
  for (let frame = 0; frame < 420 && player().interaction?.type !== 'order'; frame++) {
    const x = player().x
    const moveX = Math.abs(x - 1560) > 0.18 ? Math.sign(1560 - x) * 0.35 : 0
    run(world, 1, { a: { moveX, moveZ: 1 } })
  }
  assert.equal(player().interaction?.type, 'order')
  interact('order', 4, { key: 'pho', request: 3 })
  run(world, 280)
  assert.equal(player().score, 500)
  assert.equal(player().intox, 0)
  assert.equal(player('b').score, 0)
  interact('order', 4, { key: 'pho', request: 4 })
  run(world, 280)
  assert.equal(player().score, 500)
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

test('the wanted driver is arrested by a shared officer and the observer keeps control', () => {
  const world = new CityWorld(flat, undefined, {
    vehicles: { 'moped-1': point(4, 0), 'police-1': point(4, 7), 'police-2': point(30, -30) },
  })
  world.join('a')
  world.join('b')
  world.action('a', { type: 'drive', vehicleId: 'moped-1' })
  run(world, 100)
  assert.ok(world.snapshot('test').vehicles['police-1'].officer)
  run(world, 520, { b: { moveZ: -1 } })
  const state = world.snapshot('test')
  assert.equal(state.players.a.wanted, 0)
  assert.equal(state.players.a.sceneVersion, 1)
  assert.equal(state.players.a.vehicleId, '')
  assert.ok(state.players.b.stats.walked > 10)
})

test('fifth star dispatches SWAT instead of regular patrols and uses the original search timer', async () => {
  const map = await loadCityMap()
  const world = new CityWorld(map, undefined, { spawns: [
    { x: 405.9, z: 354.1, yaw: 2.35, wanted: 4 }, { x: 403.2, z: 355.8, yaw: 2.35 },
  ], vehicles: { 'police-5': point(411.15, 352.72, 0.77) } })
  world.join('suspect')
  world.join('observer')
  run(world, 2)
  assert.ok(Object.values(world.snapshot('test').vehicles).some(car => car.unit === 'patrol' && car.target === 'suspect'))
  world.action('suspect', { type: 'drive', vehicleId: 'moped-1' })
  run(world, 135)
  const state = world.snapshot('test')
  assert.equal(state.players.suspect.wanted, 5)
  assert.equal(state.players.observer.wanted, 0)
  const squad = Object.values(state.vehicles).filter(car => car.target === 'suspect')
  assert.ok(squad.length >= 2)
  assert.ok(squad.every(car => car.unit === 'swat'))
  assert.equal(state.vehicles['police-5'].officer?.weapon, 'rifle')
  assert.equal(map.police.levels[5].searchSeconds, 28)
  world.leave('suspect')
  assert.ok(Object.values(world.snapshot('test').vehicles).every(car => !car.target))
})

test('a severe collision burns the same car for both seats and each occupant can survive or respawn', () => {
  const world = new CityWorld({ ...flat, routes: [], bounds: { ...flat.bounds, top: -100 } })
  world.join('a')
  world.join('b')
  world.action('a', { type: 'drive', vehicleId: 'tesla-1' })
  world.action('b', { type: 'ride', vehicleId: 'tesla-1' })
  run(world, 340, { a: { throttle: 1 } })
  const damaged = world.snapshot('test')
  assert.equal(damaged.vehicles['tesla-1'].damage.total, 100)
  assert.ok(damaged.vehicles['tesla-1'].damage.burningAt !== undefined)
  world.action('b', { type: 'exit' })
  assert.equal(world.snapshot('test').players.b.seat, '')
  run(world, 460)
  const result = world.snapshot('test')
  assert.ok(result.vehicles['tesla-1'].damage.explodedAt !== undefined)
  assert.equal(result.players.a.vehicleId, '')
  assert.equal(result.players.a.sceneVersion, 1)
  assert.equal(result.players.b.sceneVersion, 0)
})

test('a shared portal rewards contributors once even if an observer joins mid-fight', async () => {
  const { combat } = await loadCityMap()
  const world = new CityWorld({ ...flat, combat, routes: [], portals: [{ x: 0, z: -12, name: 'Test' }, { x: 28, z: 0, name: 'Next' }] },
    undefined, { spawns: [point(0, -12), point(15, -12), point(17, -12)] })
  world.join('a')
  world.join('b')
  run(world, 1)
  const original = world.snapshot('test').portals.guards.map(guard => guard.id)
  assert.equal(original.length, 3)
  run(world, 35, { a: { hit: true } })
  world.join('c')
  assert.deepEqual(world.snapshot('test').portals.guards.map(guard => guard.id), original)
  run(world, 600, { a: { hit: true } })
  let state = world.snapshot('test')
  assert.deepEqual(state.portals.owned, [0])
  assert.equal(state.portals.task.portal, 1)
  assert.equal(state.players.a.score, 180)
  assert.equal(state.players.b.score, 0)
  assert.equal(state.players.c.score, 0)
  run(world, 90, { a: { hit: true } })
  state = world.snapshot('test')
  assert.equal(state.players.a.score, 180)
})

test('street NPC attacks and witness calls are shared and affect only the responsible player', async () => {
  const { combat } = await loadCityMap()
  const sidewalks = [
    { a: point(0, -0.5), b: point(0, -4.5), center: point(0, -2.5), length: 4 },
    { a: point(5, 2), b: point(5, -4), center: point(5, -1), length: 6 },
  ]
  const world = new CityWorld({ ...flat, combat, sidewalks, routes: [] }, undefined,
    { spawns: [point(0, 0), point(3, 5)], vehicles: { 'tesla-1': point(-30, -30), 'moped-1': point(-34, -30) } })
  world.join('a')
  world.join('b')
  run(world, 1)
  assert.equal(world.snapshot('test').pedestrians[0].hp, 3)
  run(world, 12, { a: { hit: true } })
  world.join('late')
  const hit = world.snapshot('test')
  assert.equal(hit.pedestrians[0].hp, 2)
  assert.equal(hit.pedestrians[1].reaction, 'flee')
  assert.ok(hit.pedestrians[1].callAt)
  assert.equal(hit.players.a.wanted, 0)
  run(world, 150)
  const reported = world.snapshot('test')
  assert.equal(reported.players.a.wanted, 1)
  assert.equal(reported.players.b.wanted, 0)
  assert.equal(reported.players.late.wanted, 0)
  assert.equal(reported.pedestrians[1].callAt, undefined)
})

test('a vehicle knocks down a street NPC once and distinguishes them from a player', () => {
  const effects: CityEffect[] = []
  const sidewalks = [{ a: point(0, -9), b: point(0, -13), center: point(0, -11), length: 4 }]
  const world = new CityWorld({ ...flat, sidewalks, routes: [] }, effect => effects.push(effect))
  world.join('driver')
  world.join('observer')
  world.action('driver', { type: 'drive', vehicleId: 'tesla-1' })
  run(world, 123, { driver: { throttle: 1 } })
  const state = world.snapshot('test')
  assert.equal(state.pedestrians[0].hp, 0)
  const hits = effects.filter(effect => effect.pedestrianId === 0)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].playerId, undefined)
  assert.equal(state.players.driver.stats.people, 1)
  assert.equal(state.players.driver.wanted, 1)
  assert.equal(state.players.observer.wanted, 0)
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

test('Talgat serves one guest and shares his knockout and the fans', async () => {
  const map = await loadCityMap()
  const position = map.talgat!.position
  const drinks: string[][] = []
  const world = new CityWorld(map, undefined, { spawns: [
    point(position.x, position.z + 1.05), point(position.x + 1.05, position.z, Math.PI / 2),
  ] }, (ids, event) => { if (event.kind === 'drink') drinks.push(ids) })
  world.join('first')
  world.join('second')
  run(world, 1)
  assert.equal(world.snapshot('same').talgat?.offer?.id, 'first')
  world.leave('first')
  run(world, 110)
  let state = world.snapshot('same')
  assert.equal(state.talgat?.offer?.id, 'second')
  assert.equal(state.players.second.blackedOut, true)
  assert.equal(state.players.second.stats.drinks, 1)
  assert.deepEqual(drinks, [['second']])

  world.join('returning')
  world.action('returning', { type: 'weapon', sceneVersion: 0 })
  run(world, 60, { returning: { hit: true, yaw: Math.PI / 2 } })
  state = world.snapshot('same')
  assert.equal(state.talgat?.hp, 0)
  assert.ok(state.talgat.fans.some(fan => fan.hp === 3 && fan.arrives < state.cityTime))
  assert.equal(state.players.returning.stats.people, 1)
  assert.equal(state.players.second.stats.people, 0)
  assert.deepEqual(drinks, [['second']])
})

test('one beer starts a public reaction and hush cues arrive once for each visitor present', async () => {
  const map = await loadCityMap()
  const events: Array<{ ids: string[]; kind: string }> = []
  const world = new CityWorld(map, undefined, { spawns: [
    { ...point(1520, -1.5), interior: 3 },
    { ...point(1521, 0), interior: 3 },
    { ...point(1521, 1), interior: 3 },
  ] }, (ids, event) => events.push({ ids, kind: event.kind }))
  world.join('drinker')
  world.join('guest')
  world.action('drinker', { type: 'order', index: 3, sceneVersion: 0, request: 1, key: 'beer' })
  run(world, Math.ceil((map.menu.beer.duration + 1.3) * SIMULATION_HZ))
  assert.equal(world.snapshot('test').barLaughter[3].playerId, 'drinker')
  assert.deepEqual(events.filter(event => event.kind === 'barLaugh'), [{ ids: ['drinker', 'guest'], kind: 'barLaugh' }])
  world.join('late')
  run(world, 5 * SIMULATION_HZ)
  let state = world.snapshot('test')
  assert.equal(state.players.drinker.barReaction?.key, 'hush')
  assert.equal(state.players.guest.barReaction, undefined)
  assert.equal(state.players.guest.intox, 0)
  assert.equal(state.players.late.intox, 0)
  assert.deepEqual(events.filter(event => event.kind === 'hushLoud'), [{ ids: ['drinker', 'guest', 'late'], kind: 'hushLoud' }])
  run(world, 8 * SIMULATION_HZ)
  state = world.snapshot('test')
  assert.equal(state.barLaughter[3], undefined)
  assert.equal(state.players.drinker.barReaction, undefined)
  for (const kind of ['barLaugh', 'hush', 'hushLoud', 'snicker', 'hushFinal']) {
    assert.equal(events.filter(event => event.kind === kind).length, 1, kind)
  }
})

test('portal objectives track nearby fights, defense reinforcements, and both legs of a route', async () => {
  const { combat } = await loadCityMap()
  const points = [0, 30, 60, 110, 80, 150].map(x => point(x, 0))
  const portals = new Portals(points, combat!.guardOffsets)
  const players = new Map<string, Fighter>()
  const captures: Array<{ index: number; contributors: string[] }> = []
  let waves = 0
  const context: PortalContext = {
    time: 0, tick: 0, players, clear: () => true, damage: () => {}, kill: () => {},
    wave: () => waves++,
    capture: (index, contributors) => captures.push({ index, contributors: [...contributors] }),
  }
  const visit = (id: string, index: number) => players.set(id, {
    ...points[index], interior: null, vehicleId: '', blackedOut: false, rollUntil: 0, recoverUntil: 0,
  })
  const step = () => {
    context.time++
    context.tick += SIMULATION_HZ
    portals.step(1 / SIMULATION_HZ, context)
  }
  const finishWave = (id: string, index: number) => {
    const guards = portals.targets().filter(guard => guard.portal === index)
    assert.ok(guards.length > 0)
    for (const guard of guards) portals.hit(id, guard, guard.hp, players.get(id)!, false, context)
    return guards.map(guard => guard.id)
  }

  visit('a', 0)
  visit('b', 5)
  step()
  assert.equal(portals.task.portal, 0)
  assert.equal(portals.focus(players.get('b')!).portal, 5)
  finishWave('a', 0)
  assert.deepEqual(portals.task, { portal: 1, kind: 'defend', leg: 0, defending: false })
  visit('a', 1)
  visit('b', 1)
  step()
  const firstWave = finishWave('a', 1)
  assert.equal(waves, 1)
  assert.equal(portals.task.defending, true)
  assert.equal(captures.length, 1)
  assert.equal(portals.targets().filter(guard => guard.portal === 1).length, 4)
  assert.ok(finishWave('b', 1).every(id => !firstWave.includes(id)))
  assert.deepEqual(captures[1], { index: 1, contributors: ['a', 'b'] })
  assert.deepEqual(portals.task, { portal: 2, kind: 'route', leg: 0, defending: false })

  visit('a', 2)
  visit('b', 4)
  step()
  assert.equal(portals.focus(players.get('b')!).kind, 'defend')
  finishWave('a', 2)
  assert.deepEqual(portals.task, { portal: 4, kind: 'route', leg: 1, defending: false })
  visit('b', 5)
  finishWave('b', 5)
  assert.deepEqual(portals.task, { portal: 4, kind: 'route', leg: 1, defending: false })
  visit('a', 4)
  step()
  finishWave('a', 4)
  assert.equal(portals.task.kind, 'capture')
  assert.equal(portals.task.leg, 0)
  assert.deepEqual(portals.snapshot().owned, [0, 1, 2, 4, 5])
})

test('a guest counters the attacker and another guest reports the fight personally', async () => {
  const map = await loadCityMap()
  const notices: string[][] = []
  const world = new CityWorld(map, undefined, { spawns: [
    { ...point(1442.3, -0.65, -2.54), interior: 1 },
    { ...point(1440.8, 1), interior: 1 },
  ] }, (ids, event) => { if (event.text === 'Посетитель вызвал полицию') notices.push(ids) })
  world.join('attacker')
  world.join('observer')
  run(world, 12, { attacker: { hit: true, yaw: -2.54 } })
  world.input('attacker', {})
  const hurt = world.snapshot('same')
  const guest = hurt.guests[1].find(guest => guest.poolPlayer?.name === 'Лука')!
  assert.equal(guest.hp, 2)
  assert.ok(hurt.guests[1].some(other => other.id !== guest.id && other.callAt !== undefined))
  run(world, 64)
  const counter = world.snapshot('same')
  assert.ok(counter.players.attacker.barCounterHit)
  assert.ok(counter.players.attacker.energy < 95)
  assert.equal(counter.players.observer.energy, 100)
  run(world, 145)
  assert.equal(world.snapshot('same').players.attacker.wanted, 1)
  assert.equal(world.snapshot('same').players.observer.wanted, 0)
  assert.deepEqual(notices, [['attacker']])
})

test('a wanted metro rider keeps the chase and gets reinforcements at the destination', async () => {
  const map = await loadCityMap()
  const world = new CityWorld(map, undefined, { spawns: [
    { ...point(321.94, 374.17), wanted: 3 }, point(323, 374),
  ] })
  world.join('rider')
  world.join('observer')
  run(world, 1)
  world.action('rider', { type: 'metro', index: 0, sceneVersion: 0 })
  run(world, 1)
  const state = world.snapshot('same')
  const rider = state.players.rider
  assert.ok(distance(rider, map.metro[1]) < 4)
  assert.ok(distance(rider, { x: rider.chaseX, z: rider.chaseZ }) < 0.01)
  assert.equal(rider.wanted, 3)
  assert.equal(rider.stats.escapes, 0)
  assert.ok(Object.values(state.vehicles).some(car => car.target === 'rider' && distance(car, rider) < 85))
  assert.equal(state.players.observer.wanted, 0)
})
