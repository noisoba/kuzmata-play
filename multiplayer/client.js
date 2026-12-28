import { outfitPalette, readOutfit } from "./shared-city-outfit.js";
import { defaultServer } from "./shared-city-config.js";

const outfitKey = "kuzmata.sharedCity.outfit";
const nameKey = "kuzmata.sharedCity.playerName";

function cleanName(value) {
  const allowed = value.normalize("NFC").replace(/\p{Default_Ignorable_Code_Point}|[^\p{L}\p{Nd}_-]/gu, "");
  return Array.from(allowed).slice(0, 24).join("");
}

function savedOutfit() {
  try {
    return readOutfit(JSON.parse(localStorage.getItem(outfitKey)));
  } catch {
    return readOutfit();
  }
}

const params = new URLSearchParams(location.search);
const protocolVersion = 4;
const mapVersion = "202612271701";
const vehicleNames = { tesla: "Tesla", moped: "мопед" };
const modelNames = {
  pickup: "пикап", patrol: "патрульную машину", tesla: "Tesla", camry: "Toyota Camry",
  fit: "Honda Fit", taxi: "такси", transit: "маршрутку", mercedes: "Mercedes E", bmw: "BMW 5 Series",
  forester: "Subaru Forester", prius: "Toyota Prius",
};
const zeroInput = { throttle: 0, steer: 0, brake: false, moveX: 0, moveZ: 0, yaw: 0 };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const angleDelta = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const separation = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const moped = {
  kind: "moped",
  color: 0xd42834,
};
const undamaged = Object.freeze({ total: 0, dents: { front: 0, rear: 0, left: 0, right: 0 }, wheels: 0, doors: 0 });

export function createSharedCity() {
  const modeLink = document.querySelector("#shared-city-mode");
  const playingShared = params.get("multiplayer") === "1";
  const destination = new URL(location.href);
  if (playingShared) destination.searchParams.delete("multiplayer");
  else destination.searchParams.set("multiplayer", "1");
  modeLink.href = destination.href;
  if (!playingShared) return null;
  modeLink.textContent = "Одиночная игра";
  document.body.dataset.sharedCity = "true";

  return new SharedCity();
}

class SharedCity {
  room = null;
  snapshot = null;
  connecting = false;
  effects = [];
  players = new Map();
  pedestrians = new Map();
  visiblePedestrians = {};
  visibleTalgat = null;
  visibleSeatTransitions = {};
  laughCue = null;
  vehicles = new Map();
  claimedVehicles = new Map();
  input = zeroInput;
  sendAt = 0;
  lastPacket = 0;
  cameraIdle = 0;
  lag = params.has("debug") ? clamp(Number(params.get("lag")) || 0, 0, 500) : 0;

  constructor() {
    this.outfit = savedOutfit();
    this.setupPlayerName();
    this.setupWardrobe();
    this.status = document.querySelector("#shared-city-status");
    this.retry = document.querySelector("#shared-city-retry");
    this.retry.onclick = () => this.connect();
    addEventListener("blur", () => this.stop());
    this.setStatus("Общий Тбилиси");
    this.hint = document.querySelector("#shared-city-hint");
    const city = this;
    window.kuzmataMultiplayer = Object.freeze({
      get sessionId() {
        return city.room?.sessionId;
      },
      snapshot: () => structuredClone(city.snapshot),
      effects: () => structuredClone(city.effects),
      rendered: () => ({
        cameraYaw: city.sim?.footCameraYaw,
        viewYaw: city.viewYaw?.(),
        players: Object.fromEntries([...city.players].filter(([, value]) => value.interior === city.local?.interior)),
        vehicles: Object.fromEntries([...city.vehicles].map(([id, value]) => [id, { ...value }])),
        pedestrians: structuredClone(city.visiblePedestrians),
        talgat: structuredClone(city.visibleTalgat),
        barAudience: city.barAudience(city.local?.interior),
        portalTask: city.sim?.task,
        seatTransitions: structuredClone(city.visibleSeatTransitions),
      }),
    });
  }

