import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { ErrorCode, Server, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { loadCityMap } from '../../src/city-map.ts';
import { cityRoom, PROTOCOL_VERSION } from '../../src/room.ts';

// Run the actual matchmaking, SDK, room and binary codecs without binding a socket.
// This adapter covers room behavior. shared-city.mjs covers the real network and rendering.
const transport = new WebSocketTransport({ noServer: true });
const server = new Server({ transport, greet: false, gracefullyShutdown: false });
const pursuitOnly = process.argv.includes('--pursuit');
const placement = pursuitOnly ? undefined : JSON.parse(await readFile(new URL('./layout.json', import.meta.url), 'utf8'));
const map = await loadCityMap();
const version = { protocolVersion: PROTOCOL_VERSION, mapVersion: map.mapVersion };
const output = resolve(process.env.KUZMATA_ARTIFACTS ?? 'test/e2e/artifacts');
const connections = new Set();
const latency = 75;

class LoopbackSocket {
  static OPEN = 1;
  readyState = 0;

  constructor(url) {
    this.peer = new EventEmitter();
    Object.defineProperty(this.peer, 'readyState', { get: () => this.readyState });
    this.peer.send = (packet, _options, callback) => {
      const data = Uint8Array.from(packet).buffer;
      setTimeout(() => {
        if (this.readyState === LoopbackSocket.OPEN) this.onmessage?.({ data });
        callback?.();
      }, latency);
    };
    this.peer.close = (code, reason) => this.close(code, reason);
    queueMicrotask(() => {
      this.readyState = LoopbackSocket.OPEN;
      connections.add(this);
      this.onopen?.({});
      transport.onConnection(this.peer, { url: new URL(url).pathname + new URL(url).search, headers: {}, socket: {} });
    });
  }

  send(packet) {
    const data = Buffer.from(packet);
    setTimeout(() => {
      if (this.readyState === LoopbackSocket.OPEN) this.peer.emit('message', data);
    }, latency);
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    this.readyState = 3;
    connections.delete(this);
    this.peer.emit('close', code);
    queueMicrotask(() => this.onclose?.({ code, reason }));
  }
}

const originalWebSocket = globalThis.WebSocket;
globalThis.WebSocket = LoopbackSocket;
const requireClient = createRequire(process.env.KUZMATA_CLIENT
  ? resolve(process.env.KUZMATA_CLIENT, 'package.json')
  : new URL('../../../package.json', import.meta.url));
const { Client } = await import(pathToFileURL(requireClient.resolve('@colyseus/sdk')).href);

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const car = (observer, id = 'tesla-1') => observer.state?.vehicles[id];
const player = (observer, id = observer.id) => observer.state?.players[id];
const offset = (pose, right, forward) => ({
  x: pose.x + right * Math.cos(pose.yaw) - forward * Math.sin(pose.yaw),
  z: pose.z - right * Math.sin(pose.yaw) - forward * Math.cos(pose.yaw),
});
const evidence = [];
const evidenceFrames = {};

async function wait(label, check, milliseconds = 6000) {
  for (const until = Date.now() + milliseconds; Date.now() < until; ) {
    const value = check();
    if (value) return value;
    await sleep(20);
  }
  throw new Error(`Timed out: ${label}`);
}

async function join(roomId, outfit) {
  const client = new Client('http://loopback.test', {
    fetchFn: async (_url, request) => Response.json(await matchMaker.joinById(roomId, JSON.parse(request.body), {
      headers: new Headers(), ip: '127.0.0.1',
    })),
  });
  const room = await client.joinById(roomId, { ...version, ...outfit });
  const observer = { id: room.sessionId, room, state: null, effects: [] };
  room.onMessage('state', snapshot => observer.state = snapshot);
  room.onMessage('patch', patch => {
    if (!observer.state || observer.state.tick >= patch.tick) return;
    Object.assign(observer.state.players, patch.players);
    Object.assign(observer.state.vehicles, patch.vehicles);
    Object.assign(observer.state.pedestrians, patch.pedestrians);
    for (const id of patch.removedPedestrians) delete observer.state.pedestrians[id];
    for (const id of patch.removedPlayers) delete observer.state.players[id];
    observer.state.tick = patch.tick;
    observer.state.cityTime = patch.cityTime;
  });
  room.onMessage('effect', effect => observer.effects.push(effect));
  room.send('ready');
  await wait('initial snapshot', () => player(observer));
  return observer;
}

function action(observer, type, vehicleId) {
  observer.room.send('action', { type, vehicleId });
}

async function inputFor(observer, input, milliseconds) {
  observer.room.send('input', input);
  const timer = setInterval(() => observer.room.send('input', input), 30);
  try {
    await sleep(milliseconds);
  } finally {
    clearInterval(timer);
    observer.room.send('input', {});
  }
}

async function walk(observer, target, tolerance = 0.4) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const current = player(observer);
    const d = distance(current, target);
    if (d < tolerance) return;
    await inputFor(observer, { moveX: (target.x - current.x) / d, moveZ: (current.z - target.z) / d }, Math.min(290, d * 110));
    await sleep(150);
  }
  assert.fail(`walker could not reach ${JSON.stringify(target)} from ${JSON.stringify(player(observer))}`);
}

