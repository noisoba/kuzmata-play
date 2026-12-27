import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const project = fileURLToPath(new URL("../", import.meta.url));
const destination = resolve(process.argv[2] ?? resolve(project, "dist"));
if (destination === resolve(project)) throw new Error("Specify an output directory outside the game assets.");
const gameAssets = [
  "assets",
  "audio",
  "models",
  "textures",
  "credits.txt",
  "favicon.svg",
  "manifest.webmanifest",
];
const entry = "assets/index-BA7cR31z.js";
const renderer = "assets/render-DQlSfUJf.js";
const sdkDirectory = "node_modules/@colyseus/sdk/dist";

function replaceOnce(source, marker, replacement) {
  const offset = source.indexOf(marker);
  if (offset < 0 || source.indexOf(marker, offset + marker.length) >= 0) {
    throw new Error(`The KuzmaTA 0.5 build hook is missing or ambiguous: ${marker}`);
  }
  return source.slice(0, offset) + replacement + source.slice(offset + marker.length);
}

async function verifiedAsset(path, sha256) {
  const source = await readFile(resolve(project, path), "utf8");
  if (createHash("sha256").update(source).digest("hex") !== sha256) {
    throw new Error(`The base game changed: ${path}. Recheck the multiplayer hooks for this version.`);
  }
  return source;
}

const entrySource = await verifiedAsset(entry, "9009755cca8efb918b573bd4da738af221653915df5a46ea2bb101088e7222f1");
const renderSource = await verifiedAsset(renderer, "df1b6e6f3a6198818929bb94b59b0127381db02eb0fddf4a97972bc313929bcb");

const entryHooks = [
  // Reuse the game's interaction handler for touch and keyboard.
  ["function Pt(){if(!B.active())return;", "function Pt(ride){if(!B.active())return;if(sharedCity){sharedCity.interact(ride===true);return;}"],
  ["this.command(n.code)", "this.command(n.code,n.shiftKey)"],
  ["B.command=e=>{", "B.command=(e,shift)=>{"],
  ['e===`KeyE`&&Pt()', 'e===`KeyE`&&Pt(shift)'],

  ['function jt(){X(', 'function jt(){if(sharedCity){X(`ПАМЯТКА`,sharedCityHelp(Tt,Z));F(`continue`).onclick=()=>R.close();F(`show-touch`).onclick=()=>{B.showTouchControls(),R.close()};return;}X('],

  // Attach network state before the view starts drawing the same city.
  ["H=new t(wt);", "H=new t(wt);sharedCity?.attach(H,{groundAt:(x,z)=>Pe({x,z}),groundPose:de,clearActions:()=>B.clearActions(!0)});"],
  ["B.reset(),pt||Ct(", "B.reset(),sharedCity?.connect(),sharedCity||pt||Ct("],
  ['H.wanted&&(e.strokeStyle=', '!sharedCity&&H.wanted&&(e.strokeStyle='],
  ['for(let[n,a]of re.entries())', 'sharedCity?.drawMap(e,r,i);if(!sharedCity)for(let[n,a]of re.entries())'],
  ['e.fillStyle=`#ce9aff`,e.save()', '!sharedCity&&(e.fillStyle=`#ce9aff`,e.save()'],
  ["e.fillRect(-3.5,-3.5,7,7),e.restore(),e.translate(76,76)", "e.fillRect(-3.5,-3.5,7,7),e.restore()),e.translate(76,76)"],
  ["W=0),U&&G>=W", "W=0),!sharedCity&&U&&G>=W"],
  ["roll:!1})}}z.tick", "roll:!1})}}sharedCity?.frame(t,B.active(),()=>B.read());z.tick"],
  ["document.hidden&&(z.setActive(!1),B.reset(),U&&!R.open&&Q())",
    "document.hidden&&(sharedCity?.stop(),z.setActive(!1),B.reset(),!sharedCity&&U&&!R.open&&Q())"],
];

