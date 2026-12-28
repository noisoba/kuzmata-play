import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

let origin;
let multiplayer;
let output;
let browserLoopback;
const evidence = [];
const problems = [];
const contexts = new Set();
const near = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const offset = (pose, right, forward) => ({
  x: pose.x + right * Math.cos(pose.yaw) - forward * Math.sin(pose.yaw),
  z: pose.z - right * Math.sin(pose.yaw) - forward * Math.cos(pose.yaw),
});
const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const at = (data, id = data.id) => data.state.players[id];
const ride = (data, id) => data.state.vehicles[id ?? at(data)?.vehicleId];

async function until(label, inspect, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await inspect();
    if (result) return result;
    await sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

async function state(page) {
  return page.evaluate(() => {
    const diagnostics = window.kuzmataMultiplayer;
    return {
      id: diagnostics?.sessionId,
      state: diagnostics?.snapshot(),
      render: diagnostics?.rendered(),
      effects: diagnostics?.effects() ?? [],
    };
  });
}

async function waitState(page, label, predicate, timeout) {
  return until(label, async () => {
    const data = await state(page);
    if (data.state && predicate(data)) return data;
  }, timeout);
}

async function whileHeld(page, keys, action) {
  await page.bringToFront();
  const pressed = [];
  try {
    for (const key of keys) {
      await page.keyboard.down(key);
      pressed.push(key);
    }
    return await action();
  } finally {
    for (const key of pressed.reverse()) await page.keyboard.up(key);
  }
}

async function hold(page, keys, duration) {
  return whileHeld(page, keys, () => sleep(duration));
}

async function humanPress(page, key) {
  await page.bringToFront();
  await page.keyboard.press(key);
}

function observe(page) {
  function record(problem) {
    if (!problems.includes(problem)) problems.push(problem);
  }
  page.on('pageerror', error => record(error.stack ?? String(error)));
  page.on('requestfailed', request => {
    const reason = request.failure()?.errorText;
    if (reason !== 'net::ERR_ABORTED') record(`${reason} ${request.url()}`);
  });
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/api/stats' && [404, 405].includes(response.status())) return;
    if (response.status() >= 400) record(`${response.status()} ${response.url()}`);
  });
}

async function preserveBrowserWebSocketArguments(context) {
  // Colyseus tries Node-style protocol options before falling back to the browser
  // constructor. Playwright's route wrapper defers validation until after the call.
  await context.addInitScript(() => {
    function validate(WebSocketConstructor) {
      return new Proxy(WebSocketConstructor, {
        construct(target, args, newTarget) {
          const protocols = args[1];
          if (protocols && typeof protocols === 'object' && !Array.isArray(protocols)) {
            throw new TypeError('Expected a WebSocket subprotocol or a list of subprotocols');
          }
          return Reflect.construct(target, args, newTarget);
        },
      });
    }
    let constructor = validate(globalThis.WebSocket);
    Object.defineProperty(globalThis, 'WebSocket', {
      configurable: true,
      get: () => constructor,
      set: next => { constructor = validate(next); },
    });
  });
}

async function pageFor(browser, delay = 0) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 } });
  contexts.add(context);
  context.once('close', () => contexts.delete(context));
  await context.addInitScript(() => {
    if (location.origin !== 'null' && !localStorage.getItem('kuzmata.v1')) {
      localStorage.setItem('kuzmata.v1', JSON.stringify({
        graphics: 'low', shadows: false, reflections: false, fpsLimit: 30, muted: true,
      }));
    }
  });
  if (browserLoopback) {
    await browserLoopback.configure(context, delay);
  } else if (delay) {
    await context.routeWebSocket(/^wss?:/, connection => {
      const server = connection.connectToServer();
      let closed = false;
      connection.onClose(() => { closed = true; server.close(); });
      server.onClose(() => { closed = true; connection.close(); });
      connection.onMessage(async message => {
        await sleep(delay);
        if (!closed) server.send(message);
      });
      server.onMessage(async message => {
        await sleep(delay);
        if (!closed) connection.send(message);
      });
    });
  }
  if (browserLoopback || delay) await preserveBrowserWebSocketArguments(context);
  const page = await context.newPage();
  observe(page);
  return { context, page };
}

async function assertRendered(page) {
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#world canvas');
    return canvas && canvas.width > 0 && canvas.height > 0 && canvas.getContext('webgl2');
  }, undefined, { timeout: 10_000 });
}

async function load(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('#start:enabled').waitFor({ timeout: 120_000 });
  assert.match(await page.locator('#title').textContent(), /0\.75/);
  assert.match(await page.locator('.build-number').textContent(), /202612271701/);
}

async function start(page) {
  await page.locator('#start').click();
  await assertRendered(page);
}

async function join(page) {
  await load(page, multiplayer);
  await start(page);
  return waitState(page, 'local player joined', data => data.id && at(data));
}

async function walkTo(page, target, distance = 2.8) {
  return until(`walk to ${target.x.toFixed(1)},${target.z.toFixed(1)}`, async () => {
    const data = await state(page);
    const player = at(data);
    if (near(player, target) < distance) return data;
    const yaw = data.render?.cameraYaw;
    assert(Number.isFinite(yaw), 'walking direction requires cameraYaw');
    const dx = target.x - player.x;
    const dz = target.z - player.z;
    const forward = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
    const lateral = dx * Math.cos(yaw) - dz * Math.sin(yaw);
    const keys = [];
    if (Math.abs(forward) >= Math.abs(lateral) * 0.43) keys.push(forward > 0 ? 'w' : 's');
    if (Math.abs(lateral) >= Math.abs(forward) * 0.43) keys.push(lateral > 0 ? 'd' : 'a');
    await hold(page, keys, Math.max(100, Math.min(290, near(player, target) * 145)));
    await sleep(240);
  }, 24_000);
}

async function walkWaypoints(page, points) {
  await whileHeld(page, ['w'], async () => {
    for (const [x, z] of points) {
      const target = { x, z };
      const initial = at(await state(page));
      await until(`walk toward ${x},${z}`, async () => {
        const data = await state(page);
        const player = at(data);
        if (near(player, target) < 0.55) return true;
        const heading = Math.atan2(player.x - x, player.z - z);
        const delta = angleDelta(heading, data.render.cameraYaw);
        if (Math.abs(delta) > 0.012) await page.evaluate(turn => {
          const canvas = document.querySelector('#world canvas');
          const steps = Math.ceil(Math.abs(turn) / 0.6);
          for (let step = 0; step < steps; step++) {
            canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: turn / (0.005 * steps) }));
          }
        }, delta);
      }, 8000 + near(initial, target) * 470);
    }
  });
}

function scene(data) {
  return Object.fromEntries(Object.entries(data.state.vehicles).map(([id, vehicle]) => [id, {
    x: Number(vehicle.x.toFixed(3)), z: Number(vehicle.z.toFixed(3)), yaw: Number(vehicle.yaw.toFixed(3)),
    kind: vehicle.kind, driver: vehicle.driver, passenger: vehicle.passenger, target: vehicle.target,
  }]));
}

async function capture(pages, stem) {
  await Promise.all(pages.map((page, index) => page.screenshot({
    path: resolve(output, `${stem}-${index + 1}.png`), timeout: 20_000,
  })));
}

async function solo(browser) {
  const { page, context } = await pageFor(browser);
  try {
    // The prompts below are localized by the game using navigator.language.
    await load(page, new URL('/?lang=ru', origin).href);
    await start(page);
    assert.equal(await page.locator('#hud').evaluate(hud => hud.hidden), false);
    // The opening drive already shows the HUD but ignores E until the city loads.
    await page.locator('body[data-city="ready"]').waitFor({ timeout: 120_000 });
    const prompt = (label, text) => until(label, () => page.locator('#interact').evaluate(
      (button, expected) => !button.hidden && button.textContent.includes(expected), text,
    ), 30_000);
    await prompt('solo Tesla exit control is active', 'Выйти из машины');
    await humanPress(page, 'e');
    await prompt('solo Tesla exit', 'Сесть в Tesla');
    await hold(page, ['w'], 650);
    await hold(page, ['s'], 650);
    await prompt('solo Tesla prompt after walking', 'Сесть в Tesla');
    await humanPress(page, 'e');
    await prompt('solo Tesla boarding', 'Выйти из машины');
    const speed = await whileHeld(page, ['w'], () => until('solo Tesla reaches 10 km/h', async () => {
      const current = Number(await page.locator('#speed').textContent());
      return current >= 10 && current;
    }, 30_000));
    evidence.push({ scenario: 'solo', webgl2: true, speed });
  } finally {
    await context.close();
  }
}

async function simultaneous(browser, delay = 75) {
  const [a, b] = await Promise.all([pageFor(browser, delay), pageFor(browser, delay)]);
  await Promise.all([load(a.page, multiplayer), load(b.page, multiplayer)]);
  await Promise.all([
    a.page.locator('input[name="playerName"]').fill('Игрок_1'),
    b.page.locator('input[name="playerName"]').fill('Игрок_2'),
  ]);
  await Promise.all([start(a.page), start(b.page)]);
  const [first, second] = await Promise.all([a, b].map(({ page }) => {
    return waitState(page, 'two distinct players', data => Object.keys(data.state.players).length === 2);
  }));
  assert.notEqual(first.id, second.id);
  assert(first.state.roomId);
  assert.equal(first.state.roomId, second.state.roomId);
  assert.equal(first.state.players[second.id].playerName, 'Игрок_2');
  assert.equal(second.state.players[first.id].playerName, 'Игрок_1');
  assert(Number.isFinite(first.state.cityTime) && Number.isFinite(second.state.cityTime));
  assert(Math.abs(first.state.cityTime - second.state.cityTime) < 0.6);
  assert.deepEqual(Object.keys(first.state.vehicles).sort(), Object.keys(second.state.vehicles).sort());
  const traffic = Object.keys(first.state.vehicles).filter(id => id.startsWith('traffic-')).sort();
  const police = Object.keys(first.state.vehicles).filter(id => id.startsWith('police-')).sort();
  assert(traffic.length >= 10 && police.length >= 2);
  evidence.push({ scenario: 'simultaneous join', roomId: first.state.roomId, players: [first.id, second.id], traffic, police });
  return { a, b, first, second };
}

