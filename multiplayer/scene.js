import { readOutfit, standardOutfit } from "./shared-city-outfit.js";

const fittedLooks = new WeakMap();
const nameplates = new WeakMap();

export function applyKuzmaOutfit(actor, appearance) {
  const { capColor, jacketColor } = appearance;
  let look = fittedLooks.get(actor);
  if (!look) {
    const cap = actor.getObjectByName("santa-hat")?.children[0]?.material;
    const jackets = new Set();
    actor.traverse(({ material }) => {
      for (const jacket of Array.isArray(material) ? material : [material]) {
        if (jacket?.name.includes("original top")) jackets.add(jacket);
      }
    });
    look = { cap, jackets };
    fittedLooks.set(actor, look);
  }
  if (look.capColor !== capColor) {
    if (look.cap) {
      look.cap.color.set(capColor);
      look.cap.emissive.copy(look.cap.color).multiplyScalar(0.65);
    }
    look.capColor = capColor;
  }
  if (look.jacketColor !== jacketColor) {
    for (const jacket of look.jackets) {
      const tint = jacket.userData.cityJacket ??= { value: jacket.color.clone() };
      const mix = jacket.userData.cityJacketMix ??= { value: 0 };
      tint.value.set(jacketColor);
      mix.value = Number(jacketColor !== standardOutfit.jacketColor);
    }
    look.jacketColor = jacketColor;
  }
}

function removePlayerName(actor) {
  const plate = nameplates.get(actor);
  if (!plate) return;
  plate.sprite.removeFromParent();
  plate.sprite.material.map.dispose();
  plate.sprite.material.dispose();
  nameplates.delete(actor);
}