const rendererHooks = [
  ["function Gg(e){", "function Gg(e){if(e.kind===`moped`)return buildMoped(e,{Group:yr,Mesh:X,Material:Z,Box:go,Cylinder:vo});"],
  ["function fg(e,t,n,r){", "function fg(e,t,n,r,remote){"],
  ["n&&(t.material=Array.isArray(t.material)?t.material.map(e=>e.clone()):t.material.clone())", "(n||remote)&&(t.material=Array.isArray(t.material)?t.material.map(e=>e.clone()):t.material.clone())"],
  ["u=n?void 0:l(tp(e))", "u=n||remote?void 0:l(tp(e))"],
  ["i.color.setHex(0xc78a04),i.side=0;", "i.color.setHex(0xc78a04),i.side=0,n.name=`kuzma-cap-cloth`,r.name=`kuzma-cap-stitch`,i.name=`kuzma-cap-underside`;"],
  ["this.human=fg(t.scene,t.animations,void 0,o)", "this.buildSharedAvatar=()=>fg(tp(this.sharedCityRig),t.animations,void 0,o,!0),this.sharedCityRig=tp(t.scene),this.human=fg(t.scene,t.animations,void 0,o)"],
  ["this.skyDome.position.copy(this.camera.position),this.renderer.render(this.scene,this.camera)",
    "this.skyDome.position.copy(this.camera.position),e.sharedCity&&(applyKuzmaOutfit(i?this.stageHero:this.hero,e.sharedCity.outfit),!i&&(this.marker.visible=!1,updateSharedCityActors(this,e.sharedCity,t,{Sprite:Ki,SpriteMaterial:Mi,makeTexture:dm}))),this.renderer.render(this.scene,this.camera)"],
  ["let c=s?n:r;", "let c=s?(e.sharedCitySeat===`passenger`?ne(n,.55,.18):n):r;"],
  ["r<2,n,o.importedWheels?t:t.children[0]", "r<(o.rearWheel??2),n,o.importedWheels?t:t.children[0]"],
];

let html = await readFile(resolve(project, "index.html"), "utf8");
html = replaceOnce(html, "</head>", '  <link rel="stylesheet" href="./assets/shared-city.css">\n</head>');
html = replaceOnce(html, "</div>\n      </div>\n      <div class=\"hero-location\">",
  '<a id="shared-city-mode" class="secondary" href="?multiplayer=1">Общий город</a></div>\n      </div>\n      <div class="hero-location">');
html = replaceOnce(html, '<div class="intro-buttons">', `<label id="shared-city-player-name" hidden>
          <span>Имя игрока</span>
          <input type="text" name="playerName" placeholder="Кузьма" autocomplete="off" autocapitalize="off" spellcheck="false"
            title="До 24 символов. Буквы, цифры, дефис и подчёркивание.">
        </label>
        <fieldset id="shared-city-outfit" hidden>
          <legend>Одежда Кузьмы</legend>
          <button type="button" data-outfit="capColor" aria-expanded="false" aria-controls="outfit-palette">Кепка <span aria-hidden="true"></span></button>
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
  'import {createSharedCity,sharedCityHelp} from "./shared-city-client.js";\nconst sharedCity=createSharedCity();\n' + entrySource,
);
const patchedRenderer = rendererHooks.reduce(
  (source, [marker, replacement]) => replaceOnce(source, marker, replacement),
  'import {applyKuzmaOutfit,buildMoped,updateSharedCityActors} from "./shared-city-scene.js";\n' + renderSource,
);

await mkdir(destination, { recursive: true });
await Promise.all(gameAssets.map((path) => cp(resolve(project, path), resolve(destination, path), { recursive: true })));
await Promise.all([
  writeFile(resolve(destination, "index.html"), html),
  writeFile(resolve(destination, entry), patchedEntry),
  writeFile(resolve(destination, renderer), patchedRenderer),
  copyFile(resolve(project, "multiplayer/client.js"), resolve(destination, "assets/shared-city-client.js")),
  copyFile(resolve(project, "multiplayer/outfit.js"), resolve(destination, "assets/shared-city-outfit.js")),
  copyFile(resolve(project, "multiplayer/scene.js"), resolve(destination, "assets/shared-city-scene.js")),
  copyFile(resolve(project, "multiplayer/styles.css"), resolve(destination, "assets/shared-city.css")),
  copyFile(resolve(project, sdkDirectory, "colyseus.js"), resolve(destination, "assets/shared-city-sdk.js")),
  copyFile(resolve(project, sdkDirectory, "colyseus.js.map"), resolve(destination, "assets/colyseus.js.map")),
]);

console.log(`KuzmaTA 0.5 shared city: ${destination}`);
