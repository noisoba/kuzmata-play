import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const backend = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const ifMissing = args[0] === '--if-missing';
if (ifMissing) args.shift();
const client = resolve(args[0] ?? process.env.KUZMATA_CLIENT ?? resolve(backend, '..'));
const output = resolve(args[1] ?? resolve(backend, '.generated'));
const mapVersion = '202612271701';
const terrainHeader = `// KuzmaTA map ${mapVersion}\n`;

if (ifMissing) {
  const cached = await Promise.allSettled([
    readFile(resolve(output, 'city.json'), 'utf8').then(JSON.parse),
    readFile(resolve(output, 'terrain.mjs'), 'utf8'),
    readFile(resolve(output, 'pool.mjs'), 'utf8'),
  ]);
  if (cached[0].status === 'fulfilled' && cached[0].value?.mapVersion === mapVersion &&
      cached[0].value.guests && cached[0].value.combat && cached[0].value.delivery &&
      cached[0].value.sidewalks?.length && cached[0].value.police && cached[0].value.talgat && cached[0].value.barReactions?.hushStart &&
      cached[1].status === 'fulfilled' &&
      cached[1].value.startsWith(terrainHeader) && cached[2].status === 'fulfilled' &&
      cached[2].value.startsWith(terrainHeader)) process.exit(0);
}

// Public 0.75 web build from noisoba/kuzmata-play at 83228b3.
async function readChunk(name, expectedHash) {
  const asset = resolve(client, 'assets', name);
  let contents;
  try {
    contents = await readFile(asset, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`Не найден исходный файл карты ${asset}. Укажите каталог фронта через KUZMATA_CLIENT.`, { cause: error });
  }
  if (createHash('sha256').update(contents).digest('hex') !== expectedHash) {
    throw new Error(`Map export expects the 83228b3 version of ${name}`);
  }
  return contents;
}

function section(contents, first, last) {
  const from = contents.indexOf(first);
  const to = contents.indexOf(last, from);
  if (from < 0 || to <= from) throw new Error(`Missing map section ${first} / ${last}`);
  return contents.slice(from, to);
}

const [entry, simulation, renderer] = await Promise.all([
  readChunk('main-CL5HnG-Q.js', 'cc84d32fc211061671e4927eba6aad71d443f6c9adc9ec50e5afeddb79dfbe9b'),
  readChunk('simulation-3mzWs_T5.js', 'cdf924e2d0a32239951c6367fa66b11ffc750941fe9b027b7a00253f8fdc1ae3'),
  readChunk('render-BbNimlkv.js', '0aa0912b3ba2052608d05f62e9066ad6dd4152d17f188d082664c1612a1db9aa'),
]);

