import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const project = fileURLToPath(new URL("../", import.meta.url));
const destination = resolve(process.argv[2] ?? resolve(project, "dist"));
if (destination === resolve(project)) throw new Error("Specify an output directory outside the game assets.");
const gameAssets = ["assets", "audio", "models", "textures", "credits.txt", "favicon.svg", "manifest.webmanifest"];
const entry = "assets/main-CL5HnG-Q.js";
const renderer = "assets/render-BbNimlkv.js";
const simulation = "assets/simulation-3mzWs_T5.js";
const sdkDirectory = "node_modules/@colyseus/sdk/dist";

function replaceOnce(source, marker, replacement) {
  const offset = source.indexOf(marker);
  if (offset < 0 || source.indexOf(marker, offset + marker.length) >= 0) {
    throw new Error(`The KuzmaTA 0.75 build hook is missing or ambiguous: ${marker}`);
  }
  return source.slice(0, offset) + replacement + source.slice(offset + marker.length);
}

async function verifiedAsset(path, sha256) {
  const file = await readFile(resolve(project, path));
  if (createHash("sha256").update(file).digest("hex") !== sha256) {
    throw new Error(`The base game changed: ${path}. Recheck the multiplayer hooks for this version.`);
  }
  return file.toString("utf8");
}

const [entrySource, renderSource, simulationSource, audioFiles] = await Promise.all([
  verifiedAsset(entry, "cc84d32fc211061671e4927eba6aad71d443f6c9adc9ec50e5afeddb79dfbe9b"),
  verifiedAsset(renderer, "0aa0912b3ba2052608d05f62e9066ad6dd4152d17f188d082664c1612a1db9aa"),
  verifiedAsset(simulation, "cdf924e2d0a32239951c6367fa66b11ffc750941fe9b027b7a00253f8fdc1ae3"),
  readdir(resolve(project, "audio")),
  verifiedAsset("assets/index-CkcavZbO.js", "a1ee525b77a4cf4938c6e9600575543a4bb8e7791864a74c9ee9fe876fc4031e"),
]);