async function sharedTesla(a, b, first, second) {
  const tesla = ride(first, 'tesla-1');
  await walkTo(a.page, tesla);
  await walkTo(b.page, tesla);
  await Promise.all([humanPress(a.page, 'e'), humanPress(b.page, 'e')]);
  const race = await waitState(a.page, 'one Tesla driver', data => ride(data, 'tesla-1').driver);
  const driverId = ride(race, 'tesla-1').driver;
  assert([first.id, second.id].includes(driverId));
  const driver = driverId === first.id ? a : b;
  const passenger = driver === a ? b : a;
  const passengerId = driver === a ? second.id : first.id;
  const passengerView = await state(passenger.page);
  if (at(passengerView).seat !== 'passenger') await humanPress(passenger.page, 'Shift+e');
  await driveTesla(driver, passenger, driverId, passengerId);
  return { driver, passenger, driverId, passengerId };
}

async function driveTesla(driver, passenger, driverId, passengerId) {
  const ready = await waitState(driver.page, 'Tesla driver and passenger', data => {
    const car = data.render.vehicles['tesla-1'];
    return car?.driver === driverId && car.passenger === passengerId;
  });
  const start = ride(ready, 'tesla-1');
  try {
    await whileHeld(driver.page, ['w'], () => waitState(driver.page, 'Tesla accelerates with both seats occupied', data => {
      const car = ride(data, 'tesla-1');
      return near(car, start) > 2.25 && car.driver === driverId && car.passenger === passengerId;
    }));
  } catch (error) {
    const data = await state(driver.page);
    throw new Error(`${error.message}: ${JSON.stringify({ start, current: ride(data, 'tesla-1') })}`, { cause: error });
  }
  await stopCar(driver.page, 'tesla-1');
  const travelled = await waitState(passenger.page, 'both seats travel in one Tesla', data => {
    const car = ride(data, 'tesla-1');
    return near(car, start) > 2 && Math.abs(car.speed) < 1.8 && car.driver === driverId && car.passenger === passengerId &&
      near(at(data, driverId), car) < 3 && near(at(data, passengerId), car) < 3;
  });
  await humanPress(passenger.page, 'e');
  await Promise.all([driver, passenger].map(({ page }) => waitState(page, 'passenger exited, driver stays', data => {
    const car = ride(data, 'tesla-1');
    return car.driver === driverId && !car.passenger && !at(data, passengerId).vehicleId;
  })));
  evidence.push({ scenario: 'shared Tesla', tesla: 'tesla-1', driverId, passengerId, distance: near(ride(travelled, 'tesla-1'), start) });
}

async function chase(browser, driver, passenger, passengerId) {
  const late = await pageFor(browser);
  await load(late.page, multiplayer);
  const initial = await state(passenger.page);
  const tesla = ride(initial, 'tesla-1');
  await walkTo(passenger.page, offset(tesla, 2, -3.9), 0.55);
  await walkTo(passenger.page, offset(tesla, -2.9, -3.9), 0.55);
  await walkTo(passenger.page, ride(initial, 'moped-1'), 1.8);
  await humanPress(passenger.page, 'e');
  await waitState(passenger.page, 'moped theft starts wanted', data => at(data).vehicleId === 'moped-1' && at(data).wanted > 0);
  const assigned = await waitState(driver.page, 'patrol assigned in observer view', data => {
    return Object.values(data.state.vehicles).some(car => car.kind === 'police' && car.target === passengerId);
  });
  const patrolId = Object.entries(assigned.state.vehicles).find(([, car]) => car.kind === 'police' && car.target === passengerId)[0];
  await start(late.page);
  const third = await waitState(late.page, 'late player joined', data => data.id && at(data));
  assert.equal(third.state.roomId, assigned.state.roomId);
  assert.equal(ride(third, patrolId).target, passengerId);
  assert.equal(ride(third, 'moped-1').driver, passengerId);
  assert(ride(third, 'tesla-1').driver);
  assert.equal(Object.keys(third.state.players).length, 3);
  evidence.push({
    scenario: 'pursuit and late join', patrolId, wanted: passengerId, latePlayer: third.id,
    vehicles: scene(third),
  });
  return { late, third, patrolId };
}

async function leaveAndRejoin(browser, driver, driverId, passenger) {
  const before = await state(passenger.page);
  await driver.page.bringToFront();
  await driver.page.keyboard.down('s');
  await sleep(350);
  await driver.context.close();
  await waitState(passenger.page, 'disconnected driver removed and Tesla seat freed', data => {
    const tesla = ride(data, 'tesla-1');
    return !at(data, driverId) && !tesla.driver && tesla.throttle === 0 && Math.abs(tesla.speed) < 0.5;
  });
  const rejoining = await pageFor(browser, 75);
  const back = await join(rejoining.page);
  assert.notEqual(back.id, driverId);
  assert.equal(back.state.roomId, before.state.roomId);
  assert.ok(Object.keys(before.state.vehicles).every(id => Object.hasOwn(back.state.vehicles, id)));
  assert.ok(Object.entries(back.state.vehicles).every(([id, vehicle]) => Object.hasOwn(before.state.vehicles, id) || vehicle.kind === 'police'));
  assert.equal(back.state.players[driverId], undefined);
  evidence.push({ scenario: 'disconnect and rejoin', originalPlayer: driverId, newPlayer: back.id, roomId: back.state.roomId, delayPerDirectionMs: 75 });
}


async function stopCar(page, id) {
  await until(`${id} brakes to a stop`, async () => {
    const car = ride(await state(page), id);
    if (Math.abs(car.speed) < 0.75) return true;
    await hold(page, [car.speed > 0 ? 's' : 'w'], Math.min(1000, Math.abs(car.speed) * 90));
    await sleep(200);
  });
}

async function sameImpact(source, witness, label, fromTick, predicate) {
  const isImpact = effect => effect.kind === 'collision' && predicate(effect);
  const sinceStart = effect => effect.tick >= fromTick && isImpact(effect);
  const first = await waitState(source, label, data => data.effects.some(sinceStart));
  const effect = first.effects.find(sinceStart);
  await waitState(witness, `observer sees ${label}`, data => {
    return data.effects.some(event => isImpact(event) && near(event, effect) < 0.01);
  });
  return effect;
}

async function settled(source, witness, vehicleIds) {
  return until('both rendered views converge after impact', async () => {
    const [a, b] = await Promise.all([state(source), state(witness)]);
    const agreed = vehicleIds.every(id => {
      const aState = ride(a, id);
      const bState = ride(b, id);
      const aRendered = a.render?.vehicles?.[id];
      const bRendered = b.render?.vehicles?.[id];
      return aRendered && bRendered && Math.abs(aState.speed) < 0.45 && Math.abs(bState.speed) < 0.45 &&
        near(aState, bState) < 0.15 && near(aRendered, bRendered) < 0.25 &&
        near(aRendered, aState) < 0.25 && near(bRendered, bState) < 0.25;
    });
    if (agreed) return { tick: Math.max(a.state.tick, b.state.tick), source: scene(a), observer: scene(b) };
  });
}

async function collisions(driver, passenger, late, third) {
  const start = await state(driver.page);
  await hold(passenger.page, ['w'], 1530);
  const pair = await sameImpact(passenger.page, driver.page, 'moped and Tesla impact', start.state.tick - 2,
    event => ['moped-1', 'tesla-1'].every(id => event.vehicles.includes(id)));
  await stopCar(passenger.page, 'moped-1');
  const sharedImpact = await settled(passenger.page, driver.page, ['moped-1', 'tesla-1']);
  await capture([driver.page, passenger.page], 'same-impact');
  evidence.push({ scenario: 'Tesla and moped collision', event: pair, settled: sharedImpact });

  const wallBefore = await state(passenger.page);
  assert.equal(at(wallBefore).vehicleId, 'moped-1');
  await hold(passenger.page, ['s'], 3650);
  const wall = await sameImpact(passenger.page, driver.page, 'moped hits a city wall', wallBefore.state.tick - 2,
    event => event.obstacle === 'wall' && event.vehicles.includes('moped-1'));
  const wallAfter = await settled(passenger.page, driver.page, ['moped-1']);
  evidence.push({ scenario: 'city wall collision', event: wall, settled: wallAfter });

  const stopped = await state(driver.page);
  const tesla = ride(stopped, 'tesla-1');
  // The pursuing patrol can stay in front of the stopped Tesla after the impact.
  // Approach through the space the Tesla just drove out of.
  await walkTo(late.page, offset(tesla, 2.2, -4), 0.55);
  await walkTo(late.page, offset(tesla, 0, -4), 0.45);
  const roadBefore = await state(driver.page);
  const pedestrianBefore = at(roadBefore, third.id);
  const pedestrian = await whileHeld(driver.page, ['s'], () => sameImpact(
    driver.page, late.page, 'Tesla pushes the pedestrian', roadBefore.state.tick - 2,
    event => event.playerId === third.id && event.vehicles.includes('tesla-1'),
  ));
  await stopCar(driver.page, 'tesla-1');
  const footAfter = await waitState(late.page, 'pedestrian displaced', data => near(at(data), pedestrianBefore) > 0.3);
  evidence.push({ scenario: 'pedestrian collision', event: pedestrian, displacement: near(at(footAfter), pedestrianBefore) });
  const heading = ride(await state(driver.page), 'tesla-1').yaw;
  await hold(driver.page, ['s', 'd'], 1200);
  const turned = await waitState(passenger.page, 'Tesla steers under delay', data => {
    return Math.abs(angleDelta(ride(data, 'tesla-1').yaw, heading)) > 0.12;
  });
  evidence.push({ scenario: 'steering with 150ms round trip', turnRadians: angleDelta(ride(turned, 'tesla-1').yaw, heading) });
}

