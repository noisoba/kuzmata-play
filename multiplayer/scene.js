import { readOutfit, standardOutfit } from "./shared-city-outfit.js";

const fittedLooks = new WeakMap();
const nameplates = new WeakMap();
const capShades = {
  "kuzma-cap-cloth": [0xefba04, 0xba8000, 1],
  "kuzma-cap-stitch": [0xbd7907, 9193728, 0.62],
  "kuzma-cap-underside": [0xc78a04, 0xba8000, 0.76],
};

export function applyKuzmaOutfit(actor, appearance) {
  const { capColor, jacketColor } = appearance;
  let look = fittedLooks.get(actor);
  if (!look) {
    if (capColor === standardOutfit.capColor && jacketColor === standardOutfit.jacketColor) return;
    const cap = new Set();
    actor.getObjectByName("fitted-cap")?.traverse(mesh => {
      if (mesh.material && Object.hasOwn(capShades, mesh.material.name)) cap.add(mesh.material);
    });
    const jackets = [];
    actor.traverse(mesh => {
      const original = mesh.geometry?.getAttribute("color");
      if (!original || !mesh.material?.name?.includes("original top")) return;
      mesh.geometry = mesh.geometry.clone();
      mesh.material = mesh.material.clone();
      // Retain the original quilted shading under the chosen color.
      const neutral = original.clone();
      for (let i = 0; i < neutral.count; i++) {
        const level = Math.min(1, original.getZ(i) / 0.18);
        neutral.setXYZ(i, level, level, level);
      }
      jackets.push({ mesh, original, neutral });
    });
    look = { cap, jackets };
    fittedLooks.set(actor, look);
  }
  if (look.capColor !== capColor) {
    for (const material of look.cap) {
      const [original, glow, shade] = capShades[material.name];
      if (capColor === standardOutfit.capColor) {
        material.color.setHex(original);
        material.emissive.setHex(glow);
      } else {
        material.color.set(capColor).multiplyScalar(shade);
        material.emissive.copy(material.color).multiplyScalar(0.65);
      }
    }
    look.capColor = capColor;
  }
  if (look.jacketColor !== jacketColor) {
    for (const { mesh, original, neutral } of look.jackets) {
      const classic = jacketColor === standardOutfit.jacketColor;
      mesh.geometry.setAttribute("color", classic ? original : neutral);
      mesh.material.color.set(classic ? "#ffffff" : jacketColor);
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

export function updateSharedCityActors(view, city, dt, nameRendering) {
  const actors = view.sharedCityActors ??= new Map();
  const players = new Map(city.remotePlayers());
  if (city.local) showPlayerName(view.hero, city.local.playerName || city.playerName, nameRendering);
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
    if (pose.vehicleId && !avatar) continue;
    if (!avatar) {
      avatar = view.buildSharedAvatar();
      avatar.player.traverse(mesh => { if (mesh.isMesh) mesh.castShadow = true; });
      avatar.player.name = `kuzma-${id}`;
      view.scene.add(avatar.player);
      actors.set(id, avatar);
    }
    avatar.player.visible = !pose.vehicleId;
    if (!avatar.player.visible) continue;
    applyKuzmaOutfit(avatar.player, readOutfit(pose));
    showPlayerName(avatar.player, pose.playerName, nameRendering);
    view.place(avatar.player, pose);
    avatar.player.position.y = city.groundAt(pose.x, pose.z);
    avatar.update(dt, 0, 1, 0, 0);
  }
}

export function buildMoped(vehicle, { Group, Mesh, Material, Box, Cylinder }) {
  const root = new Group();
  root.name = `moped-${vehicle.id}`;
  const paint = new Material({ color: vehicle.color, metalness: 0.28, roughness: 0.34 });
  const rubber = new Material({ color: 0x161820, roughness: 0.86 });
  const alloy = new Material({ color: 0x808990, metalness: 0.68, roughness: 0.36 });
  const headlight = new Material({ color: 0xfff0cc, emissive: 0xffedb5, emissiveIntensity: 1.8 });
  const tail = new Material({ color: 0xbc1a36, emissive: 0xca172e, emissiveIntensity: 0.8 });
  const brake = new Material({ color: 0xff204b, emissive: 0xff2041, emissiveIntensity: 2.8 });

  function box(material, width, height, depth, x, y, z, tilt = 0) {
    const mesh = new Mesh(new Box(width, height, depth), material);
    mesh.position.set(x, y, z);
    mesh.rotation.x = tilt;
    mesh.castShadow = true;
    root.add(mesh);
    return mesh;
  }

  box(paint, 0.45, 0.18, 0.86, 0, 0.44, 0.05, 0.08);
  box(paint, 0.40, 0.34, 0.58, 0, 0.61, 0.47, 0.08);
  box(paint, 0.34, 0.51, 0.21, 0, 0.75, -0.5, 0.3);
  box(rubber, 0.38, 0.12, 0.55, 0, 0.85, 0.42, 0.11);
  box(alloy, 0.075, 0.62, 0.08, 0, 0.56, -0.62, 0.3);
  box(alloy, 0.66, 0.052, 0.055, 0, 1.10, -0.54);
  box(rubber, 0.15, 0.075, 0.081, -0.29, 1.10, -0.54);
  box(rubber, 0.15, 0.075, 0.081, 0.29, 1.10, -0.54);
  box(headlight, 0.24, 0.105, 0.08, 0, 1.03, -0.65);
  const taillight = box(tail, 0.195, 0.08, 0.052, 0, 0.685, 0.77);

  const wheels = [-0.71, 0.69].map((z) => {
    const pivot = new Group();
    const axle = new Group();
    for (const [radius, width, material] of [[0.29, 0.12, rubber], [0.19, 0.132, alloy], [0.065, 0.16, rubber]]) {
      const wheel = new Mesh(new Cylinder(radius, radius, width, 16), material);
      wheel.rotation.z = Math.PI / 2;
      wheel.castShadow = true;
      axle.add(wheel);
    }
    pivot.position.set(0, 0.29, z);
    pivot.add(axle);
    root.add(pivot);
    return pivot;
  });
  return { root, wheels, brakes: [taillight], brakeLights: [tail, brake], rearWheel: 1 };
}