const entryHooks = [
  // Reuse the same action for keyboard and touch, with an explicit passenger choice on desktop.
  ["function T0(){if(!C1.active())return;", "function T0(ride){if(!C1.active())return;if(sharedCity){sharedCity.interact(ride===true);return;}"],
  ["this.command(n.code)", "this.command(n.code,n.shiftKey)"],
  ["C1.command=e=>{", "C1.command=(e,shift)=>{"],
  ["e===`KeyE`&&T0()", "e===`KeyE`&&T0(shift)"],
  ["function b0(){u0(", "function b0(){if(sharedCity){u0(e(`ПАМЯТКА`),sharedCityHelp());Q(`continue`).onclick=()=>u1.close();Q(`show-touch`).onclick=()=>{C1.showTouchControls(),u1.close()};return;}u0("],
  ['${e(`Движение / вождение`)}</span><kbd>W A S D</kbd> <kbd>↑ ↓ ← →</kbd></div>',
    '${e(`Движение / вождение`)}</span><kbd>W A S D</kbd> <kbd>↑ ↓ ← →</kbd></div><div><span>${document.documentElement.lang===`en`?`Camera · two-finger scroll`:`Камера · два пальца по тачпаду`}</span><kbd>C</kbd> ${document.documentElement.lang===`en`?`recenter`:`по центру`}</div>'],
  ["function C0(){let t=x0()", "function C0(){if(sharedCity){u0(e(`ТБИЛИСИ`),sharedCity.mapPanel());sharedCity.drawOverview(Q(`city-overview`),A,Oe);return;}let t=x0()"],
  ["function u0(e,t,n=!1){t0()", "function u0(e,t,n=!1){sharedCity?.stop();t0()"],
  ["document.hidden?(S1.setActive(!1),C1.reset()", "document.hidden?(sharedCity?.stop(),S1.setActive(!1),C1.reset()"],

  // Wait for the full scene in multiplayer and let the room own simulation.
  ["a1.disabled=!1;let[n,a]=await Promise.all", "a1.disabled=!!sharedCity;let[n,a]=await Promise.all"],
  ["import(`./simulation-3mzWs_T5.js`).then(e=>e.t)", "import(`./simulation-3mzWs_T5.js`).then(e=>[e.Simulation,e.i])"],
  ["async([{Simulation:e},{default:n}])=>(await n.init(),new e(c0,!t))",
    "async([[e,vehicleDimensions],{default:n}])=>{await n.init();const sim=new e(c0,!t);sharedCity?.attach(sim,{vehicleDimensions,groundAt:(x,z)=>Ot({x,z}),groundPose:Le,clearActions:()=>C1.clearActions(!0)});return sim;}"],
  ["A1.start(j1?.stats??$.stats),S1.unlock()", "!sharedCity&&A1.start(j1?.stats??$.stats),S1.unlock()"],
  ["C1.reset(),z1?.quest?", "C1.reset(),sharedCity?.connect(),sharedCity?void 0:z1?.quest?"],
  ["let n=R1>=L1;if(n){", "let n=R1>=L1;if(sharedCity){sharedCity.frame(t,C1.active(),()=>C1.read());}else if(n){"],
  ["A0=M1.canHitPedestrian($),N0()", "A0=!sharedCity&&M1.canHitPedestrian($),N0()"],
  ["e.button===0&&C1.active()&&(i($.attackWeapon)", "e.button===0&&!sharedCity&&C1.active()&&(i($.attackWeapon)"],
  ["var A1=F_(O1.best,t)", "var A1=F_(O1.best,t||!!sharedCity)"],

  // Only the active outdoor scene consumes trackpad scrolling.
  ["`KeyH`,`KeyM`,`KeyN`,`Escape`", "`KeyH`,`KeyM`,`KeyN`,`KeyC`,`Escape`"],
  ["e===`KeyE`&&T0(shift),", "e===`KeyE`&&T0(shift),e===`KeyC`&&!j1&&$.barIndex===null&&recenterWheelCamera($),"],
  ["if(M1.canvas.addEventListener(`pointerdown`", "if(bindWheelCamera(M1.canvas,()=>C1.active()&&!j1&&$.barIndex===null&&!$.vehicleTransition&&(!sharedCity||sharedCity.local)?$:null),M1.canvas.addEventListener(`pointerdown`"],
  ["M1.draw($,b(r/1e3,0,.08),!1,R1,c/s)", "($.cameraOrbit&&($.cameraOrbit.mode!==$.mode||$.barIndex!==null)&&($.cameraOrbit=null),M1.draw($,b(r/1e3,0,.08),!1,R1,c/s))"],

  // Keep the new road map and patrol display, using network positions for the playable vehicles and players.
  ["for(let[i,s]of Ee.entries())", "sharedCity?.drawMap(t,a,o);if(!sharedCity)for(let[i,s]of Ee.entries())"],
  ["let s=z1?.target??e.target,c=a(s.x)", "if(!sharedCity){let s=z1?.target??e.target,c=a(s.x)"],
  ["t.fillRect(-3.5,-3.5,7,7),t.restore(),t.translate(76,76)", "t.fillRect(-3.5,-3.5,7,7),t.restore();}t.translate(76,76)"],
  ["e.wanted?65/e.chaseRadius:1.05", "!sharedCity&&e.wanted?65/e.chaseRadius:1.05"],
  ["t.stroke()),e.wanted){", "t.stroke()),!sharedCity&&e.wanted){"],

  // A static checkout can have only the local portion of the game's audio library.
  ["}],R_=class{ctx;output;remaining", "}].filter(e=>availableAudio.has(e.file+`.mp3`)),R_=class{ctx;output;remaining"],
  ["let e=this.remaining.filter(e=>e!==this.last)", "let e=this.remaining.length>1?this.remaining.filter(e=>e!==this.last):this.remaining"],
  ["this.scope===`game`&&(this.radio=new R_", "this.scope===`game`&&L_.length>0&&(this.radio=new R_"],
  ["let t=j1||B_($);j1&&P0(j1)", "let t=L_.length>0&&(j1||B_($));j1&&P0(j1)"],
  ["async load(e,t,n){try{let r=await fetch(`./audio/`+t", "async load(e,t,n){if(!availableAudio.has(t.split(`?`)[0]))return;try{let r=await fetch(`./audio/`+t"],
  ["e.barIndex===null&&e.wanted>0&&e.patrols.forEach", "e.barIndex===null&&(e.sharedCity||e.wanted>0)&&e.patrols.forEach"],
];