async function stop(observer, vehicleId = 'tesla-1') {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const speed = car(observer, vehicleId).speed;
    if (Math.abs(speed) < 0.8) return;
    await inputFor(observer, { throttle: -Math.sign(speed) }, Math.min(1000, Math.abs(speed) * 90));
    await sleep(180);
  }
  assert.fail('car did not brake');
}

async function impact(first, second, label, predicate) {
  const isImpact = effect => effect.kind === 'collision' && predicate(effect);
  const event = await wait(label, () => first.effects.find(isImpact));
  await wait(`shared ${label}`, () => second.effects.some(effect => isImpact(effect) && distance(effect, event) < 0.001));
  evidence.push({ scenario: label, event });
  if (label === 'moped hits Tesla') {
    evidenceFrames.impact = structuredClone([first, second].map(observer => ({
      id: observer.id, state: observer.state, effect: event,
    })));
  }
  return event;
}

async function normalPursuit(roomId) {
  const [driver, passenger] = await Promise.all([join(roomId), join(roomId)]);
  action(driver, 'drive', 'tesla-1');
  action(passenger, 'ride', 'tesla-1');
  await wait('normal layout Tesla seats', () => car(driver).driver === driver.id && car(driver).passenger === passenger.id);
  action(passenger, 'exit');
  await wait('normal layout passenger exits', () => !car(driver).passenger);
  action(passenger, 'drive', 'moped-1');
  await wait('normal layout moped thief wanted', () => player(passenger).wanted > 0);
  const id = await wait('normal layout patrol is assigned', () => {
    return Object.keys(driver.state.vehicles).find(id => car(driver, id).target === passenger.id);
  });
  const start = car(driver, id);
  const late = await join(roomId);
  assert.equal(car(late, id).target, passenger.id);
  assert.equal(car(late, 'moped-1').driver, passenger.id);
  await wait('normal layout patrol follows same target and moves', () => {
    const patrol = car(driver, id);
    return patrol.target === passenger.id && distance(start, patrol) > 2;
  });
  const moved = car(driver, id);
  await wait('observer and thief see the same approaching patrol', () => {
    const patrol = car(passenger, id);
    return patrol.target === passenger.id && distance(patrol, moved) < 1.5;
  });
  evidence.push({
    scenario: 'normal layout active patrol', roomId, patrol: id, target: passenger.id, late: late.id,
    movement: distance(start, moved), start, moved,
  });
}

