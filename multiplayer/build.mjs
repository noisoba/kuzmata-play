import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const project = fileURLToPath(new URL("../", import.meta.url));
const destination = resolve(process.argv[2] ?? resolve(project, "dist"));
if (destination === resolve(project)) throw new Error("Specify an output directory outside the game assets.");
const gameAssets = ["assets", "audio", "models", "textures", "credits.txt", "favicon.svg", "manifest.webmanifest"];
const entry = "assets/main-CL5HnG-Q.js";
const renderer = "assets/render-BbNimlkv.js";
const simulation = "assets/simulation-3mzWs_T5.js";
const patchedAssets = new Set([entry, renderer, simulation].map(path => resolve(project, path)));
const sdkDirectory = "node_modules/@colyseus/sdk/dist";

async function publishDirectory(staged, output) {
  await mkdir(output, { recursive: true });
  const entries = await readdir(staged, { withFileTypes: true });
  await Promise.all(entries.map(item => {
    const source = resolve(staged, item.name);
    const target = resolve(output, item.name);
    return item.isDirectory() ? publishDirectory(source, target) : rename(source, target);
  }));
}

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
  ["function T0(){if(!C1.active())return;", "function T0(ride){if(!C1.active())return;if(sharedCity){const action=sharedCity.action();if(action?.type!==`pool`){if(action?.type===`order`)w0(action.index);else sharedCity.interact(ride===true,action);return;}}"],
  ["this.command(n.code)", "this.command(n.code,n.shiftKey)"],
  ["C1.command=e=>{", "C1.command=(e,shift)=>{"],
  ["e===`KeyE`&&T0()", "e===`KeyE`&&T0(shift)"],
  ['${e(`Движение / вождение`)}</span><kbd>W A S D</kbd> <kbd>↑ ↓ ← →</kbd></div>',
    '${e(`Движение / вождение`)}</span><kbd>W A S D</kbd> <kbd>↑ ↓ ← →</kbd></div><div><span>${document.documentElement.lang===`en`?`Camera · two-finger scroll`:`Камера · два пальца по тачпаду`}</span><kbd>C</kbd> ${document.documentElement.lang===`en`?`recenter`:`по центру`}</div>'],
  ["function u0(e,t,n=!1){t0()", "function u0(e,t,n=!1){sharedCity?.stop();t0()"],
  ["document.hidden?(S1.setActive(!1),C1.reset()", "document.hidden?(sharedCity?.stop(),S1.setActive(!1),C1.reset()"],
  ["$.drink(t.dataset.item)?", "(sharedCity?sharedCity.order(t.dataset.item):$.drink(t.dataset.item))?"],
  ["S1.event(e,$?.player)", "S1.event(e,e.position??$?.player)"],
  ["S1.event({kind:`horn`},j1.pose):$.horn()", "S1.event({kind:`horn`},j1.pose):sharedCity?sharedCity.horn():$.horn()"],
  ["($.toggleCue(),C1.clearActions(),N0())", "(sharedCity?sharedCity.cue():$.toggleCue(),C1.clearActions(),N0())"],
  ["$.canPlayTalgat(!!r&&!r.finished)", "sharedCity?sharedCity.canPlayTalgat(n):$.canPlayTalgat(!!r&&!r.finished)"],
  ["Yh(u1,N1[n],i,S1.pool,O1.fpsLimit,e=>{M1.closePool(n,e),d1.replaceChildren()})",
    "Yh(u1,sharedCity?new Map():N1[n],i,S1.pool,O1.fpsLimit,e=>{M1.closePool(n,e),d1.replaceChildren()},sharedCity?.poolControls(n,S1.pool,e))"],
  ["function Yh(t,n,r,i,a,o){", "function Yh(t,n,r,i,a,o,network){"],
  ["function se(i){let a=i?.name??``;", "function se(i,watch=false){let a=i?.name??``;if(network&&!watch)network.start(a);"],
  ["r.guests.find(e=>e.opponent===i).portrait", "r.guests.find(e=>e.opponent.name===i.name)?.portrait??``"],
  ["function ce(){return s.hidden&&!F", "function ce(){return s.hidden&&(!network||network.owner())&&!F"],
  ["function I(t=0){let n=r.draw(M,t,", "function I(t=0){network?.sync(M);if(network){const table=network.read();takeSeat.hidden=!!table?.owner||M.finished;}let n=r.draw(M,t,"],
  ["if(F>0)r.prepared&&(F=Math.max(0,F-t))", "if(network)network.sync(M);else if(F>0)r.prepared&&(F=Math.max(0,F-t))"],
  ["let n=!M.finished;ie+=t", "let n=!!network||!M.finished;ie+=t"],
  ["function pe(){ce()&&!w.disabled&&(p.focus({preventScroll:!0}),y(0),F=P,I())}",
    "function pe(){if(ce()&&!w.disabled){p.focus({preventScroll:!0});y(0);if(network)network.shoot(M);else F=P;I();}}"],
  ["j.onclick=()=>{Object.assign(M,new zh(M.opponent))", "j.onclick=()=>{if(network){network.start(M.opponent?.name??``);k.hidden=!0;p.inert=!1;x.forEach(e=>e.disabled=!1);return;}Object.assign(M,new zh(M.opponent))"],
  ["F>0&&F<P&&M.shoot(),M.rolling&&M.advance(15),de(),o(s.hidden?M:void 0)",
    "network?network.stop():(F>0&&F<P&&M.shoot(),M.rolling&&M.advance(15),de()),o(s.hidden?M:void 0)"],
  ["he.observe(t,{attributes:!0,attributeFilter:[`open`]})}",
    "he.observe(t,{attributes:!0,attributeFilter:[`open`]});const takeSeat=document.createElement(`button`);if(network){takeSeat.type=`button`;takeSeat.className=`secondary`;takeSeat.textContent=`Продолжить партию`;takeSeat.onclick=()=>network.start(M.opponent?.name??``);d.append(takeSeat);const existing=network.read();if(existing)se(r.guests.find(guest=>guest.opponent.name===existing.opponent?.name)?.opponent??existing.opponent,true);}}"],

  // Wait for the full scene in multiplayer and let the room own simulation.
  ["a1.disabled=!1;let[n,a]=await Promise.all", "a1.disabled=!!sharedCity;let[n,a]=await Promise.all"],
  ["import(`./simulation-3mzWs_T5.js`).then(e=>e.t)", "import(`./simulation-3mzWs_T5.js`).then(e=>[e.Simulation,e.i,e.sharedAttacks])"],
  ["async([{Simulation:e},{default:n}])=>(await n.init(),new e(c0,!t))",
    "async([[e,vehicleDimensions,attacks],{default:n}])=>{await n.init();const sim=new e(c0,!t);sharedCity?.attach(sim,{vehicleDimensions,groundAt:(x,z)=>Ot({x,z}),groundPose:Le,attacks,viewYaw:()=>M1?.listenerYaw,clearActions:()=>C1.clearActions(!0),onRelocate:inside=>{W1=[];G1=-1;Q(`world`).animate([{opacity:inside?.2:.04},{opacity:1}],{duration:inside?250:340,easing:`ease-out`});},onReadyForPho:()=>{if(z1?.quest)S0();}});return sim;}"],
  ["C1.reset(),z1?.quest?", "C1.reset(),sharedCity?.connect(),sharedCity?void 0:z1?.quest?"],
  ["let n=R1>=L1;if(n){", "let n=R1>=L1;if(sharedCity){sharedCity.frame(t,C1.active(),()=>C1.read());}else if(n){"],
  ["($.switchWeapon(),N0())", "(sharedCity?sharedCity.combatAction(`weapon`):$.switchWeapon(),N0())"],
  ["M1.canHitPedestrian($))&&C1.punch()", "(sharedCity?.pedestrianInReach()||M1.canHitPedestrian($)))&&C1.punch()"],
  ["A0=M1.canHitPedestrian($),N0()", "A0=sharedCity?.pedestrianInReach()||M1.canHitPedestrian($),N0()"],
  ["var A1=F_(O1.best,t)", "var A1=F_(O1.best,t||!!sharedCity)"],
  ["function y0(n=!1){let r=", "function y0(n=!1){const localStats=t||!!sharedCity;let r="],
  ["i=t?``:`<button id=\"switch-stats\"", "i=localStats?``:`<button id=\"switch-stats\""],
  ["u1.scrollTop=0,t||(Q(`switch-stats`)", "u1.scrollTop=0,localStats||(Q(`switch-stats`)"],
  ["Q(`top-ten`).hidden=t", "Q(`top-ten`).hidden=t||!!sharedCity"],

  // Only the active outdoor scene consumes trackpad scrolling.
  ["`KeyH`,`KeyM`,`KeyN`,`Escape`", "`KeyH`,`KeyM`,`KeyN`,`KeyC`,`Escape`"],
  ["e===`KeyE`&&T0(shift),", "e===`KeyE`&&T0(shift),e===`KeyC`&&!j1&&$.barIndex===null&&recenterWheelCamera($),"],
  ["if(M1.canvas.addEventListener(`pointerdown`", "if(bindWheelCamera(M1.canvas,()=>C1.active()&&!j1&&$.barIndex===null&&!$.vehicleTransition&&(!sharedCity||sharedCity.local)?$:null),M1.canvas.addEventListener(`pointerdown`"],
  ["M1.draw($,b(r/1e3,0,.08),!1,R1,c/s)", "($.cameraOrbit&&($.cameraOrbit.mode!==$.mode||$.barIndex!==null)&&($.cameraOrbit=null),M1.draw($,b(r/1e3,0,.08),!1,R1,c/s))"],

  // Keep the new road map and patrol display, using network positions for the playable vehicles and players.
  ["for(let[i,s]of Ee.entries())", "sharedCity?.drawMap(t,a,o);for(let[i,s]of Ee.entries())"],
  ["l(u,I_.player,e(`Кузьма`),9);", "l(u,I_.player,e(`Кузьма`),9);sharedCity?.drawMap(i,o,s);"],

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

  // Native 0.75 Kuzma model, winter hat, and quilted jacket for each player.
  ["function wd(e,t,n,r){", "function wd(e,t,n,r,sharedAvatar=false){"],
  ["g=n?void 0:h(Ti(i))", "g=n||sharedAvatar?void 0:h(Ti(i))"],
  ["this.makePoolHero=()=>wd(n.scene,n.animations,void 0,d)", "this.buildSharedAvatar=()=>wd(n.scene,n.animations,void 0,d,!0),this.makePoolHero=()=>wd(n.scene,n.animations,void 0,d)"],
  ["phone:!0,face:e%10", "phone:!0,face:(Number(String(e).split(`-`).at(-1))||0)%10"],
  ["t.onBeforeCompile=e=>{e.vertexShader=`attribute vec3 panel; varying vec3 coat;",
    "t.onBeforeCompile=e=>{e.uniforms.cityJacket=t.userData.cityJacket??={value:t.color.clone()};e.uniforms.cityJacketMix=t.userData.cityJacketMix??={value:0};e.vertexShader=`attribute vec3 panel; varying vec3 coat;"],
  ["e.fragmentShader=`varying vec3 coat;", "e.fragmentShader=`varying vec3 coat;\nuniform vec3 cityJacket;uniform float cityJacketMix;"],
  ["vec3(.045,.224,.54),blue", "mix(vec3(.045,.224,.54),cityJacket,cityJacketMix),blue"],
  ["this.garageCarTemplate.visible=n,this.car.visible=!n&&!l;", "if(e.sharedCity)this.pickup.truck.visible=!n&&!l&&e.vehicles.some(vehicle=>vehicle.isPickup);this.garageCarTemplate.visible=n,this.car.visible=!n&&!l;"],
  ["let r=wd(e.scene,e.animations,{...a,face:t,phone:!0});r.player.scale.setScalar(.91+t%5*.035),r.player.scale.x*=[.92,1.09,1.04,.95,1.16,.98,1.12,.96][t],r.player.visible=!1,r.player.traverse(e=>{e instanceof Y&&(e.castShadow=!0)}),i.push(r)",
    "const makeWalker=()=>{let r=wd(e.scene,e.animations,{...a,face:t,phone:!0});r.player.scale.setScalar(.91+t%5*.035),r.player.scale.x*=[.92,1.09,1.04,.95,1.16,.98,1.12,.96][t],r.player.visible=!1,r.player.traverse(e=>{e instanceof Y&&(e.castShadow=!0)});return r;};const walker=makeWalker();walker.makeSharedCopy=makeWalker;i.push(walker)"],
  ["this.pedestrians.update(e,t,n||l,this.camera)", "(e.sharedCity?updateSharedPedestrians(this,e.sharedCity,t,n||l,Ed):this.pedestrians.update(e,t,n||l,this.camera))"],
  ["this.drawTalgat(e,t,n||l,this.camera,this.human)", "(e.sharedCity?updateSharedTalgat(this,e.sharedCity,t,n||l):this.drawTalgat(e,t,n||l,this.camera,this.human))"],
  ["let m=f?n:i;if(this.stageLight.position", "let m=f?(e.sharedCitySeat===`passenger`?K(n,.55,.18):n):i;if(this.stageLight.position"],
  ["let a=e.wanted>0&&!s.retiring&&d.exit>=.68", "let a=(e.sharedCity?!!s.target:e.wanted>0)&&!s.retiring&&d.exit>=.68"],
  ["u.poseWeapon(a?Yr(e.wanted,s):void 0", "u.poseWeapon(a?(e.sharedCity?d.weapon:Yr(e.wanted,s)):void 0"],
  ["p=Cr(l?.weapon)?Math.atan2(e.playerAimHeight-o(d)-1.38,Math.max(.5,c(d,e.player))):0", "p=e.sharedCity?(l?.pitch??0):Cr(l?.weapon)?Math.atan2(e.playerAimHeight-o(d)-1.38,Math.max(.5,c(d,e.player))):0"],
  ["n.lights(e.hero),n.cue&&(n.cue.visible=!e.borrowedCue);",
    "n.lights(e.hero),n.cue&&(n.cue.visible=e.sharedCity?e.sharedCity.cueAtTable(u):!e.borrowedCue);if(e.sharedCity)updateBarGuests(n.people,e.sharedCity.barGuests(u));const balls=e.sharedCity?.poolBalls(u);if(balls)bl(n.room,balls);"],
  ["n.people.update(e.time,e.hero,r,t,i,e.barReaction?.key===`hush`?e.barReaction.guest:-1)",
    "const audience=e.sharedCity?.barAudience(u);n.people.update(e.time,audience?.player??e.hero,r,t,audience?.elapsed??i,audience?.guest??(e.barReaction?.key===`hush`?e.barReaction.guest:-1))"],
  ["this.combatRoom!==null&&this.bar(this.combatRoom).people.stepCombat(e,t)",
    "!e.sharedCity&&this.combatRoom!==null&&this.bar(this.combatRoom).people.stepCombat(e,t)"],
  ["we?.key===`beer`&&e.barLaughter&&u!==null", "we?.key===`beer`&&e.barLaughter&&(!e.sharedCity||e.barLaughter.playerId===e.sharedCity.room?.sessionId)&&u!==null"],
  ["this.skyDome.position.copy(this.camera.position),!this.sun.castShadow",
    "this.skyDome.position.copy(this.camera.position),e.sharedCity&&(applyKuzmaOutfit(n?this.stageHero:this.hero,e.sharedCity.outfit),!n&&updateSharedCityActors(this,e.sharedCity,t,{...sharedNameRendering,mopedModel:this.claimedTraffic.get(e.vehicles[1])?.model.root,placeMopedRider:Df,poseMopedTransition:Of,offsetVehicle:K,smoothstep:G.smoothstep,lerp:G.lerp,wrapAngle:Tn,floorAt:u===null?null:this.bar(u).people.floorAt,menu:ge})),!this.sun.castShadow"],
];