function showPlayerName(actor, playerName, { Sprite, SpriteMaterial, makeTexture }) {
  const name = playerName || "Кузьма";
  if (nameplates.get(actor)?.name === name) return;
  removePlayerName(actor);

  const width = 512;
  const height = 72;
  const map = makeTexture(width, height, context => {
    context.font = "700 36px system-ui, sans-serif";
    const textWidth = Math.min(context.measureText(name).width, width - 32);
    const x = (width - textWidth) / 2 - 12;
    context.fillStyle = "#101923eb";
    context.fillRect(x, 6, textWidth + 24, height - 12);
    context.strokeStyle = "#d5faff50";
    context.strokeRect(x, 6, textWidth + 24, height - 12);
    context.fillStyle = "#f3fbef";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(name, width / 2, height / 2, width - 32);
  });
  const sprite = new Sprite(new SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  sprite.name = "shared-city-player-name";
  sprite.position.set(0, 2.05, 0);
  sprite.scale.set(0.33 * width / height, 0.33, 1);
  actor.add(sprite);
  nameplates.set(actor, { name, sprite });
}

function activeSeatTransition(city, pose) {
  const transition = pose?.seatTransition;
  if (!transition || pose.interior !== null) return;
  const vehicle = city.vehicles.get(transition.vehicleId);
  const elapsed = city.sim.time - transition.startedAt;
  if (!vehicle || elapsed < 0 || elapsed >= transition.duration || Math.abs(vehicle.speed) > 2 ||
      vehicle.damage.explodedAt !== undefined) return;
  return { ...transition, vehicle, elapsed };
}

function drawSeatTransition(view, city, avatar, pose, transition, dt, tools) {
  const { type, elapsed, duration, vehicleId, outside, side, width, mopedFrom, vehicle } = transition;
  const entering = type === "enter";
  if (mopedFrom && tools.mopedModel) {
    avatar.player.visible = true;
    avatar.poseWeapon(undefined, 0, false, 0);
    if (entering) tools.placeMopedRider(avatar, tools.mopedModel, vehicle.wheel);
    else {
      view.place(avatar.player, pose);
      avatar.player.position.y = pose.y;
      avatar.update(dt, 0, 1, 0, 0);
    }
    tools.poseMopedTransition(avatar, mopedFrom, elapsed, entering);
    return false;
  }
  const index = city.sim.vehicles.findIndex(candidate => candidate.cityId === vehicleId);
  const record = city.sim.vehicles[index];
  if (!record) return;
  const model = index === 0 ? view.car : record.isPickup ? view.pickup.truck :
    record.isPatrol ? view.stolenCars[index - 1]?.model : view.claimedTraffic.get(record)?.model.root;
  if (!model) return;
  avatar.player.visible = true;
  avatar.poseWeapon(undefined, 0, false, 0);
  const { smoothstep, lerp, offsetVehicle, wrapAngle } = tools;
  const progress = entering ? elapsed / duration : 1 - elapsed / duration;
  const approach = smoothstep(progress, 0, 0.34);
  const sit = smoothstep(progress, 0.42, 0.96);
  const outsideDoor = offsetVehicle(vehicle, side * (width + 0.51), -0.4);
  const seat = offsetVehicle(vehicle, side * width * 0.42, -0.4);
  const x = lerp(lerp(outside.x, outsideDoor.x, approach), seat.x, sit);
  const z = lerp(lerp(outside.z, outsideDoor.z, approach), seat.z, sit);
  const step = record.isPickup ? 0.34 : 0.23;
  const yaw = outside.yaw + wrapAngle(vehicle.yaw + side * Math.PI / 2 - outside.yaw) * approach;
  avatar.player.position.set(x, lerp(city.groundAt(x, z), model.position.y + step, sit), z);
  avatar.player.rotation.set(0, yaw + wrapAngle(vehicle.yaw - yaw) * sit, 0);
  const door = smoothstep(progress, 0.2, 0.46) * (1 - smoothstep(progress, 0.81, 1));
  if (progress < 0.34) avatar.update(dt, 0, 1, 0, 0);
  else avatar.boardVehicle(side, smoothstep(progress, 0.39, 0.78), Math.sin(Math.PI * sit), step, door);
  view.drawVehicleDoor(model, side, door);
  view.sharedSeatDoors.push({ model, side });
  return door > 0.05 && Boolean(model.getObjectByName(`boarding-door-${side}`));
}

export function updateSharedCityActors(view, city, dt, sceneTools) {
  const actors = view.sharedCityActors ??= new Map();
  const players = new Map(city.remotePlayers());
  for (const { model, side } of view.sharedSeatDoors ?? []) view.drawVehicleDoor(model, side, 0);
  view.sharedSeatDoors = [];
  city.visibleSeatTransitions = {};
  const animateSeat = (id, avatar, pose, transition) => {
    const doorOpen = drawSeatTransition(view, city, avatar, pose, transition, dt, sceneTools);
    if (doorOpen === undefined) return false;
    const { type, vehicleId, side } = transition;
    city.visibleSeatTransitions[id] = { type, vehicleId, side, doorOpen };
    return true;
  };
  const localId = city.room?.sessionId;
  const local = city.players.get(localId);
  const localTransition = activeSeatTransition(city, local);
  if (localTransition) animateSeat(localId, view.human, local, localTransition);
  if (city.local) showPlayerName(view.hero, city.local.playerName || city.playerName, sceneTools);
  else removePlayerName(view.hero);
  for (const [id, avatar] of actors) {
    if (!players.has(id)) {
      removePlayerName(avatar.player);
      avatar.player.removeFromParent();
      actors.delete(id);
    }
  }
  for (const [id, pose] of players) {
    let avatar = actors.get(id);
    const vehicle = city.vehicles.get(pose.vehicleId);
    const ridingMoped = vehicle?.kind === "moped" && Boolean(sceneTools.mopedModel);
    const transition = activeSeatTransition(city, pose);
    const visible = !pose.vehicleId || ridingMoped;
    if (!avatar && !visible && !transition) continue;
    if (!avatar) {
      avatar = view.buildSharedAvatar();
      avatar.player.traverse(mesh => { if (mesh.isMesh) mesh.castShadow = true; });
      avatar.player.name = `kuzma-${id}`;
      view.scene.add(avatar.player);
      actors.set(id, avatar);
    }
    applyKuzmaOutfit(avatar.player, readOutfit(pose));
    if (transition && animateSeat(id, avatar, pose, transition)) {
      showPlayerName(avatar.player, pose.playerName, sceneTools);
      continue;
    }
    avatar.player.visible = visible;
    if (!visible) continue;
    if (ridingMoped) {
      removePlayerName(avatar.player);
      sceneTools.placeMopedRider(avatar, sceneTools.mopedModel, vehicle.wheel);
      continue;
    }
    showPlayerName(avatar.player, pose.playerName, sceneTools);
    view.place(avatar.player, pose);
    avatar.player.position.y = sceneTools.floorAt ? sceneTools.floorAt(pose) : pose.y;
    const time = city.sim.time;
    const attack = city.attackTimer(pose, time);
    const roll = Math.max(0, pose.rollUntil - time);
    const weapon = pose.weapon === "fists" ? undefined : pose.weapon;
    const hit = pose.barCounterHit;
    const stagger = hit && time - hit.time < 0.35 ? { elapsed: time - hit.time, side: hit.side, fall: 0 } : undefined;
    avatar.update(dt, weapon ? 0 : attack, pose.attack?.side ?? 1, roll, 0, stagger);
    avatar.poseWeapon(weapon, attack && pose.attack ? time - pose.attack.started : 0, false, 0);
    const { order } = pose;
    const progress = order ? (city.sim.time - order.startedAt) / sceneTools.menu[order.key].duration : 0;
    avatar.poseOrder(order?.key, progress, pose.barReaction, time);
  }
}

export function updateBarGuests(people, records) {
  for (const state of records) {
    const guest = people.occupants[state.id];
    if (!guest) continue;
    const pose = { x: state.x, z: state.z, yaw: state.yaw };
    Object.assign(guest.position, pose);
    guest.floor = state.floor;
    guest.hp = state.hp;
    const { fightAt, callAt, counter, hitSide = 1 } = state;
    guest.fight = state.hp && (fightAt !== undefined || callAt !== undefined) ? {
      response: fightAt === undefined ? "cover" : "defend",
      startedAt: fightAt ?? callAt - 3.3,
      callAt,
    } : undefined;
    guest.counterattack = counter;
    if (state.hitAt !== undefined && guest.hurt?.time !== state.hitAt) {
      guest.hurt = { time: state.hitAt, side: hitSide, from: pose };
      if (!state.hp) guest.down = { time: state.hitAt, side: hitSide, origin: pose, tip: pose, landing: pose, full: false };
    }
  }
}

export function updateSharedTalgat(view, city, dt, hidden) {
  const encounter = city.snapshot?.talgat;
  const { player, time } = city.sim;
  const { offer } = encounter ?? {};
  const localOffer = offer?.id === city.room?.sessionId;
  const recipient = offer && (localOffer ? view.human : view.sharedCityActors?.get(offer.id));
  const subject = recipient ? city.players.get(offer.id) ?? player : player;
  const group = view.drawTalgat.poolGuest.player.parent;
  hidden ||= !encounter || Math.hypot(player.x - encounter.position.x, player.z - encounter.position.z) >= 34;
  view.drawTalgat({
    time, player: subject, talgatHP: encounter?.hp, talgatHit: encounter?.hit,
    talgatOfferAt: recipient ? offer.startedAt : undefined, footballFans: encounter?.fans ?? [],
  }, dt, hidden, view.camera, recipient);
  city.visibleTalgat = group.visible ? {
    hp: encounter.hp,
    visitor: recipient ? offer.id : null,
    fans: group.children.filter(actor => actor.visible && actor.name.startsWith("football-fan-")).map(actor => actor.name),
  } : null;
}

export function updateSharedPedestrians(view, city, dt, hidden, placeFallen) {
  const walkers = view.pedestrians.walkers;
  // The first six native appearances are available on desktop and on touch devices.
  const slots = view.sharedPedestrianModels ??= walkers.slice(0, 6).map(({ character }, skin) => ({ character, skin }));
  const hero = city.sim.player;
  const nearby = hidden || !city.local ? [] : [...city.pedestrians].map(([id, pose]) => ({
    id, pose, distance: Math.hypot(hero.x - pose.x, hero.z - pose.z),
  })).filter(actor => actor.distance < 62).sort((a, b) => a.distance - b.distance).slice(0, walkers.length);
  const active = new Set(nearby.map(actor => actor.id));
  for (const slot of slots) {
    if (active.has(slot.id)) continue;
    slot.id = undefined;
    slot.character.player.visible = false;
  }

  const time = city.sim.time;
  const visible = {};
  for (const { id, pose } of nearby) {
    let slot = slots.find(model => model.id === id);
    if (!slot) {
      const skin = Number(id) % 6;
      slot = slots.find(model => model.skin === skin && model.id === undefined);
      if (!slot) {
        const character = walkers[skin].character.makeSharedCopy();
        view.scene.add(character.player);
        slot = { character, skin };
        slots.push(slot);
      }
      slot.id = id;
      slot.character.reset();
    }
    const { character } = slot;
    character.player.visible = true;
    const down = pose.downAt !== undefined;
    const elapsed = Math.max(0, time - (pose.downAt ?? pose.hitAt ?? -Infinity));
    const fall = down ? Math.min(1, elapsed / 0.55) : 0;
    if (down) placeFallen(character.player, pose, fall, 1, 0.027);
    else {
      character.player.position.set(pose.x, pose.y, pose.z);
      character.player.rotation.set(0, pose.yaw, 0, "YXZ");
    }
    const punch = Math.max(0, 0.34 - (time - (pose.punchAt ?? -Infinity)));
    character.update(dt, punch, 1, 0, 0, down || elapsed < 0.3 ? { elapsed, side: 1, fall, collapse: Number(down) } : undefined);
    const callTime = time - (pose.callAt ?? Infinity);
    character.posePhone(!down && callTime >= -1.3 && callTime < 1.55 ? callTime : undefined);
    visible[id] = { x: pose.x, z: pose.z, yaw: pose.yaw, hp: pose.hp };
  }
  city.visiblePedestrians = visible;
}