async function trafficCollision(browser) {
  // Tabukashvili Street is outside the initial pursuit and within the expanded 0.75 map.
  const { a, b, first } = await simultaneous(browser);
  await walkTo(a.page, ride(first, 'tesla-1'));
  await humanPress(a.page, 'e');
  const initial = await waitState(a.page, 'Tesla driver on Tabukashvili Street', data => ride(data, 'tesla-1').driver === first.id);
  const hit = await whileHeld(a.page, ['w'], () => sameImpact(
    a.page, b.page, 'Tesla hits the parked traffic car', initial.state.tick - 2,
    event => ['tesla-1', 'traffic-1'].every(id => event.vehicles.includes(id)),
  ));
  await stopCar(a.page, 'tesla-1');
  const sharedTraffic = await settled(a.page, b.page, ['tesla-1', 'traffic-1']);
  const displacement = near(ride(initial, 'traffic-1'), sharedTraffic.source['traffic-1']);
  assert(displacement > 0.15, `traffic displacement: ${displacement}`);
  evidence.push({ scenario: 'traffic collision', event: hit, displacement, settled: sharedTraffic });
}

async function normalTesla(browser, delay) {
  const { a, b, first, second } = await simultaneous(browser, delay);
  await walkTo(a.page, ride(first, 'tesla-1'));
  await humanPress(a.page, 'e');
  await waitState(b.page, 'normal Tesla driver', data => ride(data, 'tesla-1').driver === first.id);
  await walkTo(b.page, ride(second, 'tesla-1'));
  await humanPress(b.page, 'Shift+e');
  await waitState(b.page, 'normal Tesla passenger', data => at(data).seat === 'passenger');
  await driveTesla(a, b, first.id, second.id);
  return { a, b, second };
}

async function normalPursuit(browser) {
  const { a, b, second } = await normalTesla(browser);
  const dismounted = await state(b.page);
  await walkTo(b.page, ride(dismounted, 'moped-1'), 1.8);
  await humanPress(b.page, 'e');
  await waitState(b.page, 'normal moped theft', data => at(data).vehicleId === 'moped-1' && at(data).wanted > 0);
  let patrolId;
  const assigned = await waitState(a.page, 'normal patrol assigned', data => {
    patrolId = Object.keys(data.state.vehicles).find(id => ride(data, id).target === second.id);
    return patrolId;
  });
  const moved = await waitState(a.page, 'normal patrol drives on the street', data => {
    const patrol = ride(data, patrolId);
    return patrol.target === second.id && near(patrol, ride(assigned, patrolId)) > 2;
  });
  await waitState(b.page, 'suspect and observer see the same approaching patrol', data => {
    return ride(data, patrolId).target === second.id && near(ride(data, patrolId), ride(moved, patrolId)) < 2;
  });
  await capture([a.page, b.page], 'same-pursuit');
  evidence.push({ scenario: 'normal layout moving pursuit', patrolId, wanted: second.id, movement: near(ride(moved, patrolId), ride(assigned, patrolId)) });
}

async function launchPair(fixture) {
  const env = { ...process.env, KUZMATA_HOST: '127.0.0.1', KUZMATA_PORT: '2767', KUZMATA_CITY_PORT: '2768' };
  if (fixture) env.KUZMATA_INITIAL_PLACEMENT = fileURLToPath(new URL(fixture, import.meta.url));
  else delete env.KUZMATA_INITIAL_PLACEMENT;
  const city = spawn(process.execPath, ['scripts/play.mjs', '--no-install'], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    env,
    stdio: 'inherit',
  });
  try {
    await until('local test pair /city is ready', async () => {
      if (city.exitCode !== null || city.signalCode !== null) throw new Error('test pair exited during startup');
      try {
        const response = await fetch(new URL('/city', origin), { signal: AbortSignal.timeout(1000) });
        return response.ok && Boolean((await response.json()).roomId);
      } catch {
        return false;
      }
    }, 120_000);
    return city;
  } catch (error) {
    await stopPair(city);
    throw error;
  }
}

async function venues(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  const second = await join(b.page);
  await waitState(b.page, 'only the street is rendered outside', data => data.render?.players[data.id] && !data.render.players[first.id]);
  assert.equal(at(first).interior, 3);
  await humanPress(a.page, 'q');
  await a.page.locator('#center-route').click();
  await humanPress(a.page, 'e');
  await a.page.locator('[data-item="beer"]').click();
  await waitState(b.page, 'live order is in the room state', data => at(data, first.id)?.order?.key === 'beer');

  const c = await pageFor(browser);
  const third = await join(c.page);
  assert.equal(at(third, first.id).interior, 3);
  assert.ok(!third.effects.some(event => ['gulp', 'burp'].includes(event.kind)));
  await humanPress(c.page, 'e');
  const destination = await waitState(c.page, 'metro places C at the other station', data => at(data).sceneVersion === 1);
  assert.ok(near(at(destination), { x: 797.55, z: 937.72 }) < 5);
  assert.equal(at(destination).interior, null);
  assert.equal(at(destination).wanted, 3);
  await waitState(b.page, 'only the metro passenger retains wanted after the trip', data =>
    at(data, third.id).sceneVersion === 1 && at(data, third.id).wanted === 3 && at(data).wanted === 0 &&
    Object.values(data.state.vehicles).some(car => car.target === third.id && near(car, at(data, third.id)) < 85));
  await waitState(c.page, 'the other station offers the return trip', data => at(data).interaction?.type === 'metro');
  await humanPress(c.page, 'e');
  const returned = await waitState(c.page, 'metro returns C to the original station', data => at(data).sceneVersion === 2);
  assert.ok(near(at(returned), at(third)) < 5);
  assert.equal(at(returned).wanted, 3);

  await humanPress(b.page, 'e');
  await waitState(b.page, 'observer enters Poddon and renders A', data => at(data).interior === 3 && data.render.players[first.id]);
  await waitState(a.page, 'beer changes A’s intoxication', data => at(data).beer && at(data).intox > 20);
  await a.page.locator('#intox-value').filter({ hasText: '22%' }).waitFor();
  await humanPress(a.page, 'e');
  await a.page.locator('[data-item="fish"]').click();
  await waitState(b.page, 'fish updates only A’s quest', data => at(data, first.id).fish && !at(data).fish && !at(data).beer);
  await whileHeld(b.page, ['s'], () => waitState(b.page, 'observer at the door', data => at(data).interaction?.type === 'leaveBar'));
  await humanPress(b.page, 'e');
  await waitState(a.page, 'observer leaves the interior without a duplicate', data =>
    at(data, second.id).interior === null && !data.render.players[second.id]);
  evidence.push({ scenario: 'metro, shared interior and personal orders', destination: at(destination), bar: 3 });

  const shooter = await pageFor(browser);
  const shooterState = await join(shooter.page);
  await humanPress(shooter.page, 'g');
  await waitState(shooter.page, 'borrow cue', data => at(data).borrowedCue);
  await humanPress(shooter.page, 'g');
  await waitState(shooter.page, 'return cue', data => !at(data).borrowedCue);
  await humanPress(shooter.page, 'e');
  await shooter.page.getByRole('button', { name: /Гио|Gio/ }).click();
  await waitState(shooter.page, 'room assigns billiards table', data => data.state.tables[0]?.owner === shooterState.id);
  const spectator = await pageFor(browser);
  const late = await join(spectator.page);
  assert.equal(late.state.tables[0].owner, shooterState.id);
  await humanPress(spectator.page, 'e');
  await spectator.page.locator('#pool-right').filter({ hasText: /Гио|Gio/ }).waitFor();
  await shooter.page.locator('#pool-power').focus();
  await humanPress(shooter.page, 'Home');
  await shooter.page.locator('#pool-shoot').click();
  await waitState(spectator.page, 'observer receives the shot and sees the foul', data => data.state.tables[0].fouls >= 1);
  await shooter.context.close();
  const suspended = await waitState(spectator.page, 'table released on disconnect', data => !data.state.tables[0].owner);
  await spectator.page.getByRole('button', { name: 'Продолжить партию' }).click();
  const resumed = await waitState(spectator.page, 'late player resumes the same match', data => data.state.tables[0].owner === late.id);
  assert.equal(resumed.state.tables[0].opponent.name, 'Гио');
  assert.ok(resumed.state.tables[0].shots >= suspended.state.tables[0].shots);
  evidence.push({ scenario: 'billiards, shared foul and resume after disconnect', opponent: 'Гио', fouls: resumed.state.tables[0].fouls });
}

async function portal(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  const initial = await join(b.page);
  const original = initial.state.portals.guards.map(guard => guard.id);
  assert.equal(original.length, 3);
  await whileHeld(a.page, ['f'], () => waitState(a.page, 'first guard defeated', data => data.state.portals.guards.length < 3));
  const c = await pageFor(browser, 60);
  const third = await join(c.page);
  assert.ok(third.state.portals.guards.length > 0);
  assert.ok(third.state.portals.guards.every(guard => original.includes(guard.id)));
  assert.ok(!third.effects.some(event => event.kind === 'critterDeath'));
  const captured = await whileHeld(a.page, ['f'], () => waitState(a.page, 'shared portal captured', data => data.state.portals.owned.includes(0), 25_000));
  assert.equal(at(captured).score, 180);
  await waitState(b.page, 'observer sees capture and next objective without a reward', data =>
    data.state.portals.owned.includes(0) && data.state.portals.task.portal === 1 && at(data, first.id).score === 180 && at(data).score === 0);
  await waitState(c.page, 'late join sees capture once', data =>
    data.state.portals.owned.includes(0) && at(data).score === 0 && data.effects.filter(event => event.kind === 'capture').length === 1);
  evidence.push({ scenario: 'shared portal combat, late join and contribution-only reward', points: 180 });
}