// Evaluate the pinned data and pure map functions before the renderer starts.
const mapSource = `const e = text => text;\n${section(entry, 'var i=e=>e===`pistol`', 'var mn=R[1]')}`;
const talgatSource = section(entry, 'var mn=R[1]', ',xn=`attached`');
const treeSource = section(entry, 'var kg=e=>', 'var Pg=new K');
const routeSource = section(simulation, 'var je={camry:', ',Ve=[`front`,`rear`');
const servingSource = section(simulation, 'Wt={fish:', ',Kt={beer:');
const barReactionSource = section(simulation, 'Kt={beer:', ',sn=[{x:-3,z:2}');
const attackSource = section(simulation, 'Ct={baton:', ',At=1.65');
const guardSource = section(simulation, 'sn=[{x:-3,z:2}', ',Z={...n}');
const courierSource = section(simulation, 'var xe=[{name:`Bolt`', 'function Ce(');
const guestSource = section(renderer, 'var Fl=(e,t)=>', 'var Gl=');
const sidewalkSource = section(renderer, 'Jd=[],Yd=new Map;', 'var Zd=class');
const policeSource = section(entry, 't1=[{heat:0,radius:0,speed:13,searchSeconds:0}', ',Q=e=>document.getElementById');
const poolSource = `${terrainHeader}
const e = text => text;
const U = () => { throw new Error('Unexpected pool quaternion order'); };
class ba {
  constructor(x, y, z, order) { Object.assign(this, { _x: x, _y: y, _z: z, _order: order }); }
}
const ${section(entry, 'Vi=class{', ',K=class{')};
var ${section(entry, 'Ch=1e3,wh=', 'function Bh(')}
var ${section(entry, 'Wh=32,Gh=', 'var Jh=')}
export { zh as PoolGame, qh as opponentShot };
`;
const city = runInNewContext(`${mapSource}
  ${treeSource}
  const { Wt: orderSounds, Gt: blackoutRecovery } = (() => {
    const ${servingSource};
    return { Wt, Gt };
  })();
  const barReactions = (() => {
    const ${barReactionSource};
    return { reactions: Kt, laughDelay: qt, laughEnds: an, hushStart: Jt.end, hushEnds: en, cues: tn };
  })();
  const { combat, officerAttacks } = (() => {
    const vt = .34, yt = .13;
    const ${attackSource}, ${guardSource};
    return { combat: { attacks: Ot, weapons: kt, guardOffsets: sn, burst: a }, officerAttacks: Ct };
  })();
  const police = (() => {
    const ${policeSource};
    return { levels: t1, units: r1, violations: i1, officerAttacks };
  })();
  const talgat = (() => {
    ${talgatSource};
    return { position: hn, name: gn, champagne: _n, fans: vn };
  })();
  const delivery = (() => {
    ${courierSource}
    return { services: xe, meals: Se };
  })();
  const guests = (() => {
    const Qt = R, T = re, rn = ie;
    ${guestSource}
    return R.map(({room}, index) => Wl(index, true).map(({x,z,yaw,poolPlayer}) =>
      ({ x: x + room.x, z: z + room.z, yaw, poolPlayer })));
  })();
  const sidewalks = (function (Ce, pr, Ft, jt, qn, qe, ze, yt, v, gt, c) {
    const ${sidewalkSource}
    return Jd;
  })(Mg, Jt, A, ut, j, cn, ht, yt, qt, ct, x);
  const routes = (function (n, i, o, v, y, x, ne, j, A, I) {
    ${routeSource};
    return Be.map(({name,length,samples,fleet,starts,phase,stops,busNumber}) =>
      ({name,length,samples,fleet,starts,phase,stops,busNumber}));
  })(z, x, je, st, ke, ln, A, H, Ae, b);
  ({
    mapVersion: ${JSON.stringify(mapVersion)},
    roads: A, buildings: T.map(({contour}) => ({contour})),
    blockers: Kt, bounds: Oe, spawn: At, teslaSpawn: z, pickupSpawn: it,
    trees: Mg.map(({point}) => ({point, r: .19})),
    signals: ke, routes, sidewalks, metro: ge, portals: Ee,
    interiors: R.map(({x,z,yaw,name,items,room}, index) => ({
      x,z,yaw,name,items,room, walls: Ze[index], entry: Ve(R[index]),
      exit: ze(R[index]), counter: Be(R[index]), counterHeight: Ue[index],
    })),
    menu: De, orderSounds, blackoutRecovery, combat, delivery, guests, police, talgat, barReactions,
  });
`, {}, { timeout: 15_000 });

const validRoutes = city.routes.every(route => Number.isFinite(route.length) && route.length > 0 &&
  route.samples.length > 1 && route.samples.every(sample =>
    [sample.x, sample.z, sample.progress, sample.speed].every(Number.isFinite)));
if (city.roads.length !== 2765 || city.routes.length !== 9 || !validRoutes || !city.sidewalks.length ||
    city.interiors.length !== 5 || city.metro.length !== 2 || !city.portals.length || city.police.levels.length !== 6 ||
    !city.talgat.fans.length || !city.barReactions.cues.length) {
  throw new Error('Incomplete KuzmaTA route or street export');
}

await mkdir(output, { recursive: true });
for (const [file, contents] of [
  ['terrain.mjs', `${terrainHeader}${mapSource}\nexport {
    h as groundHeight, Ot as surfaceHeight, fn as routeBetween, sn as nearestRoad,
    Me as redSignal, ht as isOnRoad, He as interiorHeight
  };\n`],
  ['city.json', JSON.stringify(city)],
  ['pool.mjs', poolSource],
]) {
  const destination = resolve(output, file);
  const temporary = `${destination}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, contents);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

console.log(`KuzmaTA 0.75: ${city.roads.length} roads, ${city.buildings.length} building contours, ${city.trees.length} trees, ${city.routes.length} traffic routes`);