const rendererHooks = [
  // Reuse the game's follow camera, including vehicle smoothing and scenery avoidance.
  ["let h=f?n.yaw:e.footCameraYaw,g=", "const orbit=!l&&e.cameraOrbit?.mode===e.mode?e.cameraOrbit:null;let h=f?n.yaw+(orbit?.yaw??0):e.footCameraYaw,g="],
  ["if(D.y-=(l?.18:.69)*g", "if(orbit?.pitch)D.y=Math.max(o(D)+.8,D.y+Math.tan(orbit.pitch)*this.cameraDistance);if(D.y-=(l?.18:.69)*g"],
  ["this.camera.lookAt(this.look),this.readyCamera=!0", "this.camera.lookAt(this.look),e.sharedCity?.updateCompass(this.camera.position,this.look),this.readyCamera=!0"],

  // Native 0.75 Kuzma model, winter hat, and quilted jacket for each player.
  ["function wd(e,t,n,r){", "function wd(e,t,n,r,sharedAvatar=false){"],
  ["g=n?void 0:h(Ti(i))", "g=n||sharedAvatar?void 0:h(Ti(i))"],
  ["this.makePoolHero=()=>wd(n.scene,n.animations,void 0,d)", "this.buildSharedAvatar=()=>wd(n.scene,n.animations,void 0,d,!0),this.makePoolHero=()=>wd(n.scene,n.animations,void 0,d)"],
  ["t.onBeforeCompile=e=>{e.vertexShader=`attribute vec3 panel; varying vec3 coat;",
    "t.onBeforeCompile=e=>{e.uniforms.cityJacket=t.userData.cityJacket??={value:t.color.clone()};e.uniforms.cityJacketMix=t.userData.cityJacketMix??={value:0};e.vertexShader=`attribute vec3 panel; varying vec3 coat;"],
  ["e.fragmentShader=`varying vec3 coat;", "e.fragmentShader=`varying vec3 coat;\nuniform vec3 cityJacket;uniform float cityJacketMix;"],
  ["vec3(.045,.224,.54),blue", "mix(vec3(.045,.224,.54),cityJacket,cityJacketMix),blue"],
  ["this.garageCarTemplate.visible=n,this.car.visible=!n&&!l;", "this.pickup.truck.visible=!e.sharedCity,this.garageCarTemplate.visible=n,this.car.visible=!n&&!l;"],
  ["this.pedestrians.update(e,t,n||l,this.camera)", "this.pedestrians.update(e,t,n||l||!!e.sharedCity,this.camera)"],
  ["i.group.visible=!n&&(t?r===0:!e.ownedPortals.has(r))", "i.group.visible=!e.sharedCity&&!n&&(t?r===0:!e.ownedPortals.has(r))"],
  ["this.marker.visible=!t&&!n&&", "this.marker.visible=!e.sharedCity&&!t&&!n&&"],
  ["let m=f?n:i;if(this.stageLight.position", "let m=f?(e.sharedCitySeat===`passenger`?K(n,.55,.18):n):i;if(this.stageLight.position"],
  ["this.skyDome.position.copy(this.camera.position),!this.sun.castShadow",
    "this.skyDome.position.copy(this.camera.position),e.sharedCity&&(applyKuzmaOutfit(n?this.stageHero:this.hero,e.sharedCity.outfit),!n&&updateSharedCityActors(this,e.sharedCity,t,{...sharedNameRendering,mopedModel:this.claimedTraffic.get(e.vehicles[1])?.model.root,placeMopedRider:Df})),!this.sun.castShadow"],
];

let html = await readFile(resolve(project, "index.html"), "utf8");
html = replaceOnce(html, "</head>", '  <link rel="stylesheet" href="./assets/shared-city.css">\n</head>');
html = replaceOnce(html, 'href="./play/?multiplayer=1"', 'href="?multiplayer=1"');
html = replaceOnce(html, '<section id="hud" hidden aria-label="Игровой интерфейс">', `<section id="hud" hidden aria-label="Игровой интерфейс">
      <div id="shared-city-compass" role="group" aria-label="Компас игроков" hidden>
        <div class="compass-dial">
          <span class="compass-cardinal" data-direction="north" aria-hidden="true">N</span>
          <span class="compass-cardinal" data-direction="east" aria-hidden="true">E</span>
          <span class="compass-cardinal" data-direction="south" aria-hidden="true">S</span>
          <span class="compass-cardinal" data-direction="west" aria-hidden="true">W</span>
          <div class="compass-players"></div>
        </div>
        <div class="compass-nearby" role="img" hidden>
          <span lang="ru">Рядом</span><span lang="en">Nearby</span> <b></b>
        </div>
      </div>`);