async function street(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  await join(b.page);
  const crowd = await waitState(a.page, 'the city spawns pedestrians on the sidewalk', data => {
    const walker = data.state.pedestrians[0];
    return walker?.hp === 3 && data.render.pedestrians[0] && near(at(data), walker) < 14;
  });
  const target = 0;
  await waitState(b.page, 'observer renders the same walking pedestrian', data =>
    data.render.pedestrians[target]?.hp === 3 && near(data.state.pedestrians[target], crowd.state.pedestrians[target]) < 2);
  await humanPress(a.page, 'r');
  await waitState(a.page, 'the player equips the pistol', data => at(data).weapon === 'pistol');
  await whileHeld(a.page, ['f'], () => waitState(a.page, 'the street NPC falls after being hit', data =>
    data.state.pedestrians[target]?.hp === 0));
  const witnessed = await waitState(b.page, 'the observer sees the same fallen NPC', data => data.render.pedestrians[target]?.hp === 0);
  assert.equal(at(witnessed, first.id).stats.people, 1);
  assert.equal(at(witnessed).stats.people, 0);

  const c = await pageFor(browser, 60);
  const late = await join(c.page);
  assert.equal(late.state.pedestrians[target].downAt, witnessed.state.pedestrians[target].downAt);
  assert.ok(!late.effects.some(effect => effect.pedestrianId === target));
  await waitState(c.page, 'a late join renders the existing body', data => data.render.pedestrians[target]?.hp === 0);
  evidence.push({ scenario: 'shared street pedestrian, knockout and late join', target });
}

async function whileTouchPressed(page, selector, action, stickY = 0) {
  await page.bringToFront();
  await page.locator(selector).waitFor({ state: 'visible' });
  const pointerId = 24;
  await page.evaluate(({ selector, pointerId, stickY }) => {
    const element = document.querySelector(selector);
    const box = element.getBoundingClientRect();
    element.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId, pointerType: 'touch', button: 0, buttons: 1,
      clientX: box.left + box.width / 2, clientY: box.top + box.height * (0.5 + stickY),
    }));
  }, { selector, pointerId, stickY });
  try {
    return await action();
  } finally {
    await page.evaluate(pointerId => window.dispatchEvent(new PointerEvent('pointerup', { pointerId, pointerType: 'touch' })), pointerId);
  }
}

async function turnCamera(page) {
  await page.bringToFront();
  await page.evaluate(() => document.querySelector('#world canvas').dispatchEvent(new WheelEvent('wheel', {
    bubbles: true, cancelable: true, deltaX: 115, deltaY: 45,
  })));
}

async function controls(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const url = new URL(multiplayer);
  url.searchParams.set('touch', '1');
  await load(a.page, url.href);
  await start(a.page);
  const first = await waitState(a.page, 'the first player is on foot', data => at(data) && data.render.players[data.id]);
  await load(b.page, url.href);
  await start(b.page);
  const second = await waitState(b.page, 'the second player has their own foot camera', data => at(data) && Number.isFinite(data.render.viewYaw));
  const initialCamera = (await state(a.page)).render.viewYaw;
  await turnCamera(a.page);
  await waitState(a.page, 'foot camera turns with horizontal scroll', data => Math.abs(angleDelta(data.render.viewYaw, initialCamera)) > 0.3);
  assert.ok(Math.abs(angleDelta((await state(b.page)).render.viewYaw, second.render.viewYaw)) < 0.1);
  await humanPress(a.page, 'c');
  await waitState(a.page, 'foot camera recenters', data => Math.abs(angleDelta(data.render.viewYaw, at(data).yaw)) < 0.08);

  await whileTouchPressed(a.page, '#stick', () => waitState(a.page, 'touch stick moves a player', data =>
    near(at(data), at(first)) > 0.24), -0.25);
  const stopped = await waitState(a.page, 'lifting the finger releases foot input', data => at(data).moving < 0.08);
  assert.ok(near(at(stopped), at(first)) < 2);

  const doorOnBothScreens = (id, type, side) => Promise.all([a.page, b.page].map(page =>
    waitState(page, 'both cameras see the same seat transition and open door', data => {
      const animation = data.render.seatTransitions?.[id];
      return animation?.vehicleId === 'tesla-1' && animation.type === type && animation.side === side && animation.doorOpen;
    })));
  const driverBoards = doorOnBothScreens(first.id, 'enter', -1);
  await a.page.locator('#interact').click();
  await driverBoards;
  await waitState(a.page, 'the screen action seats the driver', data => at(data).seat === 'driver' && at(data).vehicleId === 'tesla-1');
  await b.page.bringToFront();
  const passengerBoards = doorOnBothScreens(second.id, 'enter', 1);
  await b.page.locator('#interact').click();
  await passengerBoards;
  await waitState(b.page, 'the screen action seats the passenger', data => at(data).seat === 'passenger' && at(data).vehicleId === 'tesla-1');
  const aligned = data => Math.abs(angleDelta(data.render.viewYaw, ride(data, 'tesla-1').yaw)) < 0.08;
  const passengerCamera = (await waitState(b.page, 'passenger camera settles after boarding', aligned)).render.viewYaw;
  const driverCamera = (await waitState(a.page, 'driver camera settles after boarding', aligned)).render.viewYaw;
  await turnCamera(a.page);
  await waitState(a.page, 'vehicle camera orbits from the driver seat', data => Math.abs(angleDelta(data.render.viewYaw, driverCamera)) > 0.3);
  assert.ok(Math.abs(angleDelta((await state(b.page)).render.viewYaw, passengerCamera)) < 0.1);
  await humanPress(a.page, 'c');
  await waitState(a.page, 'vehicle camera recenters', data => Math.abs(angleDelta(data.render.viewYaw, driverCamera)) < 0.1);

  await a.page.locator('#horn').click();
  await waitState(b.page, 'the passenger receives the horn triggered by the screen button', data => data.effects.some(effect => effect.kind === 'horn'));
  await whileTouchPressed(a.page, '[data-input="gas"]', () => waitState(b.page, 'the touchscreen throttle drives both seats forward', data =>
    ride(data, 'tesla-1').speed > 2.8));
  await whileTouchPressed(a.page, '[data-input="brake"]', () => waitState(b.page, 'holding the touchscreen brake changes to reverse', data =>
    ride(data, 'tesla-1').speed < -1));
  await waitState(b.page, 'lifting the finger releases reverse throttle', data => ride(data, 'tesla-1').throttle === 0);
  await capture([a.page, b.page], 'touch-and-cameras');
  await waitState(b.page, 'the passenger can leave the stopped Tesla', data => Math.abs(ride(data, 'tesla-1').speed) < 0.6);
  await b.page.bringToFront();
  const passengerExits = doorOnBothScreens(second.id, 'exit', 1);
  await b.page.locator('#interact').click();
  await passengerExits;
  await waitState(a.page, 'the passenger is on foot and the exit animation finishes', data =>
    !at(data, second.id).vehicleId && !data.render.seatTransitions?.[second.id]);
  await whileTouchPressed(b.page, '[data-input="roll"]', () => waitState(a.page, 'the touchscreen roll reaches the other camera', data =>
    at(data, second.id).rollUntil > data.state.cityTime));
  await waitState(b.page, 'the roll ends before the next attack', data => at(data).rollUntil <= data.state.cityTime);
  await whileTouchPressed(b.page, '[data-input="hit"]', () => waitState(a.page, 'the touchscreen attack reaches the other camera', data =>
    at(data, second.id).attack?.weapon === 'fists'));
  evidence.push({ scenario: 'touch controls, shared seats and doors, cameras, roll and attack' });
}

async function swat(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  await join(b.page);
  assert.equal(at(first).wanted, 4);
  await humanPress(a.page, 'e');
  await waitState(a.page, 'moped theft raises the suspect to the fifth star', data => at(data).vehicleId === 'moped-1' && at(data).wanted === 5);
  const response = await waitState(b.page, 'observer receives SWAT reinforcements', data => {
    const assigned = Object.values(data.state.vehicles).filter(car => car.target === first.id);
    return assigned.length >= 2 && assigned.every(car => car.unit === 'swat') && ride(data, 'police-5')?.officer?.weapon === 'rifle';
  });
  const officerId = ride(response, 'police-5').officer.id;
  assert.equal(at(response).wanted, 0);
  await waitState(b.page, 'the rifle attack reaches the observer while wanted stays personal', data =>
    data.effects.filter(event => event.kind === 'gunshot' && event.weapon === 'rifle').length >= 3 &&
    at(data).wanted === 0 && at(data).energy === 100 && at(data, first.id).energy < 90);
  const c = await pageFor(browser, 60);
  const late = await join(c.page);
  assert.equal(ride(late, 'police-5').officer.id, officerId);
  assert.equal(ride(late, 'police-5').target, first.id);
  assert.equal(at(late).wanted, 0);
  await capture([a.page, b.page], 'same-swat-response');
  evidence.push({ scenario: 'five-star SWAT reinforcement and shared rifle attack', officerId });
}

