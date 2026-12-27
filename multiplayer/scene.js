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

export function updateSharedCityActors(view, city, dt, sceneTools) {
  const actors = view.sharedCityActors ??= new Map();
  const players = new Map(city.remotePlayers());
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
    const visible = !pose.vehicleId || ridingMoped;
    if (!avatar && !visible) continue;
    if (!avatar) {
      avatar = view.buildSharedAvatar();
      avatar.player.traverse(mesh => { if (mesh.isMesh) mesh.castShadow = true; });
      avatar.player.name = `kuzma-${id}`;
      view.scene.add(avatar.player);
      actors.set(id, avatar);
    }
    avatar.player.visible = visible;
    if (!visible) continue;
    applyKuzmaOutfit(avatar.player, readOutfit(pose));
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
    avatar.update(dt, weapon ? 0 : attack, pose.attack?.side ?? 1, roll, 0);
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
    if (state.hitAt !== undefined && guest.hurt?.time !== state.hitAt) {
      guest.hurt = { time: state.hitAt, side: 1, from: pose };
      if (!state.hp) guest.down = { time: state.hitAt, side: 1, origin: pose, tip: pose, landing: pose, full: false };
    }
  }
}