let html = await readFile(resolve(project, "index.html"), "utf8");
html = replaceOnce(html, "</head>", '  <link rel="stylesheet" href="./assets/shared-city.css">\n</head>');
html = replaceOnce(html, 'href="./play/?multiplayer=1"', 'href="?multiplayer=1"');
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
  'import {createSharedCity} from "./shared-city-client.js";\n' +
  'import {bindWheelCamera,recenterWheelCamera} from "./shared-city-camera.js";\n' +
  `const sharedCity=createSharedCity();\nconst availableAudio=new Set(${JSON.stringify(audioFiles.sort())});\n` + entrySource,
);
const patchedRenderer = rendererHooks.reduce(
  (source, [marker, replacement]) => replaceOnce(source, marker, replacement),
  'import {applyKuzmaOutfit,updateSharedCityActors,updateBarGuests,updateSharedPedestrians,updateSharedTalgat} from "./shared-city-scene.js";\n' +
  'const sharedNameRendering={Sprite:ct,SpriteMaterial:ne,makeTexture:k};\n' + renderSource,
);
const patchedSimulation = replaceOnce(simulationSource,
  "else if(this.barIndex===null&&(this.footCameraIdle+=t,this.footCameraIdle>.6))",
  'else if(this.cameraOrbit?.mode!=="foot"&&this.barIndex===null&&(this.footCameraIdle+=t,this.footCameraIdle>.6))') +
  '\nexport { Ot as sharedAttacks };\n';