async function talgat(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  await join(b.page);
  await whileHeld(a.page, ['w'], () => waitState(b.page, 'the observer sees the champagne handed to the other player', data =>
    data.state.talgat.offer?.id === first.id && data.render.talgat?.visitor === first.id));
  await waitState(a.page, 'champagne restores the guest and causes a blackout', data =>
    at(data).blackedOut && at(data).energy === 100 && at(data).stats.drinks === 1 &&
    data.effects.some(event => event.kind === 'drink'));
  const observed = await waitState(b.page, 'the observer sees the guest pass out', data =>
    at(data, first.id).blackedOut);
  assert.equal(at(observed).intox, 0);
  assert.equal(at(observed).stats.drinks, 0);
  assert.ok(!observed.effects.some(event => event.kind === 'drink'));
  await humanPress(b.page, 'r');
  await waitState(b.page, 'the second player equips a pistol', data => at(data).weapon === 'pistol');
  await whileHeld(b.page, ['f'], () => waitState(b.page, 'the attacker sees Talgat fall', data =>
    data.state.talgat.hp === 0 && data.render.talgat?.hp === 0));
  const fight = await waitState(a.page, 'the guest sees the same knockout and arriving fans', data =>
    data.render.talgat?.hp === 0 && data.render.talgat.fans.length > 0);
  const fan = fight.render.talgat.fans[0];
  await waitState(b.page, 'the attacker sees the same fan', data => data.render.talgat?.fans.includes(fan));
  const retaliation = await waitState(a.page, 'a fan retaliates against the attacker only', data =>
    at(data, observed.id).energy < 95 && data.state.talgat.fans.some(actor => actor.punch));
  assert.equal(at(retaliation).energy, 100);
  const c = await pageFor(browser, 60);
  const late = await join(c.page);
  assert.equal(late.state.talgat.hit.time, fight.state.talgat.hit.time);
  assert.ok(!late.effects.some(event => ['drink', 'gunshot'].includes(event.kind)));
  await waitState(c.page, 'a late join renders the existing fight', data =>
    data.render.talgat?.hp === 0 && data.render.talgat.fans.includes(fan));
  await capture([a.page, b.page], 'same-talgat-encounter');
  evidence.push({ scenario: 'personal champagne and shared Talgat encounter', fan });
}

async function arrest(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  const observer = await join(b.page);
  await humanPress(a.page, 'e');
  await waitState(b.page, 'both players see the stolen moped and a patrol', data =>
    ride(data, 'moped-1').driver === first.id && ride(data, 'police-1').target === first.id);
  await waitState(b.page, 'the officer approaches the wanted player', data =>
    ride(data, 'police-1').officer?.hp > 0 && at(data, first.id).arrestTicks > 0);
  await hold(b.page, ['w'], 650);
  const outcome = await waitState(a.page, 'the wanted player is arrested', data =>
    at(data).sceneVersion > at(first).sceneVersion && at(data).wanted === 0 &&
    !at(data).vehicleId && data.effects.some(event => event.kind === 'busted'), 25_000);
  assert.equal(ride(outcome, 'moped-1').driver, '');
  const result = await waitState(b.page, 'the observer retains control during the arrest', data =>
    at(data, first.id).sceneVersion === at(outcome).sceneVersion && near(at(data), at(observer)) > 1);
  assert.equal(at(result).wanted, 0);
  assert.ok(!result.effects.some(event => event.kind === 'busted'));
  await a.page.locator('#outcome[data-kind="busted"]').waitFor({ state: 'visible', timeout: 2_500 });
  assert.equal(await a.page.locator('#outcome-title').textContent(), 'BUSTED');
  await capture([a.page, b.page], 'personal-arrest');
  await a.page.locator('#outcome').waitFor({ state: 'hidden' });
  await whileHeld(a.page, ['w'], () => waitState(a.page, 'the arrested player can walk again', data => near(at(data), at(outcome)) > 0.7));
  evidence.push({ scenario: 'BUSTED is personal and control returns after arrest' });
}

async function escape(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  await join(b.page);
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the observer sees the stolen moped and its patrol', data =>
    ride(data, 'moped-1').driver === first.id && Object.values(data.state.vehicles).some(car => car.target === first.id));
  await humanPress(a.page, 'e');
  await waitState(a.page, 'the thief dismounts at the bar entrance', data =>
    !at(data).vehicleId && at(data).interaction?.type === 'bar');
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the suspect goes indoors and the search starts', data =>
    at(data, first.id).interior === 0 && at(data, first.id).searchTime > 0 && !data.render.players[first.id]);
  const escaped = await waitState(a.page, 'the patrol ends the search and awards the escape', data =>
    at(data).wanted === 0 && at(data).score === 75 && at(data).stats.escapes === 1, 25_000);
  assert.equal(at(escaped).interior, 0);
  assert.equal(escaped.effects.filter(event => event.text?.endsWith('+75 очков')).length, 1);
  const observer = await waitState(b.page, 'the escaped player no longer has a patrol on either client', data =>
    at(data, first.id).wanted === 0 && !Object.values(data.state.vehicles).some(car => car.target === first.id));
  assert.equal(at(observer).score, 0);
  assert.equal(at(observer).stats.escapes, 0);
  await hold(a.page, ['w'], 550);
  await waitState(a.page, 'the escaped player retains control', data => near(at(data), at(escaped)) > 0.5);
  await whileHeld(a.page, ['s'], () => waitState(a.page, 'the escaped player walks to the Trump door', data =>
    at(data).interaction?.type === 'leaveBar'));
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the observer sees the escaped player return to the street', data =>
    at(data, first.id).interior === null && data.render.players[first.id]);
  evidence.push({ scenario: 'the patrol loses sight indoors and awards the escape once', points: 75 });
}

async function wreck(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  const second = await join(b.page);
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the driver takes the Tesla', data => ride(data, 'tesla-1').driver === first.id);
  await humanPress(b.page, 'Shift+e');
  await waitState(a.page, 'both players occupy the Tesla', data => ride(data, 'tesla-1').passenger === second.id);
  const fire = await whileHeld(a.page, ['w'], () => waitState(a.page, 'a wall impact ignites the Tesla', data =>
    ride(data, 'tesla-1').damage.burningAt !== undefined && data.effects.some(event => event.obstacle === 'wall')));
  const fireAt = ride(fire, 'tesla-1').damage.burningAt;
  await waitState(b.page, 'the passenger sees the same burning Tesla and can exit', data =>
    ride(data, 'tesla-1').damage.burningAt === fireAt && Math.abs(ride(data, 'tesla-1').speed) < 8.5);
  await humanPress(b.page, 'e');
  const outside = await waitState(b.page, 'the passenger escapes the burning car', data => !at(data).vehicleId);
  const outcome = await waitState(a.page, 'the explosion causes WASTED for the driver', data =>
    data.effects.some(event => event.kind === 'wasted') && at(data).sceneVersion > at(first).sceneVersion && !at(data).vehicleId);
  await a.page.locator('#outcome[data-kind="wasted"]').waitFor({ state: 'visible', timeout: 2_500 });
  assert.equal(await a.page.locator('#outcome-title').textContent(), 'WASTED');
  const witnessed = await waitState(b.page, 'the surviving passenger sees the same explosion', data =>
    ride(data, 'tesla-1').damage.explodedAt === ride(outcome, 'tesla-1').damage.explodedAt &&
    data.effects.some(event => event.kind === 'vehicleExplosion'));
  assert.equal(at(witnessed).sceneVersion, at(outside).sceneVersion);
  assert.ok(!witnessed.effects.some(event => event.kind === 'wasted'));
  await capture([a.page, b.page], 'personal-wasted');
  await a.page.locator('#outcome').waitFor({ state: 'hidden' });
  await whileHeld(a.page, ['w'], () => waitState(a.page, 'the driver can walk after respawning', data => near(at(data), at(outcome)) > 0.7));
  evidence.push({ scenario: 'shared vehicle fire and explosion with a personal WASTED outcome' });
}

async function barReaction(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  await join(b.page);
  const c = await pageFor(browser);
  await load(c.page, multiplayer);
  await humanPress(a.page, 'e');
  await a.page.locator('[data-item="beer"]').click();
  const reaction = await waitState(b.page, 'the bar reacts to the other player ordering beer', data =>
    data.effects.some(event => event.kind === 'barLaugh') && data.render.barAudience?.playerId === first.id);
  assert.equal(at(reaction).intox, 0);
  assert.equal(at(reaction).barReaction, undefined);
  await start(c.page);
  const late = await waitState(c.page, 'a late guest sees the reaction already in progress', data =>
    data.render.barAudience?.playerId === first.id);
  assert.equal(late.state.barLaughter[3].startedAt, reaction.state.barLaughter[3].startedAt);
  assert.ok(!late.effects.some(event => event.kind === 'barLaugh'));
  const [speaker, audience] = await Promise.all([a.page, b.page].map(page => waitState(page, 'all guests see the same hush', data =>
    data.effects.some(event => event.kind === 'hushLoud') && data.render.barAudience?.guest >= 0)));
  assert.equal(audience.render.barAudience.guest, speaker.render.barAudience.guest);
  assert.equal(at(speaker).barReaction?.key, 'hush');
  assert.equal(at(audience).barReaction, undefined);
  await b.page.locator('#toast').filter({ hasText: 'Тише, бля!' }).waitFor({ state: 'visible', timeout: 1_500 });
  await waitState(b.page, 'the reaction finishes for the whole bar', data =>
    !data.state.barLaughter[3] && !data.render.barAudience);
  evidence.push({ scenario: 'shared bar laughter, hush and late join without repeating the burp' });
}

