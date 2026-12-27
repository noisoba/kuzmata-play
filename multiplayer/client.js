import { outfitPalette, readOutfit } from "./shared-city-outfit.js";
import { defaultServer } from "./shared-city-config.js";
import { PlayerCompass } from "./shared-city-compass.js";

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
const protocolVersion = 2;
const mapVersion = "202612271701";
const vehicleNames = { tesla: "Tesla", moped: "мопед" };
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
  vehicles = new Map();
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
    this.compass = new PlayerCompass(document.querySelector("#shared-city-compass"));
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
        players: Object.fromEntries([...city.players].map(([id, value]) => [id, { ...value }])),
        vehicles: Object.fromEntries([...city.vehicles].map(([id, value]) => [id, { ...value }])),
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

  attach(sim, { vehicleDimensions, groundAt, groundPose, clearActions }) {
    this.sim = sim;
    this.vehicleDimensions = vehicleDimensions;
    this.groundAt = groundAt;
    this.groundPose = groundPose;
    this.clearActions = clearActions;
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
    this.compass.hide();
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
        for (const id of state.removedPlayers ?? []) delete players[id];
        this.snapshot = {
          roomId: state.roomId, tick: state.tick, cityTime: state.cityTime, players,
          vehicles: { ...previous.vehicles, ...state.vehicles },
        };
      } else {
        this.snapshot = state;
      }
      this.lastPacket = performance.now();
      this.updateStatus();
    });
  }

  receiveEffect(room, effect) {
    this.defer(() => {
      if (this.room !== room) return;
      this.effects.push({ ...effect, tick: this.snapshot?.tick });
      if (this.effects.length > 50) this.effects.shift();
      if (effect.kind !== "collision") return;
      for (const id of effect.vehicles ?? []) {
        const pose = this.vehicles.get(id);
        if (pose) pose.correct = true;
      }
      if (separation(this.sim.player, effect) < 38) {
        this.sim.lastImpact = { x: effect.x, z: effect.z, time: this.sim.time };
        this.sim.emit({ kind: "crash" });
      }
    });
  }

  updateStatus() {
    const local = this.local;
    if (!local) return;
    const seat = local.seat === "passenger" ? "пассажир" : local.vehicleId ? "водитель" : "пешком";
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
    if (!player) return null;
    if (player.vehicleId) {
      const current = this.snapshot.vehicles[player.vehicleId];
      return current && Math.abs(current.speed) <= 1.8
        ? { type: "exit", label: "Выйти из транспорта" }
        : null;
    }
    const candidate = Object.entries(this.snapshot.vehicles)
      .filter(([, vehicle]) => vehicleNames[vehicle.kind] && Math.abs(vehicle.speed) < 1.8)
      .map(([vehicleId, vehicle]) => ({ vehicleId, vehicle, distance: separation(player, vehicle) }))
      .filter(({ vehicle, distance }) => distance <= 3.35)
      .filter(({ vehicle }) => !vehicle.driver || (vehicle.kind === "tesla" && !vehicle.passenger))
      .sort((a, b) => a.distance - b.distance)[0];
    if (!candidate) return null;
    const { vehicleId, vehicle } = candidate;
    const name = vehicleNames[vehicle.kind];
    return vehicle.driver
      ? { type: "ride", vehicleId, label: `Пассажир · ${name}` }
      : { type: "drive", vehicleId, label: `За руль · ${name}` };
  }

  interact(preferPassenger) {
    const action = this.action();
    if (!action) return;
    const { vehicleId } = action;
    const type = preferPassenger && this.snapshot.vehicles[vehicleId]?.kind === "tesla" ? "ride" : action.type;
    this.send("action", { type, vehicleId });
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
      brake: false,
      moveX: local.vehicleId ? 0 : input.moveX,
      moveZ: local.vehicleId ? 0 : input.moveZ,
      yaw: this.sim.footCameraYaw,
    };
    if (now >= this.sendAt) {
      this.sendAt = now + 1000 / 30;
      this.send("input", this.input);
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
      const snap = !previous || previous.correct || separation(previous, record) > 4;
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
      damage: undamaged,
    };
  }

  applySnapshot(dt, now) {
    const sim = this.sim;
    const local = this.local;
    const nextSeat = local.seat || "";
    const mode = local.vehicleId ? "car" : "foot";
    if (sim.mode !== mode || sim.sharedCitySeat !== nextSeat) {
      if (mode === "foot") {
        sim.footCameraYaw = local.yaw;
        this.cameraIdle = 0;
      }
      this.clearActions();
    }
    sim.mode = mode;
    sim.sharedCitySeat = nextSeat;
    sim.driveThrottle = this.input.throttle;
    const cityTime = this.snapshot.cityTime + clamp((now - this.lastPacket) / 1000, 0, 0.2);
    sim.time = this.initialPose ? Math.max(sim.time, cityTime) : cityTime;
    sim.wanted = local.wanted;

    this.updatePoses(this.players, this.snapshot.players, dt, now, null);
    this.updatePoses(this.vehicles, this.snapshot.vehicles, dt, now, nextSeat !== "passenger" && local.vehicleId);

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
      if (sim.cameraOrbit?.mode !== "foot" && this.cameraIdle > 0.6) {
        sim.footCameraYaw += angleDelta(sim.footCameraYaw, player.yaw) * (1 - Math.exp(-dt * 5.5));
      }
    }

    const traffic = [];
    const patrols = [];
    for (const [id, pose] of this.vehicles) {
      const index = pose.kind === "tesla" ? 0 : pose.kind === "moped" ? 1 : -1;
      if (index >= 0) {
        const vehicle = sim.vehicles[index];
        vehicle.state = this.vehiclePose(pose, vehicle.civilian);
        vehicle.previousPose = vehicle.state;
        if (id === local.vehicleId) sim.selectedVehicle = index;
      } else if (pose.kind === "police") {
        patrols.push({ ...pose, active: true, unmounted: false, retiring: false, cruising: !pose.target });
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
    sim.traffic.drivers = traffic;
    for (let index = 0; index < sim.patrols.length; index++) {
      Object.assign(sim.patrols[index], patrols[index] ?? { active: false });
    }
  }

  updateCompass(camera, look) {
    const sessionId = this.room?.sessionId;
    const player = this.players.get(sessionId);
    if (!player) return;
    const origin = this.vehicles.get(player.vehicleId) ?? player;
    this.compass.update(camera, look, origin, this.players, sessionId, this.vehicles);
  }

  drawMap(ctx, x, z) {
    for (const pose of this.vehicles.values()) {
      if (!vehicleNames[pose.kind]) continue;
      ctx.fillStyle = pose.kind === "tesla" ? "#a6eeff" : "#ffd08a";
      ctx.fillRect(x(pose.x) - 2.5, z(pose.z) - 2.5, 5, 5);
    }
    for (const [, player] of this.remotePlayers()) {
      ctx.fillStyle = "#b9ed91";
      ctx.beginPath();
      ctx.arc(x(player.x), z(player.z), 2.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  mapPanel() {
    return `<h2>Карта</h2><canvas id="city-overview" width="380" height="295" aria-label="Обзор улиц на карте"></canvas>
      <a class="map-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>`;
  }

  drawOverview(canvas, roads, bounds) {
    const ctx = canvas.getContext("2d");
    const scale = Math.min((canvas.width - 30) / (bounds.right - bounds.left), (canvas.height - 25) / (bounds.bottom - bounds.top));
    const x = value => canvas.width / 2 + (value - (bounds.left + bounds.right) / 2) * scale;
    const z = value => canvas.height / 2 + (value - (bounds.top + bounds.bottom) / 2) * scale;
    ctx.fillStyle = "#2b2237";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#77728a";
    ctx.lineCap = "round";
    for (const road of roads) {
      ctx.lineWidth = Math.max(0.85, road.width * scale);
      ctx.beginPath();
      ctx.moveTo(x(road.a.x), z(road.a.z));
      ctx.lineTo(x(road.b.x), z(road.b.z));
      ctx.stroke();
    }
    this.drawMap(ctx, x, z);
    if (this.local) {
      ctx.fillStyle = "#ff95c3";
      ctx.beginPath();
      ctx.arc(x(this.local.x), z(this.local.z), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  remotePlayers() {
    if (!this.room) return [];
    return [...this.players].filter(([id]) => id !== this.room.sessionId);
  }
}

export function sharedCityHelp() {
  return `<h2>Управление</h2>
    <div class="key-list">
      <div><span>Ходьба и вождение</span><kbd>W A S D</kbd> <kbd>↑ ↓ ← →</kbd></div>
      <div><span>Камера · два пальца по тачпаду</span><kbd>C</kbd> по центру</div>
      <div><span>Тормоз и задний ход</span><kbd>S</kbd> <kbd>↓</kbd></div>
      <div><span>Сесть или выйти после остановки</span><kbd>E</kbd></div>
      <div><span>Пассажирское место в Tesla</span><kbd>Shift</kbd> + <kbd>E</kbd></div>
      <div><span>Карта / меню</span><kbd>Q</kbd> <kbd>Esc</kbd></div>
    </div>
    <p class="mobile-note">На телефоне используй стик и кнопку действия. Если за рулём Tesla уже кто-то сидит, кнопка «Пассажир» займёт свободное место рядом.</p>
    <p class="mobile-note">Зелёные метки на компасе показывают других игроков. Верх компаса — направление камеры. Число на метке показывает, сколько игроков оказалось в одном направлении.</p>
    <p class="mobile-note">Встретьтесь у белой Tesla. Синий маркер на радаре показывает Tesla, янтарный — мопед. Сядь за руль мопеда, чтобы началась погоня. Имя игрока и цвета одежды можно выбрать на главном экране.</p>
    <button class="primary panel-primary" id="continue" type="button">Понятно <span aria-hidden="true">↗</span></button>
    <div class="panel-links"><button id="show-touch" class="secondary">Показать экранные кнопки</button></div>`;
}