try {
  server.define('tbilisi', cityRoom(map, placement));
  await matchMaker.accept(true);
  const { roomId } = await matchMaker.createRoom('tbilisi', {});
  const auth = { headers: new Headers(), ip: '127.0.0.1' };
  await assert.rejects(() => matchMaker.joinById(roomId, { ...version, protocolVersion: 1 }, auth), { code: ErrorCode.AUTH_FAILED });
  await assert.rejects(() => matchMaker.joinById(roomId, { ...version, mapVersion: '0.5' }, auth), { code: ErrorCode.AUTH_FAILED });
  evidence.push({ scenario: 'reject incompatible client or map', ...version });
  if (pursuitOnly) {
    await normalPursuit(roomId);
  } else {
    const [a, b] = await Promise.all([
      join(roomId, { capColor: '#EF4050', jacketColor: '#34bd78', playerName: 'Кузьма -01_🟡' }),
      join(roomId, { capColor: 'inherit', playerName: ' 🟡!?\u3164' }),
    ]);
    assert.notEqual(a.id, b.id);
    assert.equal(a.state.roomId, b.state.roomId);
    await wait('both players visible', () => player(a, b.id) && player(b, a.id));
    const cityTime = a.state.cityTime;
    assert(Number.isFinite(cityTime));
    await wait('authoritative clock advances for both players', () => a.state.cityTime > cityTime && b.state.cityTime > cityTime);
    assert.equal(player(b, a.id).capColor, '#ef4050');
    assert.equal(player(b, a.id).jacketColor, '#34bd78');
    assert.equal(player(a, b.id).capColor, '#efba04');
    assert.equal(player(a, b.id).jacketColor, '#285f9e');
    assert.equal(player(b, a.id).playerName, 'Кузьма-01_');
    assert.equal(player(a, b.id).playerName, 'Кузьма');
    const renamed = 'A'.repeat(23) + '𐐀';
    a.room.send('player-name', renamed + 'B');
    await wait('validated name reaches other players', () => player(b, a.id).playerName === renamed);
    a.room.send('outfit', { capColor: 'invalid', jacketColor: '#574fc8' });
    await wait('outfit change reaches other players', () => player(b, a.id).jacketColor === '#574fc8');
    assert.equal(player(b, a.id).capColor, '#ef4050');

    const trafficIds = Object.keys(a.state.vehicles).sort();
    assert.deepEqual(Object.keys(b.state.vehicles).sort(), trafficIds);
    evidence.push({ scenario: 'simultaneous join', roomId, players: [a.id, b.id], trafficIds });

    action(a, 'drive', 'tesla-1');
    action(b, 'drive', 'tesla-1');
    const driverId = await wait('claim the Tesla', () => car(a).driver);
    const driver = driverId === a.id ? a : b;
    const passenger = driver === a ? b : a;
    await wait('race result in passenger view', () => car(passenger).driver === driverId);
    assert.equal(player(passenger).vehicleId, '');
    action(passenger, 'ride', 'tesla-1');
    await wait('two seats occupied', () => car(driver).passenger === passenger.id);
    const original = car(driver);
    await inputFor(driver, { throttle: 1 }, 765);
    await stop(driver);
    await wait('two seats traveled', () => distance(car(passenger), original) > 2 &&
      distance(player(passenger), car(passenger)) < 1 && distance(player(passenger, driverId), car(passenger)) < 1);
    action(passenger, 'exit');
    await wait('passenger left', () => !car(driver).passenger);
    evidence.push({ scenario: 'two seats travel', driver: driverId, passenger: passenger.id, distance: distance(car(driver), original) });

    const stopped = car(driver);
    await walk(passenger, offset(stopped, 2, -3.9));
    await walk(passenger, offset(stopped, -2.9, -3.9));
    await walk(passenger, car(driver, 'moped-1'), 1.8);
    action(passenger, 'drive', 'moped-1');
    await wait('moped thief wanted', () => player(passenger).wanted > 0);
    const patrolId = await wait('patrol assigned', () => Object.keys(driver.state.vehicles).find(id => car(driver, id).target === passenger.id));
    const patrolStart = car(driver, patrolId);
    const c = await join(roomId);
    assert.equal(player(c, a.id).capColor, '#ef4050');
    assert.equal(player(c, a.id).jacketColor, '#574fc8');
    assert.equal(player(c, a.id).playerName, renamed);
    assert.equal(car(c, patrolId).target, passenger.id);
    assert.equal(car(c, 'moped-1').driver, passenger.id);
    assert.equal(car(c).driver, driver.id);
    evidence.push({ scenario: 'pursuit and late join', patrolId, wanted: passenger.id, late: c.id, movement: distance(car(c, patrolId), patrolStart) });

    await inputFor(passenger, { throttle: 1 }, 1530);
    await impact(passenger, driver, 'moped hits Tesla', e => ['moped-1', 'tesla-1'].every(id => e.vehicles.includes(id)));
    const [initiator, witness] = evidenceFrames.impact;
    await mkdir(output, { recursive: true });
    await writeFile(resolve(output, 'collision-replay.json'), JSON.stringify({
      snapshot: initiator.state, effect: initiator.effect, sessionIds: [initiator.id, witness.id],
    }));
    await stop(passenger, 'moped-1');
    // Exercise the wall while the suspect still has the moped. The officer can
    // arrest the stationary rider during the separate pedestrian and traffic checks.
    assert.equal(player(passenger).vehicleId, 'moped-1');
    await inputFor(passenger, { throttle: -1 }, 3650);
    await impact(passenger, driver, 'moped hits city wall', e => e.obstacle === 'wall' && e.vehicles.includes('moped-1'));
    const standing = offset(car(driver), 0, 5.5);
    await walk(c, offset(car(driver), 2.2, 5.5));
    await walk(c, standing, 0.35);
    const pedestrianBefore = player(c);
    await inputFor(driver, { throttle: 1 }, 1050);
    await stop(driver);
    await impact(driver, c, 'Tesla pushes pedestrian', e => e.playerId === c.id && e.vehicles.includes('tesla-1'));
    const pedestrianAfter = await wait('pedestrian moves away after contact', () => {
      const position = player(c);
      if (distance(position, pedestrianBefore) > 0.3) return position;
    });
    evidence.push({ scenario: 'pedestrian displacement', distance: distance(pedestrianAfter, pedestrianBefore) });
    const originalTraffic = car(driver, 'traffic-1');
    await walk(c, offset(car(driver), 3.4, 1), 0.6);
    await inputFor(driver, { throttle: 1 }, 1700);
    await stop(driver);
    await wait('shared settled civil pose', () => {
      const first = car(driver, 'traffic-1');
      const second = car(passenger, 'traffic-1');
      return distance(first, originalTraffic) > 0.15 && distance(first, second) < 0.15 &&
      distance(car(driver), first) < 4.9 && Math.abs(first.speed) < 0.45;
    });
    evidence.push({ scenario: 'civil traffic retained displaced pose', before: originalTraffic, after: car(driver, 'traffic-1') });
    const yaw = car(driver).yaw;
    await inputFor(driver, { throttle: -1, steer: 1 }, 1200);
    const turned = Math.abs(car(driver).yaw - yaw);
    assert(turned > 0.12);
    driver.room.send('input', { throttle: -1 });
    await sleep(latency + 20);
    driver.room.connection.close(1000);
    await wait('dropped driver removed and Tesla free', () => !player(passenger, driverId) && !car(passenger).driver && Math.abs(car(passenger).speed) < 0.5);
    const rejoining = await join(roomId);
    assert.equal(rejoining.state.roomId, roomId);
    assert.equal(player(rejoining, driverId), undefined);
    assert.notEqual(rejoining.id, driverId);
    assert.ok(trafficIds.every(id => car(rejoining, id)));
    assert.ok(Object.entries(rejoining.state.vehicles).every(([id, vehicle]) => trafficIds.includes(id) || vehicle.kind === 'police'));
    evidence.push({ scenario: 'steering under delay, drop and rejoin', roundTripMs: latency * 2, turnRadians: turned, dropped: driverId, rejoined: rejoining.id });

    await Promise.all([passenger, c, rejoining].map(observer => observer.room.leave()));
    const empty = await join(roomId);
    assert.equal(Object.keys(empty.state.players).length, 1);
    assert.deepEqual(Object.keys(empty.state.vehicles).sort(), Object.keys(rejoining.state.vehicles).sort());
    evidence.push({ scenario: 'room persists with no players', roomId, players: Object.keys(empty.state.players) });

    const venuePlacement = JSON.parse(await readFile(new URL('./layout-venues.json', import.meta.url), 'utf8'));
    server.define('venues', cityRoom(map, venuePlacement));
    const { roomId: venueId } = await matchMaker.createRoom('venues', {});
    const cook = await join(venueId);
    const outside = await join(venueId);
    const order = { type: 'order', key: 'beer', index: 3, sceneVersion: 0, request: 1 };
    cook.room.send('action', order);
    await wait('active order is present in the SDK patch', () => player(outside, cook.id)?.order?.key === 'beer');
    const newcomer = await join(venueId);
    assert.equal(player(newcomer, cook.id).order.key, 'beer');
    await wait('only the customer becomes intoxicated', () => player(cook)?.beer);
    assert.equal(player(newcomer).intox, 0);
    assert.ok(!outside.effects.some(effect => effect.kind === 'gulp'));
    cook.room.send('action', order);
    await sleep(latency * 4);
    assert.equal(player(cook).order, undefined);
    assert.equal(player(cook).stats.drinks, 1);
    evidence.push({ scenario: 'late join during order, personal effects and duplicate command rejection' });

    const streetPlacement = JSON.parse(await readFile(new URL('./layout-street.json', import.meta.url), 'utf8'));
    server.define('street', cityRoom(map, streetPlacement));
    const { roomId: streetId } = await matchMaker.createRoom('street', {});
    const shooter = await join(streetId);
    const bystander = await join(streetId);
    await wait('initial pedestrian pose is delivered to both clients', () =>
      shooter.state.pedestrians[0]?.hp === 3 && bystander.state.pedestrians[0]?.hp === 3);
    shooter.room.send('action', { type: 'weapon', sceneVersion: player(shooter).sceneVersion });
    await wait('pistol equipped', () => player(shooter)?.weapon === 'pistol');
    await inputFor(shooter, { hit: true }, 650);
    await wait('observer sees the pedestrian fall', () => bystander.state.pedestrians[0]?.hp === 0);
    const lateWalker = await join(streetId);
    assert.equal(lateWalker.state.pedestrians[0].downAt, bystander.state.pedestrians[0].downAt);
    assert.equal(player(lateWalker, shooter.id).stats.people, 1);
    assert.equal(player(lateWalker, bystander.id).stats.people, 0);
    assert.ok(!lateWalker.effects.some(event => event.pedestrianId === 0));
    evidence.push({ scenario: 'pedestrian patch and late join during a street fight' });
  }
} finally {
  for (const client of connections) client.close();
  globalThis.WebSocket = originalWebSocket;
  await server.gracefullyShutdown(false);
  await mkdir(output, { recursive: true });
  const log = `${JSON.stringify({ transport: 'in-process Colyseus SDK and room', evidence }, null, 2)}\n`;
  const report = resolve(output, pursuitOnly ? 'room-pursuit.json' : 'room-loopback.json');
  await writeFile(report, log);
  console.log('Colyseus SDK loopback', report);
  for (const { scenario } of evidence) console.log('  ✓', scenario);
}