async function poolFinish(browser, {
  bar = 0, name = 'Гио', opponentLabel = /Гио|Gio/, resultLabel = /Гио выиграл|Gio wins|Gio won/,
  approach = [[1397.4, 0.6, 0.35], [1396.07, -0.45, 0.2], [1396.07, -6.8, 0.35], [1399.7, -7.2, 0.4]],
} = {}) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  await join(b.page);
  await humanPress(a.page, 'e');
  await a.page.getByRole('button', { name: opponentLabel }).click();
  await waitState(a.page, 'the opponent and the full rack start at the shared table', data =>
    data.state.tables[bar]?.owner === first.id && data.state.tables[bar].opponent.name === name);
  await a.page.locator('#pool-shoot').click();
  const broken = await waitState(b.page, 'the break sinks two balls and leaves the player at the table', data => {
    const table = data.state.tables[bar];
    return table?.shots === 1 && !table.rolling && table.turn === 0 && table.balls[2].sunk && table.balls[15].sunk;
  });

  await humanPress(b.page, 'e');
  await waitState(b.page, 'the spectator enters the bar after the break', data => at(data).interior === bar);
  for (const [x, z, tolerance] of approach) await walkTo(b.page, { x, z }, tolerance);
  await waitState(b.page, 'the spectator reaches the table', data => at(data).interaction?.type === 'pool');
  await humanPress(b.page, 'e');
  await b.page.locator('#pool-right').filter({ hasText: opponentLabel }).waitFor();
  assert.deepEqual((await state(b.page)).state.tables[bar].balls, broken.state.tables[bar].balls);

  await a.page.bringToFront();
  await a.page.locator('#pool-table').focus();
  for (let step = 0; step < 19; step++) await a.page.keyboard.press('ArrowRight');
  await a.page.locator('#pool-power').press('End');
  await a.page.locator('#pool-shoot').click();
  const results = await Promise.all([a.page, b.page].map(page => waitState(page, 'the early eight ends the match', data => {
    const table = data.state.tables[bar];
    return table?.winner === 1 && table.shots === 2 && table.balls[8].sunk;
  })));
  assert.deepEqual(results[0].state.tables[bar].balls, results[1].state.tables[bar].balls);
  for (const page of [a.page, b.page]) {
    await page.locator('#pool-win-title').filter({ hasText: resultLabel }).waitFor();
  }
  await capture([a.page, b.page], `same-pool-result-${bar}`);
  evidence.push({ scenario: `spectator enters after the break and both see ${name} win the match`, shots: 2 });
}

function poolTalgat(browser) {
  return poolFinish(browser, {
    bar: 1, name: 'Талгат', opponentLabel: /Талгат|Talgat/, resultLabel: /Талгат выиграл|Talgat wins|Talgat won/,
    approach: [[1440.75, 2.4, 0.3]],
  });
}

async function phoboRoute(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  const second = await join(b.page);
  assert.equal(at(first).interior, 3);
  assert.equal(at(second).interior, 4);
  await humanPress(a.page, 'q');
  await a.page.locator('#center-route').click();
  for (const [item, completed] of [['beer', data => at(data).stats.drinks === 1],
    ['beer', data => at(data).stats.drinks === 2], ['fish', data => at(data).fish]]) {
    await humanPress(a.page, 'e');
    await a.page.locator(`[data-item="${item}"]`).click();
    await waitState(a.page, `Poddon serves ${item}`, completed);
  }
  const orders = await waitState(b.page, 'the observer sees both Poddon orders and personal intoxication', data =>
    at(data, first.id).beer && at(data, first.id).fish && at(data, first.id).intox > 40);
  assert.equal(at(orders).intox, 0);
  assert.equal(at(orders).score, 0);
  await whileHeld(a.page, ['s'], () => waitState(a.page, 'the diner reaches the Poddon door', data =>
    at(data).interaction?.type === 'leaveBar'));
  await humanPress(a.page, 'e');
  await waitState(a.page, 'the diner leaves Poddon through its street door', data => at(data).interior === null);

  await walkWaypoints(a.page, [[640, 588], [624, 602], [626, 606], [646, 628], [694, 682], [710, 702],
    [928, 700], [966, 746], [982, 760], [981.51, 761.94]]);
  await waitState(a.page, 'the diner reaches the PhoBo street entrance', data =>
    at(data).interaction?.type === 'bar' && at(data).interaction?.index === 4);
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the observer sees the diner arrive in PhoBo', data =>
    at(data, first.id).interior === 4 && data.render.players[first.id]);
  await walkTo(a.page, { x: 1560, z: 3 }, 0.35);
  await walkTo(a.page, { x: 1560, z: -4.5 }, 0.4);
  const before = await waitState(a.page, 'the upstairs PhoBo counter accepts an order', data =>
    at(data).interaction?.type === 'order' && at(data).intox > 0);
  assert.equal(at(before).score, 0);

  for (const meals of [2, 3]) {
    await humanPress(a.page, 'e');
    await a.page.locator('[data-item="pho"]').click();
    await waitState(a.page, `PhoBo completes order number ${meals - 1}`, data =>
      at(data).cucumber && at(data).stats.meals === meals && at(data).intox === 0 && at(data).score === 500);
  }
  const finish = await waitState(b.page, 'the observer sees the completed route and keeps a separate score', data =>
    at(data, first.id).cucumber && at(data, first.id).score === 500 && at(data, first.id).stats.meals === 3);
  assert.equal(at(finish).score, 0);
  assert.equal(at(finish).cucumber, false);
  assert.equal((await state(a.page)).effects.filter(event => event.text?.includes('+500 очков')).length, 1);
  await walkTo(a.page, { x: 1560, z: 5.2 }, 0.45);
  await whileHeld(a.page, ['s'], () => waitState(a.page, 'the diner returns downstairs to the PhoBo exit', data =>
    at(data).interaction?.type === 'leaveBar'));
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the observer sees the diner leave PhoBo', data =>
    at(data, first.id).interior === null && !data.render.players[first.id]);
  evidence.push({ scenario: 'Poddon to PhoBo through real city input with one achievement award', points: 500, intoxBeforePho: at(before).intox });
}

async function defense(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const c = await pageFor(browser);
  await Promise.all([a.page, b.page, c.page].map(page => load(page, multiplayer)));
  await start(a.page);
  const first = await waitState(a.page, 'the first defender joins', data => data.id && at(data));
  await start(b.page);
  const second = await waitState(b.page, 'the second defender joins', data => data.id && at(data));
  const initial = await waitState(b.page, 'the nearby defense appears in both player views', data =>
    data.render.portalTask?.portal === 1 && data.render.portalTask.kind === 'defend' && at(data, first.id).portalTask.portal === 1);
  assert.equal(initial.state.portals.task.portal, 0);
  const original = initial.state.portals.guards.filter(guard => guard.portal === 1).map(guard => guard.id);
  assert.equal(original.length, 3);
  const wave = await whileHeld(a.page, ['f'], () => waitState(b.page, 'a second shared wave replaces the first', data =>
    data.render.portalTask?.defending && data.state.portals.guards.filter(guard => guard.portal === 1).length === 4));
  const reinforcements = wave.state.portals.guards.filter(guard => guard.portal === 1).map(guard => guard.id);
  assert.ok(reinforcements.every(id => !original.includes(id)));
  assert.ok(!wave.state.portals.owned.includes(1));
  await start(c.page);
  const late = await waitState(c.page, 'a late entrant sees the active defense and its current wave', data =>
    data.render.portalTask?.portal === 1 && data.render.portalTask.defending);
  assert.deepEqual(late.state.portals.guards.filter(guard => guard.portal === 1).map(guard => guard.id), reinforcements);
  assert.ok(!late.effects.some(event => event.critterDeath || event.text?.includes('Подкрепление')));

  await hold(b.page, ['f'], 3700);
  await waitState(b.page, 'the second player takes part in the second wave', data =>
    at(data).score >= 20 && data.state.portals.guards.filter(guard => guard.portal === 1).length <= 3);
  const completed = await whileHeld(a.page, ['f'], () => waitState(a.page, 'clearing both waves captures the portal', data =>
    data.state.portals.owned.includes(1) && at(data).score >= 140 && at(data, second.id).score >= 140, 25_000));
  const watched = await waitState(c.page, 'the late entrant sees the capture', data => data.state.portals.owned.includes(1));
  assert.equal(at(watched).score, 0);
  assert.equal(at(completed).score + at(completed, second.id).score, 380);
  assert.equal(watched.effects.filter(event => event.kind === 'capture').length, 1);
  evidence.push({ scenario: 'two defense waves, late join and rewards for both contributors', combinedPoints: 380 });
}

async function portalRoute(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  await join(b.page);
  const before = await waitState(b.page, 'the second courtyard starts its own encounter', data =>
    data.state.portals.task.portal === 3 && data.render.portalTask?.portal === 0 &&
    data.state.portals.guards.filter(guard => guard.portal === 0).length === 3);
  const guards = before.state.portals.guards.filter(guard => guard.portal === 0).map(guard => guard.id);
  await hold(b.page, ['s'], 1250);
  const leg = await whileHeld(a.page, ['f'], () => waitState(b.page, 'the route advances to the existing second encounter', data =>
    data.state.portals.owned.includes(3) && data.state.portals.task.kind === 'route' && data.state.portals.task.leg === 1));
  assert.equal(leg.state.portals.task.portal, 0);
  assert.deepEqual(leg.state.portals.guards.filter(guard => guard.portal === 0).map(guard => guard.id), guards);
  assert.equal(at(leg, first.id).score, 180);
  await walkWaypoints(a.page, [[408.5, 325]]);
  const finish = await whileHeld(a.page, ['f'], () => waitState(b.page, 'both clients complete the two-leg route', data =>
    data.state.portals.owned.includes(0) && data.state.portals.task.kind !== 'route' && at(data, first.id).score === 480));
  assert.equal(at(finish).score, 0);
  assert.equal(at(finish, first.id).combo, 2);
  await waitState(a.page, 'the second capture brings up the next objective', data =>
    data.render.portalTask?.portal === finish.state.portals.task.portal && at(data).score === 480);
  evidence.push({ scenario: 'both legs of the shared portal route with an already active destination', points: 480 });
}