await mkdir(destination, { recursive: true });
// A running server can keep reading the previous files until each replacement is complete.
const staged = await mkdtemp(resolve(destination, ".build-"));
try {
  await Promise.all(gameAssets.map(path => cp(resolve(project, path), resolve(staged, path), {
    recursive: true,
    filter: source => !patchedAssets.has(source),
  })));
  await Promise.all([
    writeFile(resolve(staged, "index.html"), html),
    writeFile(resolve(staged, entry), patchedEntry),
    writeFile(resolve(staged, renderer), patchedRenderer),
    writeFile(resolve(staged, simulation), patchedSimulation),
    writeFile(resolve(staged, "assets/shared-city-config.js"),
      `export const defaultServer = ${JSON.stringify(process.env.KUZMATA_PUBLIC_SERVER ?? "")};\n`),
    ...[
      ["multiplayer/camera.js", "assets/shared-city-camera.js"],
      ["multiplayer/client.js", "assets/shared-city-client.js"],
      ["multiplayer/outfit.js", "assets/shared-city-outfit.js"],
      ["multiplayer/scene.js", "assets/shared-city-scene.js"],
      ["multiplayer/styles.css", "assets/shared-city.css"],
      [`${sdkDirectory}/colyseus.js`, "assets/shared-city-sdk.js"],
      [`${sdkDirectory}/colyseus.js.map`, "assets/colyseus.js.map"],
    ].map(([source, path]) => copyFile(resolve(project, source), resolve(staged, path))),
  ]);
  await publishDirectory(staged, destination);
} finally {
  await rm(staged, { recursive: true, force: true });
}

console.log(`KuzmaTA 0.75 shared city: ${destination}`);