html = replaceOnce(html, '<div class="intro-buttons">', `<label id="shared-city-player-name" hidden>
          <span>Имя игрока</span>
          <input type="text" name="playerName" placeholder="Кузьма" autocomplete="off" autocapitalize="off" spellcheck="false"
            title="До 24 символов. Буквы, цифры, дефис и подчёркивание.">
        </label>
        <fieldset id="shared-city-outfit" hidden>
          <legend>Одежда Кузьмы</legend>
          <button type="button" data-outfit="capColor" aria-expanded="false" aria-controls="outfit-palette">Шапка <span aria-hidden="true"></span></button>
          <button type="button" data-outfit="jacketColor" aria-expanded="false" aria-controls="outfit-palette">Куртка <span aria-hidden="true"></span></button>
          <div id="outfit-palette" role="radiogroup" hidden></div>
        </fieldset>
        <div class="intro-buttons">`);
html = replaceOnce(html, '<div id="world"></div>',  `<div id="world"></div>
    <div id="shared-city-connection">
      <output id="shared-city-status" aria-live="polite" hidden></output>
      <button id="shared-city-retry" type="button" hidden>Подключиться снова</button>
      <span id="shared-city-hint" hidden></span>
    </div>`);

const patchedEntry = entryHooks.reduce(
  (source, [marker, replacement]) => replaceOnce(source, marker, replacement),
  'import {createSharedCity,sharedCityHelp} from "./shared-city-client.js";\n' +
  'import {bindWheelCamera,recenterWheelCamera} from "./shared-city-camera.js";\n' +
  `const sharedCity=createSharedCity();\nconst availableAudio=new Set(${JSON.stringify(audioFiles.sort())});\n` + entrySource,
);
const patchedRenderer = rendererHooks.reduce(
  (source, [marker, replacement]) => replaceOnce(source, marker, replacement),
  'import {applyKuzmaOutfit,updateSharedCityActors} from "./shared-city-scene.js";\n' +
  'const sharedNameRendering={Sprite:ct,SpriteMaterial:ne,makeTexture:k};\n' + renderSource,
);
const patchedSimulation = replaceOnce(simulationSource,
  "else if(this.barIndex===null&&(this.footCameraIdle+=t,this.footCameraIdle>.6))",
  'else if(this.cameraOrbit?.mode!=="foot"&&this.barIndex===null&&(this.footCameraIdle+=t,this.footCameraIdle>.6))');

await mkdir(destination, { recursive: true });
await Promise.all(gameAssets.map((path) => cp(resolve(project, path), resolve(destination, path), { recursive: true })));
await Promise.all([
  writeFile(resolve(destination, "index.html"), html),
  writeFile(resolve(destination, entry), patchedEntry),
  writeFile(resolve(destination, renderer), patchedRenderer),
  writeFile(resolve(destination, simulation), patchedSimulation),
  copyFile(resolve(project, "multiplayer/camera.js"), resolve(destination, "assets/shared-city-camera.js")),
  copyFile(resolve(project, "multiplayer/client.js"), resolve(destination, "assets/shared-city-client.js")),
  copyFile(resolve(project, "multiplayer/compass.js"), resolve(destination, "assets/shared-city-compass.js")),
  writeFile(resolve(destination, "assets/shared-city-config.js"),
    `export const defaultServer = ${JSON.stringify(process.env.KUZMATA_PUBLIC_SERVER ?? "")};\n`),
  copyFile(resolve(project, "multiplayer/outfit.js"), resolve(destination, "assets/shared-city-outfit.js")),
  copyFile(resolve(project, "multiplayer/scene.js"), resolve(destination, "assets/shared-city-scene.js")),
  copyFile(resolve(project, "multiplayer/styles.css"), resolve(destination, "assets/shared-city.css")),
  copyFile(resolve(project, sdkDirectory, "colyseus.js"), resolve(destination, "assets/shared-city-sdk.js")),
  copyFile(resolve(project, sdkDirectory, "colyseus.js.map"), resolve(destination, "assets/colyseus.js.map")),
]);

console.log(`KuzmaTA 0.75 shared city: ${destination}`);