async function doors(browser, index, name) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  const second = await join(b.page);
  assert.equal(at(first).interaction?.index, index);
  assert.equal(at(second).interaction?.index, index);
  await humanPress(a.page, 'e');
  await waitState(b.page, 'entering through the door removes the player from the street', data =>
    at(data, first.id).interior === index && !data.render.players[first.id]);
  await humanPress(b.page, 'e');
  const inside = await waitState(a.page, 'both players see each other inside the bar', data =>
    at(data).interior === index && at(data, second.id).interior === index && data.render.players[second.id]);
  await whileHeld(a.page, ['s'], () => waitState(a.page, 'the first player walks to the exit', data =>
    at(data).interaction?.type === 'leaveBar'));
  await humanPress(a.page, 'e');
  const outside = await waitState(b.page, 'exiting removes the player from the same interior', data =>
    at(data, first.id).interior === null && !data.render.players[first.id] && at(data).interior === index);
  assert.ok(near(at(outside, first.id), at(first)) < 4);
  if (index === 1) {
    assert.equal(at(inside).talgatPoolVisit, true);
    await humanPress(a.page, 'e');
    await waitState(a.page, 'returning to Supertramp changes the billiards visit flag', data =>
      at(data).interior === 1 && !at(data).talgatPoolVisit);
  }
  evidence.push({ scenario: `${name} doors preserve visibility across interiors` });
}

async function courier(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const c = await pageFor(browser);
  const thief = await join(a.page);
  const left = await join(b.page);
  const right = await join(c.page);
  const mounted = Promise.all([a.page, b.page].map(page => waitState(page, 'both cameras see the moped mount', data => {
    const transition = data.render.seatTransitions?.[thief.id];
    return transition?.type === 'enter' && transition.vehicleId === 'moped-1';
  })));
  await humanPress(a.page, 'e');
  await mounted;
  const spill = await waitState(b.page, 'moped theft spills the courier order', data =>
    ride(data, 'moped-1').driver === thief.id && data.state.civilians.some(driver =>
      driver.vehicleId === 'moped-1' && driver.courier) && at(data).foodDrop);
  const drop = at(spill).foodDrop.id;
  await waitState(c.page, 'the second witness can reach the same order', data => at(data).foodDrop?.id === drop);
  await Promise.all([b.page, c.page].map(page => page.keyboard.press('e')));
  const result = await waitState(a.page, 'exactly one player collects the dropped order', data => {
    return !data.state.foodDrops.some(food => food.id === drop) &&
      at(data, left.id).stats.meals + at(data, right.id).stats.meals === 1;
  });
  assert.equal(ride(result, 'moped-1').driver, thief.id);
  await waitState(b.page, 'the theft and courier report increase only the thief’s wanted level', data =>
    at(data, thief.id).wanted >= 2 && at(data).wanted === 0 && at(data, right.id).wanted === 0);

  await c.context.close();
  const d = await pageFor(browser, 60);
  const late = await join(d.page);
  assert.equal(ride(late, 'moped-1').claimed, true);
  assert.ok(!late.state.foodDrops.some(food => food.id === drop));
  assert.equal(at(late).stats.meals, 0);
  evidence.push({ scenario: 'courier spills one shared meal after moped theft', drop });
}

async function reclaim(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const thief = await join(a.page);
  await join(b.page);
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the witness sees the displaced driver and the occupied car', data =>
    ride(data, 'traffic-1').driver === thief.id &&
    data.state.civilians.some(driver => driver.vehicleId === 'traffic-1' && driver.reaction === 'reclaim'));
  const returned = await waitState(b.page, 'the driver reclaims the same car and ejects the thief', data =>
    !ride(data, 'traffic-1').claimed && !ride(data, 'traffic-1').driver && !at(data, thief.id).vehicleId &&
    at(data, thief.id).sceneVersion > at(thief).sceneVersion);
  assert.equal(at(returned).wanted, 0);
  await waitState(a.page, 'the thief receives the reclaim notice', data =>
    data.effects.some(event => event.text === 'Водитель забрал свою машину'));
  evidence.push({ scenario: 'civilian driver reclaims the same car after theft' });
}

async function theft(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  const second = await join(b.page);
  await humanPress(b.page, 'e');
  await waitState(a.page, 'pickup theft assigns the parked patrol to the pickup driver', data =>
    ride(data, 'pickup-1').driver === second.id && at(data, second.id).wanted === 1 &&
    ride(data, 'police-1').target === second.id && at(data).wanted === 0);
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the stolen patrol becomes a player vehicle and stops pursuing', data =>
    ride(data, 'police-1').claimed && ride(data, 'police-1').driver === first.id &&
    !ride(data, 'police-1').target && at(data, first.id).wanted === 2 &&
    at(data).vehicleId === 'pickup-1' && at(data).wanted === 1);
  await whileHeld(a.page, ['w'], () => waitState(b.page, 'the other player sees the stolen patrol move', data =>
    ride(data, 'police-1').speed > 1.8 && data.render.vehicles['police-1']?.driver === first.id));
  await humanPress(b.page, 'e');
  await waitState(a.page, 'the pickup can be left without removing the stolen patrol', data =>
    !ride(data, 'pickup-1').driver && !at(data, second.id).vehicleId && ride(data, 'police-1').driver === first.id);
  evidence.push({ scenario: 'pickup and active patrol theft with independent wanted levels' });
}

async function weapons(browser, { weapon = 'baton', wanted = 1, patrolId = 'police-1', nextWeapon = 'pistol' } = {}) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  await Promise.all([a.page, b.page].map(page => load(page, multiplayer)));
  await start(a.page);
  const first = await waitState(a.page, 'the suspect joins on foot', data => at(data)?.wanted === wanted);
  await start(b.page);
  const second = await waitState(b.page, 'the witness joins on foot', data => at(data)?.wanted === 0);
  if (weapon === 'rifle') {
    await humanPress(a.page, 'r');
    await waitState(a.page, 'the suspect equips the pistol', data => at(data).weapon === 'pistol');
  }
  await waitState(a.page, 'the dismounted officer comes within reach', data => {
    const officer = ride(data, patrolId)?.officer;
    return officer?.exit >= 0.68 && near(at(data), officer) < 2;
  });
  const drop = await whileHeld(a.page, ['f'], () => waitState(b.page, 'a knockout drops the officer’s weapon', data =>
    data.state.weaponDrops.some(item => item.weapon === weapon), 8_000)).catch(async error => {
    const data = await state(a.page);
    const { x, z, yaw, wanted, energy, attack } = at(data);
    throw new Error(`${error.message}. Player ${JSON.stringify({ x, z, yaw, wanted, energy, attack })}, patrol ${JSON.stringify(ride(data, patrolId)?.officer)}`, { cause: error });
  });
  const item = drop.state.weaponDrops.find(item => item.weapon === weapon);
  if (at(drop).weaponDrop?.id !== item.id) await walkTo(b.page, item, 1.15);
  await waitState(b.page, 'both players can reach the same item', data =>
    at(data).weaponDrop?.id === item.id && at(data, first.id).weaponDrop?.id === item.id);
  await Promise.all([a.page, b.page].map(page => page.keyboard.press('e')));
  const collected = await waitState(b.page, 'only one player receives the weapon', data =>
    !data.state.weaponDrops.some(drop => drop.id === item.id) &&
    [at(data), at(data, first.id)].filter(player => player.weapons.includes(weapon)).length === 1);
  const secondWon = at(collected).weapon === weapon;
  const [winner, observer] = secondWon ? [b, a] : [a, b];
  const winnerId = secondWon ? second.id : first.id;
  await humanPress(winner.page, 'r');
  await waitState(observer.page, 'the winner changes weapons on both screens', data =>
    at(data, winnerId).weapon === nextWeapon);
  await humanPress(winner.page, 'Space');
  await waitState(observer.page, 'the observer sees the winner’s roll', data =>
    at(data, winnerId).rollUntil > data.state.cityTime && data.render.players[winnerId]?.rollUntil > data.state.cityTime);
  evidence.push({ scenario: `${weapon} pickup race, weapon switching and shared roll` });
}