  setupPlayerName() {
    const field = document.getElementById("shared-city-player-name");
    const input = field.querySelector("input");
    try {
      input.value = cleanName(localStorage.getItem(nameKey) ?? "");
    } catch {
      // The name can still be entered when storage is disabled.
    }

    const update = () => {
      const clean = cleanName(input.value);
      if (clean !== input.value) {
        const caret = cleanName(input.value.slice(0, input.selectionStart)).length;
        input.value = clean;
        input.setSelectionRange(caret, caret);
      }
      this.playerName = clean;
      try {
        localStorage.setItem(nameKey, clean);
      } catch {
        // The current selection still applies.
      }
    };
    input.addEventListener("input", event => { if (!event.isComposing) update(); });
    input.addEventListener("compositionend", update);
    input.addEventListener("change", () => {
      update();
      this.send("player-name", this.playerName);
    });
    this.playerName = input.value;
    field.hidden = false;
  }

  setupWardrobe() {
    const wardrobe = document.querySelector("#shared-city-outfit");
    const palette = wardrobe.querySelector("#outfit-palette");
    const buttons = [...wardrobe.querySelectorAll("[data-outfit]")];
    let activeButton;

    for (const [family, colors] of outfitPalette) {
      for (const [index, color] of colors.entries()) {
        const label = document.createElement("label");
        const swatch = document.createElement("input");
        const square = document.createElement("span");
        swatch.type = "radio";
        swatch.name = "outfit-swatch";
        swatch.value = color;
        swatch.setAttribute("aria-label", `${family}, оттенок ${index + 1}`);
        square.style.backgroundColor = color;
        label.append(swatch, square);
        palette.append(label);
      }
    }

    function closePalette(restoreFocus = false) {
      if (!activeButton) return;
      activeButton.setAttribute("aria-expanded", "false");
      palette.hidden = true;
      if (restoreFocus) activeButton.focus();
      activeButton = undefined;
    }

    for (const button of buttons) {
      button.querySelector("span").style.backgroundColor = this.outfit[button.dataset.outfit];
      button.addEventListener("click", () => {
        if (activeButton === button) {
          closePalette();
          return;
        }
        closePalette();
        activeButton = button;
        button.setAttribute("aria-expanded", "true");
        palette.setAttribute("aria-label", button.textContent.trim());
        const current = this.outfit[button.dataset.outfit];
        for (const swatch of palette.querySelectorAll("input")) swatch.checked = swatch.value === current;
        palette.hidden = false;
        const focus = palette.querySelector(":checked") ?? palette.querySelector("input");
        focus.focus({ preventScroll: true });
      });
    }

    palette.addEventListener("change", ({ target }) => {
      if (!activeButton) return;
      this.outfit = { ...this.outfit, [activeButton.dataset.outfit]: target.value };
      activeButton.querySelector("span").style.backgroundColor = target.value;
      try {
        localStorage.setItem(outfitKey, JSON.stringify(this.outfit));
      } catch {
        // The selection still applies when storage is disabled.
      }
      this.send("outfit", this.outfit);
    });
    wardrobe.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !activeButton) return;
      event.stopPropagation();
      closePalette(true);
    });
    document.addEventListener("pointerdown", event => {
      if (!wardrobe.contains(event.target)) closePalette();
    });
    document.getElementById("start").addEventListener("click", () => closePalette());
    wardrobe.hidden = false;
  }

  attach(sim, { vehicleDimensions, groundAt, groundPose, clearActions, onRelocate, onReadyForPho, attacks, viewYaw }) {
    this.sim = sim;
    this.vehicleDimensions = vehicleDimensions;
    this.groundAt = groundAt;
    this.groundPose = groundPose;
    this.clearActions = clearActions;
    this.onRelocate = onRelocate;
    this.onReadyForPho = onReadyForPho;
    this.attacks = attacks;
    this.viewYaw = viewYaw;
    sim.sharedCity = this;
    sim.mode = "foot";
    sim.monsters = [];
    sim.portalEncounters.clear();
    sim.dormantGuards.clear();
    sim.traffic.drivers = [];
    Object.defineProperty(sim, "action", { get: () => this.action() });
    sim.vehicles.splice(1, sim.vehicles.length - 1, {
      civilian: { ...moped, id: "moped-1", dimensions: vehicleDimensions.moped },
      moped: true, state: this.vehiclePose(sim.hero, moped),
    });
  }

  setStatus(text, canRetry = false) {
    if (this.status.textContent !== text) this.status.textContent = text;
    this.status.hidden = false;
    this.retry.hidden = !canRetry;
  }

  async connect() {
    if (this.connecting || this.room) return;
    this.snapshot = null;
    this.initialPose = false;
    this.players.clear();
    this.pedestrians.clear();
    this.visibleTalgat = null;
    this.visibleSeatTransitions = {};
    this.laughCue = null;
    this.vehicles.clear();
    this.effects.length = 0;
    this.connecting = true;
    this.setStatus("Подключаемся к Тбилиси…");
    try {
      const endpoint = new URL(params.get("server") || defaultServer || location.origin, location.href);
      if (endpoint.protocol === "ws:") endpoint.protocol = "http:";
      if (endpoint.protocol === "wss:") endpoint.protocol = "https:";
      const response = await fetch(new URL("city", endpoint.href.replace(/\/?$/, "/")), {
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw new Error("Сервер города недоступен");
      const { roomId, protocolVersion: serverProtocol, mapVersion: serverMap } = await response.json();
      if (typeof roomId !== "string" || !roomId) throw new Error("Сервер не сообщил ID города");
      if (serverProtocol !== protocolVersion || serverMap !== mapVersion) {
        this.setStatus("Версия города на сервере отличается. Обнови клиент или выбери другой сервер.", true);
        return;
      }
      await import("./shared-city-sdk.js");
      const client = new globalThis.Colyseus.Client(endpoint.href);
      const room = await client.joinById(roomId, {
        ...this.outfit, playerName: this.playerName, protocolVersion, mapVersion,
      });
      room.reconnection.enabled = false;
      this.room = room;
      this.lastPacket = performance.now();
      room.onMessage("state", (state) => this.receive(room, state, false));
      room.onMessage("patch", (patch) => this.receive(room, patch, true));
      room.onMessage("effect", (effect) => this.receiveEffect(room, effect));
      room.onLeave(() => {
        if (this.room === room) this.disconnect("Связь с городом прервана");
      });
      room.onError(() => {
        if (this.room === room) this.setStatus("Ошибка связи с городом");
      });
      this.setStatus("Синхронизируем город…");
      this.send("ready");
    } catch (error) {
      this.setStatus("Не удалось подключиться к Тбилиси", true);
      console.warn("KuzmaTA: сбой подключения", error);
    } finally {
      this.connecting = false;
    }
  }

  disconnect(text) {
    this.room = null;
    this.snapshot = null;
    this.input = zeroInput;
    this.sim.cameraOrbit = null;
    this.clearActions?.();
    this.hint.hidden = true;
    this.setStatus(text, true);
  }

  defer(callback) {
    if (this.lag) setTimeout(callback, this.lag);
    else callback();
  }

  receive(room, state, partial) {
    this.defer(() => {
      if (this.room !== room) return;
      const previous = this.snapshot;
      if (previous && state.tick < previous.tick) return;
      if (partial) {
        if (!previous || state.tick === previous.tick) return;
        const players = { ...previous.players, ...state.players };
        const pedestrians = { ...previous.pedestrians, ...state.pedestrians };
        for (const id of state.removedPlayers ?? []) delete players[id];
        for (const id of state.removedPedestrians ?? []) delete pedestrians[id];
        this.snapshot = {
          roomId: state.roomId, tick: state.tick, cityTime: state.cityTime, players, pedestrians,
          vehicles: { ...previous.vehicles, ...state.vehicles },
          tables: { ...previous.tables, ...state.tables },
          portals: state.portals ?? previous.portals,
          weaponDrops: state.weaponDrops ?? previous.weaponDrops,
          foodDrops: state.foodDrops ?? previous.foodDrops,
          civilians: state.civilians ?? previous.civilians,
          guests: state.guests ?? previous.guests,
          talgat: state.talgat ?? previous.talgat,
          barLaughter: state.barLaughter ?? previous.barLaughter,
        };
      } else {
        this.snapshot = state;
      }
      this.lastPacket = performance.now();
      if (this.local) this.updateStats(this.local.stats, previous?.players[room.sessionId]?.stats);
      this.updateStatus();
    });
  }

  receiveEffect(room, effect) {
    this.defer(() => {
      if (this.room !== room) return;
      this.effects.push({ ...effect, tick: this.snapshot?.tick });
      if (this.effects.length > 50) this.effects.shift();
      if (effect.kind === "pool-sound") {
        if (this.local?.interior === effect.index) this.playPoolSound?.(effect.sound, effect.force);
        return;
      }
      if (effect.kind === "barLaugh") {
        if (effect.index !== this.local?.interior) return;
        this.laughCue = { ...effect, receivedAt: performance.now() };
      }
      if (effect.kind !== "collision") {
        if (effect.capture) this.sim.lastCapture = effect.capture;
        if (effect.critterDeath) this.sim.critterDeaths.push(effect.critterDeath);
        if (effect.kind === "hit" && effect.impact && effect.position) {
          this.sim.lastImpact = { ...effect.position, time: this.sim.time };
        }
        this.sim.emit(effect);
        return;
      }
      for (const id of effect.vehicles ?? []) {
        const pose = this.vehicles.get(id);
        if (pose) pose.correct = true;
      }
      if (this.local?.interior === null && separation(this.sim.player, effect) < 38) {
        this.sim.lastImpact = { x: effect.x, z: effect.z, time: this.sim.time };
        this.sim.emit({ kind: "crash" });
      }
    });
  }

  updateStats(current, previous) {
    const stats = this.sim.stats;
    stats.best = Math.max(stats.best, current.best);
    for (const key of ["driven", "walked", "drinks", "meals", "people", "escapes"]) {
      stats[key] += Math.max(0, current[key] - (previous?.[key] ?? 0));
    }
  }

  updateStatus() {
    const local = this.local;
    if (!local) return;
    const seat = local.seat === "passenger" ? "пассажир" : local.vehicleId ? "водитель" : local.interior !== null ? "в помещении" : "пешком";
    this.setStatus(`Тбилиси · ${Object.keys(this.snapshot.players).length} · ${seat}`);
    const instruction = local.wanted
      ? "Розыск · уйди от патруля"
      : local.seat === "passenger"
        ? "Пассажир · выход после остановки"
        : local.seat === "driver"
          ? (matchMedia("(pointer: coarse)").matches ? "Стик вниз · тормоз и задний ход" : "S или ↓ · тормоз и задний ход")
          : "";
    if (this.hint.textContent !== instruction) this.hint.textContent = instruction;
    this.hint.hidden = !instruction;
  }

  get local() {
    return this.snapshot?.players[this.room?.sessionId];
  }

  action() {
    const player = this.local;
    if (!player || player.blackedOut || player.order) return null;
    if (player.vehicleId) {
      const current = this.snapshot.vehicles[player.vehicleId];
      const burning = current?.damage.burningAt !== undefined;
      return current && current.damage.explodedAt === undefined && Math.abs(current.speed) <= (burning ? 9 : 1.8)
        ? { type: "exit", label: burning ? "Покинуть горящую машину" : "Выйти из транспорта" }
        : null;
    }
    if (player.interaction?.type === "pool" && this.snapshot.tables[player.interior]?.owner) {
      return { ...player.interaction, label: "Смотреть партию" };
    }
    if (player.foodDrop && player.interaction?.type !== "metro") {
      const { meal, id } = player.foodDrop;
      return { type: "pickupFood", id, label: `${meal.name} · +${meal.energy} энергии` };
    }
    if (player.weaponDrop && player.interaction?.type !== "metro") {
      const { weapon, id } = player.weaponDrop;
      return { type: "pickupWeapon", id, label: { baton: "Подобрать дубинку", pistol: "Подобрать пистолет", rifle: "Подобрать автомат" }[weapon] };
    }
    if (player.interaction) return player.interaction;
    if (player.interior !== null) return null;
    const candidate = Object.entries(this.snapshot.vehicles)
      .filter(([, vehicle]) => vehicle.model !== "bus" && vehicle.damage.burningAt === undefined &&
        Math.abs(vehicle.speed) < (vehicle.kind === "traffic" ? 0.8 : 1.8))
      .map(([vehicleId, vehicle]) => ({ vehicleId, vehicle, distance: separation(player, vehicle) }))
      .filter(({ vehicle, distance }) => distance <= 3.35)
      .filter(({ vehicle }) => !vehicle.driver || (vehicle.kind === "tesla" && !vehicle.passenger))
      .sort((a, b) => a.distance - b.distance)[0];
    if (!candidate) return null;
    const { vehicleId, vehicle } = candidate;
    const name = vehicleNames[vehicle.kind] ?? modelNames[vehicle.model];
    const label = !vehicle.claimed && vehicle.kind === "traffic" ? "Вытащить водителя и сесть"
      : !vehicle.claimed && ["pickup", "police"].includes(vehicle.kind) ? `Угнать ${vehicle.unit === "swat" ? "машину спецназа" : name}` : `За руль · ${name}`;
    return vehicle.driver
      ? { type: "ride", vehicleId, label: `Пассажир · ${name}` }
      : { type: "drive", vehicleId, label };
  }

  interact(preferPassenger, action = this.action()) {
    if (!action) return;
    if (action.type === "pickupWeapon" || action.type === "pickupFood") {
      this.combatAction(action.type, { id: action.id });
      return;
    }
    if (action.index !== undefined) {
      this.send("action", { type: action.type, index: action.index, sceneVersion: this.local.sceneVersion });
      return;
    }
    const { vehicleId } = action;
    const type = preferPassenger && this.snapshot.vehicles[vehicleId]?.kind === "tesla" ? "ride" : action.type;
    this.send("action", { type, vehicleId });
  }

  order(key) {
    const action = this.action();
    if (action?.type !== "order") return false;
    this.orderRequest = (this.orderRequest ?? 0) + 1;
    this.send("action", { type: "order", index: action.index, key, request: this.orderRequest, sceneVersion: this.local.sceneVersion });
    return true;
  }

  cue() {
    const action = this.action();
    if (action?.type === "pool") this.send("action", { type: "cue", index: action.index, sceneVersion: this.local.sceneVersion });
  }

  horn() {
    if (this.local?.seat === "driver") this.send("action", { type: "horn" });
  }

  combatAction(type, extra = {}) {
    if (this.local) this.send("action", { type, ...extra, sceneVersion: this.local.sceneVersion });
  }

  poolControls(index, sound, translate) {
    const sceneVersion = this.local.sceneVersion;
    this.playPoolSound = sound;
    const send = (type, data = {}) => this.send("action", { type, index, sceneVersion, ...data });
    const names = ["Гио", "Вахо", "Лука", "Клаус", "Талгат"];
    const read = () => {
      const table = this.snapshot?.tables[index];
      if (!table?.opponent) return table;
      return { ...table, opponent: { ...table.opponent, name: translate(table.opponent.name) } };
    };
    const owner = () => read()?.owner === this.room?.sessionId;
    let revision = -1;
    return {
      read, owner,
      start: opponent => send("poolStart", { opponent: names.find(name => translate(name) === opponent) ?? opponent }),
      stop: () => send("poolLeave"),
      shoot: game => send("poolShoot", {
        revision, angle: game.angle, power: game.power, calledPocket: game.calledPocket, x: game.balls[0].x, y: game.balls[0].y,
      }),
      sync(game) {
        const table = read();
        if (!table || revision === table.revision) return;
        revision = table.revision;
        const { balls, owner: _owner, revision: _revision, ...state } = table;
        Object.assign(game, state);
        balls.forEach(({ orientation, ...ball }, index) => {
          Object.assign(game.balls[index], ball);
          game.balls[index].orientation.set(...orientation);
        });
      },
    };
  }

  poolBalls(index) {
    return this.snapshot?.tables[index]?.balls.map(({ orientation: [x, y, z, w], ...ball }) => ({ ...ball, orientation: { x, y, z, w } }));
  }

  canPlayTalgat(index) {
    const encounter = this.snapshot?.talgat;
    if (index !== 1 || !encounter) return false;
    const table = this.snapshot.tables[index];
    return (table?.opponent?.name === encounter.name && table.winner === null) ||
      (encounter.hp > 0 && this.local?.talgatPoolVisit);
  }

  send(type, message) {
    const room = this.room;
    if (!room) return;
    this.defer(() => {
      if (this.room === room) room.send(type, message);
    });
  }

  stop() {
    this.input = zeroInput;
    this.send("input", zeroInput);
  }

  frame(dt, canPlay, readInput) {
    if (this.room && performance.now() - this.lastPacket > 8000) {
      const room = this.room;
      this.disconnect("Город перестал отвечать");
      void room.leave();
    }
    if (!this.local) return;
    const now = performance.now();
    const local = this.local;
    const input = canPlay ? readInput() : zeroInput;
    const driving = Boolean(local.vehicleId && local.seat !== "passenger");
    this.input = {
      throttle: driving ? input.throttle : 0,
      steer: driving ? input.steer : 0,
      brake: driving && Boolean(input.brake),
      moveX: local.vehicleId ? 0 : input.moveX,
      moveZ: local.vehicleId ? 0 : input.moveZ,
      yaw: this.sim.footCameraYaw,
      hit: !local.vehicleId && Boolean(input.hit),
    };
    if (input.roll) this.combatAction("roll");
    if (this.input.hit && !this.sentHit) this.sendAt = 0;
    if (now >= this.sendAt) {
      this.sendAt = now + 1000 / 30;
      this.send("input", this.input);
      this.sentHit = this.input.hit;
    }
    this.applySnapshot(dt, now);
  }

  updatePoses(store, records, dt, now, localVehicle) {
    for (const id of store.keys()) if (!records[id]) store.delete(id);
    for (const [id, record] of Object.entries(records)) {
      const previous = store.get(id);
      const advance = id === localVehicle && !previous?.correct
        ? clamp((now - this.lastPacket) / 1000 + (this.lag ? 0.065 : 0.025), 0, 0.14)
        : 0;
      const speed = record.speed || 0;
      const wheel = id === localVehicle ? -this.input.steer * 0.38 : (record.wheel ?? 0);
      const yaw = record.yaw + clamp(speed * wheel * advance * 0.3, -0.12, 0.12);
      const targetX = record.x - Math.sin(yaw) * speed * advance;
      const targetZ = record.z - Math.cos(yaw) * speed * advance;
      const snap = !previous || previous.correct || previous.sceneVersion !== record.sceneVersion || separation(previous, record) > 4;
      const weight = snap ? 1 : 1 - Math.exp(-dt * (id === localVehicle ? 22 : 14));
      store.set(id, {
        ...record,
        x: previous ? previous.x + (targetX - previous.x) * weight : targetX,
        z: previous ? previous.z + (targetZ - previous.z) * weight : targetZ,
        yaw: previous ? previous.yaw + angleDelta(previous.yaw, yaw) * weight : yaw,
        wheel,
        spin: ((previous?.spin ?? 0) - speed * dt / (this.vehicleDimensions[record.model]?.wheel ?? 0.34)) % (2 * Math.PI),
      });
    }
  }

  vehiclePose(pose, profile) {
    const { pitch, roll, y } = this.groundPose(pose);
    const yawSin = Math.sin(pose.yaw / 2);
    const yawCos = Math.cos(pose.yaw / 2);
    const pitchSin = Math.sin(pitch / 2);
    const pitchCos = Math.cos(pitch / 2);
    const rollSin = Math.sin(roll / 2);
    const rollCos = Math.cos(roll / 2);
    const moped = profile?.kind === "moped";
    const spin = pose.spin ?? 0;
    const spring = moped ? 0.293 : 0.28;
    return {
      ...pose,
      q: {
        x: yawCos * pitchSin * rollCos + yawSin * pitchCos * rollSin,
        y: yawSin * pitchCos * rollCos - yawCos * pitchSin * rollSin,
        z: yawCos * pitchCos * rollSin - yawSin * pitchSin * rollCos,
        w: yawCos * pitchCos * rollCos + yawSin * pitchSin * rollSin,
      },
      y: y + 0.7,
      heading: pose.yaw,
      speed: pose.speed ?? 0,
      wheel: pose.wheel ?? 0,
      spin: [spin, spin, spin, spin],
      springs: [spring, spring, spring, spring],
      brakeLights: pose.brake ?? (Math.abs(pose.speed) > 0.3 && this.input.throttle * pose.speed < 0),
      reverseLights: (pose.speed ?? 0) < -0.15,
      drift: 0,
      slip: 0,
      damage: pose.damage ?? undamaged,
    };
  }

  applySnapshot(dt, now) {
    const sim = this.sim;
    const local = this.local;
    const nextSeat = local.seat || "";
    const mode = local.vehicleId ? "car" : "foot";
    const relocated = this.initialPose && this.sceneVersion !== local.sceneVersion;
    const changedInterior = sim.barIndex !== local.interior;
    if (relocated || changedInterior || sim.mode !== mode || sim.sharedCitySeat !== nextSeat) {
      if (mode === "foot") {
        sim.footCameraYaw = local.yaw;
        this.cameraIdle = 0;
      }
      this.clearActions();
      if (relocated) this.onRelocate(changedInterior);
    }
    this.sceneVersion = local.sceneVersion;
    sim.mode = mode;
    sim.barIndex = local.interior;
    sim.sharedCitySeat = nextSeat;
    sim.driveThrottle = this.input.throttle;
    const cityTime = this.snapshot.cityTime + clamp((now - this.lastPacket) / 1000, 0, 0.2);
    sim.time = this.initialPose ? Math.max(sim.time, cityTime) : cityTime;
    sim.wanted = local.wanted;
    sim.chaseCenter = { x: local.chaseX, z: local.chaseZ };
    sim.searchTime = local.searchTime;
    sim.nearPursuerTime = local.arrestTicks / 60;
    sim.vehicleDeathAt = this.snapshot.vehicles[local.vehicleId]?.damage.explodedAt;
    sim.energy = local.energy;
    sim.intox = local.intox;
    sim.soberRate = local.soberRate;
    sim.blackedOut = local.blackedOut;
    sim.barOrder = local.order;
    sim.barReaction = local.barReaction;
    sim.lastBarCounterHit = local.barCounterHit;
    const laughter = this.snapshot.barLaughter?.[local.interior];
    const cue = this.laughCue;
    const justStarted = cue?.index === local.interior && now - cue.receivedAt < 250;
    sim.barLaughter = laughter ? {
      ...laughter, sounded: laughter.sounded || (justStarted && cue.startedAt === laughter.startedAt),
    } : justStarted ? { startedAt: cue.startedAt, sounded: true } : undefined;
    const encounter = this.snapshot.talgat;
    sim.talgatHP = encounter?.hp ?? 0;
    sim.talgatOfferAt = encounter?.offer?.id === this.room.sessionId ? encounter.offer.startedAt : undefined;
    sim.footballFans = encounter?.fans ?? [];
    sim.beforeCue = local.borrowedCue ? "fists" : undefined;
    sim.weapon = local.weapon;
    sim.collectedWeapons = new Set(local.weapons);
    sim.combo = local.combo;
    const { portals } = this.snapshot;
    const objective = local.portalTask ?? portals.task;
    sim.task = objective;
    sim.ownedPortals = new Set(portals.owned);
    sim.monsters = portals.guards.filter(guard => guard.portal === objective.portal);
    // The renderer also needs active encounters at portals other than the current objective.
    sim.portalEncounters = new Map([["shared", { monsters: portals.guards.filter(guard => guard.portal !== objective.portal) }]]);
    sim.weaponDrops = this.snapshot.weaponDrops;
    sim.foodDrops = this.snapshot.foodDrops;
    sim.fleeingDrivers = this.snapshot.civilians;
    sim.deadBartenders = new Set(this.snapshot.guests.flatMap((guests, index) => guests[0]?.hp === 0 ? [index] : []));
    sim.critterDeaths = sim.critterDeaths.filter(death => sim.time - death.time <= 2.85);
    sim.rollTimer = Math.max(0, local.rollUntil - sim.time);
    sim.rollYaw = local.rollYaw;
    sim.attackTimer = this.attackTimer(local, sim.time);
    if (local.attack) sim.attackSide = local.attack.side;
    sim.score = local.score;
    const previousStage = sim.centerStage;
    if (local.beer) sim.poddonOrders.add("beer");
    else sim.poddonOrders.delete("beer");
    if (local.fish) sim.poddonOrders.add("fish");
    else sim.poddonOrders.delete("fish");
    sim.cucumber = local.cucumber;
    if (previousStage !== "pho" && sim.centerStage === "pho" && local.interior === 3) this.onReadyForPho();

    this.updatePoses(this.players, this.snapshot.players, dt, now, null);
    this.updatePoses(this.vehicles, this.snapshot.vehicles, dt, now, nextSeat !== "passenger" && local.vehicleId);
    this.updatePoses(this.pedestrians, this.snapshot.pedestrians, dt, now, null);

    const player = this.players.get(this.room.sessionId);
    if (!this.initialPose) {
      sim.footCameraYaw = local.yaw;
      this.initialPose = true;
    }
    Object.assign(sim.hero, player);
    sim.walkAmount = player.moving ?? 0;
    sim.steppedHero = null;
    if (!local.vehicleId) {
      const walking = Math.hypot(this.input.moveX, this.input.moveZ) > 0.07;
      this.cameraIdle = walking ? 0 : this.cameraIdle + dt;
      if (sim.barIndex === null && sim.cameraOrbit?.mode !== "foot" && this.cameraIdle > 0.6) {
        sim.footCameraYaw += angleDelta(sim.footCameraYaw, player.yaw) * (1 - Math.exp(-dt * 5.5));
      }
    }

    const traffic = [];
    const patrols = [];
    const playable = sim.vehicles.slice(0, 2);
    const seenVehicles = new Set();
    for (const [id, pose] of this.vehicles) {
      const index = pose.kind === "tesla" ? 0 : pose.kind === "moped" ? 1 : -1;
      if (index >= 0) {
        const vehicle = sim.vehicles[index];
        vehicle.cityId = id;
        vehicle.state = this.vehiclePose(pose, vehicle.civilian);
        vehicle.previousPose = vehicle.state;
        if (id === local.vehicleId) sim.selectedVehicle = index;
      } else if (pose.kind === "pickup" || (pose.kind === "police" && pose.claimed) ||
          (pose.kind === "traffic" && (pose.claimed || pose.damage.burningAt !== undefined))) {
        let vehicle = this.claimedVehicles.get(id);
        if (!vehicle) {
          vehicle = { cityId: id, isPickup: pose.kind === "pickup", isPatrol: pose.kind === "police", isSwat: pose.unit === "swat" };
          if (pose.kind === "traffic") vehicle.civilian = { ...pose, id, kind: pose.model, dimensions: this.vehicleDimensions[pose.model] };
          this.claimedVehicles.set(id, vehicle);
        }
        seenVehicles.add(id);
        vehicle.state = this.vehiclePose(pose, vehicle.civilian);
        vehicle.previousPose = vehicle.state;
        if (id === local.vehicleId) sim.selectedVehicle = playable.length;
        playable.push(vehicle);
      } else if (pose.kind === "police") {
        patrols[pose.slot ?? patrols.length] = { ...pose, active: true, unmounted: false,
          retiring: pose.officer?.returningAt !== undefined, cruising: !pose.target };
      } else if (pose.kind === "traffic") {
        traffic.push({
          ...pose, ...this.groundPose(pose), id: Number(id.split("-").at(-1)), kind: pose.model,
          dimensions: this.vehicleDimensions[pose.model],
          color: pose.color ?? 0x757c87,
          busNumber: pose.busNumber ?? "301",
          steer: pose.wheel,
          braking: pose.brake ?? false,
        });
      }
    }
    sim.vehicles = playable;
    if (!local.vehicleId) sim.selectedVehicle = 0;
    for (const id of this.claimedVehicles.keys()) if (!seenVehicles.has(id)) this.claimedVehicles.delete(id);
    sim.traffic.drivers = traffic;
    for (let index = 0; index < sim.patrols.length; index++) {
      Object.assign(sim.patrols[index], { officer: undefined }, patrols[index] ?? { active: false });
    }
  }

  pedestrianInReach() {
    const player = this.local;
    if (!player || player.vehicleId || player.interior !== null) return false;
    const armed = player.weapon === "pistol" || player.weapon === "rifle";
    for (const actor of this.pedestrians.values()) {
      if (!actor.hp || separation(player, actor) >= (armed ? 14 : 1.75) || Math.abs(player.y - actor.y) > 0.8) continue;
      const direction = Math.atan2(player.x - actor.x, player.z - actor.z);
      if (Math.abs(angleDelta(player.yaw, direction)) < (armed ? 0.32 : 1.07)) return true;
    }
    return false;
  }

  attackTimer(player, time) {
    const { attack } = player;
    return attack ? Math.max(0, this.attacks[attack.weapon].duration - (time - attack.started)) : 0;
  }

  barGuests(index) {
    return this.snapshot?.guests[index] ?? [];
  }

  barAudience(index) {
    const laughter = this.snapshot?.barLaughter?.[index];
    if (!laughter) return null;
    const player = this.players.get(laughter.playerId);
    if (!player || player.interior !== index) return null;
    const reaction = player.barReaction;
    return {
      player, playerId: laughter.playerId, elapsed: this.sim.time - laughter.startedAt,
      guest: reaction?.key === "hush" ? reaction.guest : -1,
    };
  }

  cueAtTable(index) {
    return !Object.values(this.snapshot?.players ?? {}).some(player => player.interior === index && player.borrowedCue);
  }

  drawMap(ctx, x, z) {
    for (const pose of this.vehicles.values()) {
      if (!vehicleNames[pose.kind]) continue;
      ctx.fillStyle = pose.kind === "tesla" ? "#a6eeff" : "#ffd08a";
      ctx.fillRect(x(pose.x) - 2.5, z(pose.z) - 2.5, 5, 5);
    }
    for (const [, player] of this.remotePlayers()) {
      if (player.interior !== null) continue;
      ctx.fillStyle = "#b9ed91";
      ctx.beginPath();
      ctx.arc(x(player.x), z(player.z), 2.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  remotePlayers() {
    if (!this.room) return [];
    return [...this.players].filter(([id, player]) => id !== this.room.sessionId && player.interior === this.local?.interior);
  }
}