async function profile(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const url = new URL(multiplayer);
  url.searchParams.set('lang', 'ru');
  await Promise.all([a.page, b.page].map(page => load(page, url.href)));
  const outfit = { capColor: '#e14648', jacketColor: '#578f40' };
  await a.page.locator('input[name="playerName"]').fill('Игрок_в_Тбилиси');
  for (const [part, color] of Object.entries(outfit)) {
    await a.page.locator(`[data-outfit="${part}"]`).click();
    await a.page.locator(`#outfit-palette label:has(input[value="${color}"])`).click();
  }
  await start(a.page);
  const first = await waitState(a.page, 'the named player joins the city', data => data.id && at(data));
  await start(b.page);
  const second = await waitState(b.page, 'the observer sees the name and outfit', data => {
    const player = data.render.players[first.id];
    return player?.playerName === 'Игрок_в_Тбилиси' &&
      player.capColor === outfit.capColor && player.jacketColor === outfit.jacketColor;
  });
  const observerTask = await b.page.locator('#task-detail').textContent();
  for (const id of ['vera-drive', 'heroes-drive']) {
    await humanPress(a.page, 'q');
    await a.page.locator(`#${id}`).click();
    await a.page.locator('#toast').filter({ hasText: 'Маршрут ·' }).waitFor({ state: 'visible' });
    await humanPress(a.page, 'q');
    await a.page.locator(`#${id}`).filter({ hasText: 'Завершить маршрут' }).click();
    await a.page.locator('#toast').filter({ hasText: 'Маршрут завершён' }).waitFor({ state: 'visible' });
  }
  await humanPress(a.page, 'q');
  await a.page.locator('[data-bar="0"]').click();
  await a.page.locator('#toast').filter({ hasText: 'Маршрут · Трамп' }).waitFor({ state: 'visible' });
  assert.equal(await b.page.locator('#task-detail').textContent(), observerTask);
  await humanPress(a.page, 'Escape');
  await a.page.locator('#continue').waitFor();
  const paused = await state(a.page);
  await hold(b.page, ['s'], 800);
  const active = await waitState(a.page, 'the other player walks while the pause menu is open', data =>
    near(at(data, second.id), at(paused, second.id)) > 1);
  assert.ok(near(at(active), at(paused)) < 0.1);
  await a.page.locator('#continue').click();

  const music = new Set();
  a.page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (response.ok() && /^\/audio\/radio-[^/]+\.mp3$/.test(path)) music.add(path);
  });
  const muted = page => page.evaluate(() => JSON.parse(localStorage.getItem('kuzmata.v1')).muted);
  await humanPress(a.page, 'm');
  assert.equal(await muted(a.page), false);
  assert.equal(await muted(b.page), true);
  await walkTo(a.page, ride(first, 'tesla-1'));
  await humanPress(a.page, 'e');
  await waitState(a.page, 'the named player boards the Tesla', data => at(data).vehicleId === 'tesla-1' && at(data).seat === 'driver');
  await until('the car radio loads a local track', () => music.size >= 1);
  await humanPress(a.page, 'n');
  await until('N switches to a different local radio track', () => music.size >= 2);
  await whileHeld(a.page, ['w'], () => waitState(a.page, 'the room counts the distance driven', data => at(data).stats.driven > 3));
  await humanPress(a.page, 'Escape');
  await a.page.locator('#panel-stats').click();
  await a.page.locator('#stats-detail').waitFor();
  const distanceDriven = page => page.evaluate(() => JSON.parse(localStorage.getItem('kuzmata.stats.v1')).driven);
  const saved = await distanceDriven(a.page);
  assert.ok(saved > 3);

  await load(a.page, url.href);
  assert.equal(await muted(a.page), false);
  assert.ok(await distanceDriven(a.page) >= saved);
  await start(a.page);
  const returned = await waitState(a.page, 'reload rejoins the same city with the same profile', data =>
    data.id !== first.id && at(data)?.playerName === 'Игрок_в_Тбилиси' &&
    at(data).capColor === outfit.capColor && at(data).jacketColor === outfit.jacketColor);
  assert.equal(returned.state.roomId, first.state.roomId);
  await waitState(b.page, 'the observer sees the saved profile under the new session', data =>
    data.render.players[returned.id]?.capColor === outfit.capColor && !data.state.players[first.id]);
  evidence.push({ scenario: 'personal pause, profile, stats and local radio survive normal play and reload' });
}

async function barFight(browser) {
  const a = await pageFor(browser);
  const b = await pageFor(browser);
  const first = await join(a.page);
  await join(b.page);
  await whileHeld(a.page, ['f'], () => waitState(b.page, 'the observer sees Luca hit and a guest preparing to call', data =>
    data.state.guests[1].some(guest => guest.poolPlayer?.name === 'Лука' && guest.hp === 2) &&
    data.state.guests[1].some(guest => guest.callAt !== undefined)));
  const counter = await waitState(b.page, 'a visible counterattack affects only the attacker', data =>
    at(data, first.id).barCounterHit && data.render.players[first.id]?.barCounterHit && at(data, first.id).energy < 95);
  assert.equal(at(counter).energy, 100);
  const reported = await waitState(b.page, 'the witness report raises only the attacker’s wanted level', data =>
    at(data, first.id).wanted === 1);
  assert.equal(at(reported).wanted, 0);
  assert.ok(!reported.effects.some(event => event.text === 'Посетитель вызвал полицию'));
  await waitState(a.page, 'the attacker receives the witness notice', data =>
    data.effects.filter(event => event.text === 'Посетитель вызвал полицию').length === 1);
  const luca = b.page.getByRole('button', { name: /Лука|Luka/ });
  await humanPress(b.page, 'e');
  await b.page.locator('#pool-choose').waitFor();
  assert.equal(await luca.count(), 0);
  await b.page.locator('#close').click();
  await walkTo(a.page, { x: 1439.15, z: 0 }, 0.4);
  await walkTo(a.page, { x: 1439.15, z: 4.25 }, 0.4);
  await humanPress(a.page, 'e');
  await waitState(b.page, 'the guest ends the fight when the attacker leaves', data =>
    at(data, first.id).interior === null &&
    data.state.guests[1].some(guest => guest.poolPlayer?.name === 'Лука' && guest.hp > 0 && guest.fightAt === undefined));
  await humanPress(b.page, 'e');
  await luca.waitFor();
  evidence.push({ scenario: 'shared bar fight and counterattack with an individual witness report' });
}

const scenarios = { venues, portals: portal, street, controls, swat, talgat, arrest, escape, wreck,
  'bar-reaction': barReaction, 'pool-finish': poolFinish, 'pool-talgat': poolTalgat, 'phobo-route': phoboRoute, defense, 'portal-route': portalRoute,
  supertramp: browser => doors(browser, 1, 'Supertramp'), buro: browser => doors(browser, 2, 'Buro'), courier, reclaim, weapons, profile,
  'bar-fight': barFight, theft, rifle: browser => weapons(browser, { weapon: 'rifle', wanted: 5, patrolId: 'police-5', nextWeapon: 'fists' }) };
const normalParkingScenarios = new Set(['controls', 'profile']);

async function stopPair(city) {
  if (!city || city.exitCode !== null || city.signalCode !== null) return;
  const exited = once(city, 'exit');
  city.kill('SIGTERM');
  await exited;
}

export async function runAcceptance({ browser, loopback = false, soloOnly = false, smoke = false, scenario, artifacts } = {}) {
  const externalOrigin = process.env.KUZMATA_ORIGIN;
  assert([smoke, soloOnly, scenario].filter(Boolean).length <= 1, 'Choose one scenario selector');
  assert(!scenario || Object.hasOwn(scenarios, scenario), 'Choose a supported scenario');
  const normalLayout = soloOnly || smoke;
  const transport = loopback ? 'Chromium and in-process Colyseus transport' : 'Chromium over HTTP and WebSocket';
  assert(!(loopback && externalOrigin), 'KUZMATA_ORIGIN and --browser-loopback are mutually exclusive');
  output = resolve(artifacts ?? process.env.KUZMATA_ARTIFACTS ?? 'artifacts');
  evidence.length = 0;
  problems.length = 0;
  await mkdir(output, { recursive: true });

  let pair;
  const ownsBrowser = !browser;
  const layout = normalLayout || normalParkingScenarios.has(scenario) ? undefined : scenario ?? 'fixture';
  try {
    if (loopback) {
      const { createBrowserLoopback, loopbackOrigin } = await import('./browser-loopback.mjs');
      origin = loopbackOrigin;
      browserLoopback = await createBrowserLoopback();
      await browserLoopback.selectCity(layout);
    } else {
      origin = externalOrigin ?? 'http://127.0.0.1:2767';
      if (!externalOrigin) pair = await launchPair(layout === 'fixture' ? './layout.json' : layout && `./layout-${layout}.json`);
    }
    multiplayer = new URL('/?multiplayer=1', origin).href;
    browser ??= await chromium.launch({
      headless: process.env.KUZMATA_HEADED !== '1',
      executablePath: process.env.KUZMATA_CHROMIUM || undefined,
      args: [
        '--disable-renderer-backgrounding',
        ...(process.platform === 'darwin' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']),
      ],
    });
    if (scenario) await scenarios[scenario](browser);
    else if (normalLayout) {
      await solo(browser);
      if (smoke) await normalTesla(browser, 0);
    } else {
      const { a, b, first, second } = await simultaneous(browser);
      const { driver, passenger, driverId, passengerId } = await sharedTesla(a, b, first, second);
      const { late, third } = await chase(browser, driver, passenger, passengerId);
      await collisions(driver, passenger, late, third);
      await leaveAndRejoin(browser, driver, driverId, passenger);
      for (const context of contexts) await context.close();
      if (pair) {
        await stopPair(pair);
        pair = await launchPair();
        await normalPursuit(browser);
        for (const context of contexts) await context.close();
        await stopPair(pair);
        pair = await launchPair('./layout-traffic.json');
        await trafficCollision(browser);
      } else if (browserLoopback) {
        await browserLoopback.selectCity();
        await normalPursuit(browser);
        for (const context of contexts) await context.close();
        await browserLoopback.selectCity('traffic');
        await trafficCollision(browser);
      }
      for (const context of contexts) await context.close();
      if (pair || browserLoopback) {
        for (const [name, run] of Object.entries(scenarios)) {
          if (pair) {
            await stopPair(pair);
            pair = await launchPair(normalParkingScenarios.has(name) ? undefined : `./layout-${name}.json`);
          } else await browserLoopback.selectCity(normalParkingScenarios.has(name) ? undefined : name);
          await run(browser);
          for (const context of contexts) await context.close();
        }
      }
      for (const context of contexts) await context.close();
      await solo(browser);
    }
    assert.deepEqual(problems, [], 'client errors');
    return { transport, evidence, problems };
  } catch (error) {
    problems.push(error.message);
    await capture([...contexts].flatMap(context => context.pages()), 'failure').catch(() => {});
    throw error;
  } finally {
    await writeFile(resolve(output, 'shared-city.json'), `${JSON.stringify({ transport, evidence, problems }, null, 2)}\n`);
    for (const context of contexts) await context.close();
    if (ownsBrowser) await browser?.close();
    await browserLoopback?.close();
    browserLoopback = undefined;
    await stopPair(pair);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await runAcceptance({
      loopback: process.argv.includes('--browser-loopback'),
      soloOnly: process.argv.includes('--solo'),
      smoke: process.argv.includes('--smoke'),
      scenario: Object.keys(scenarios).find(name => process.argv.includes(`--${name}`)),
    });
  } finally {
    if (output) console.log('Chromium', process.argv.includes('--browser-loopback') ? 'loopback' : 'HTTP/WS', resolve(output, 'shared-city.json'));
    for (const { scenario } of evidence) console.log('  ✓', scenario);
    for (const problem of problems) console.error('  ✗', problem);
  }
}
