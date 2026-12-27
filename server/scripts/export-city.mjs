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
  ]);
  if (cached[0].status === 'fulfilled' && cached[0].value?.mapVersion === mapVersion &&
      cached[1].status === 'fulfilled' && cached[1].value.startsWith(terrainHeader)) process.exit(0);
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

const [entry, simulation] = await Promise.all([
  readChunk('main-CL5HnG-Q.js', 'cc84d32fc211061671e4927eba6aad71d443f6c9adc9ec50e5afeddb79dfbe9b'),
  readChunk('simulation-3mzWs_T5.js', 'cdf924e2d0a32239951c6367fa66b11ffc750941fe9b027b7a00253f8fdc1ae3'),
]);

// Evaluate the pinned data and pure map functions before the renderer starts.
const mapSource = `const e = text => text;\n${section(entry, 'var i=e=>e===`pistol`', 'var mn=R[1]')}`;
const treeSource = section(entry, 'var kg=e=>', 'var Pg=new K');
const routeSource = section(simulation, 'var je={camry:', ',Ve=[`front`,`rear`');
const city = runInNewContext(`${mapSource}
  ${treeSource}
  const routes = (function (n, i, o, v, y, x, ne, j, A, I) {
    ${routeSource};
    return Be.map(({name,length,samples,fleet,starts,phase,stops,busNumber}) =>
      ({name,length,samples,fleet,starts,phase,stops,busNumber}));
  })(z, x, je, st, ke, ln, A, H, Ae, b);
  ({
    mapVersion: ${JSON.stringify(mapVersion)},
    roads: A, buildings: T.map(({contour}) => ({contour})),
    blockers: Kt, bounds: Oe, spawn: At, teslaSpawn: z,
    trees: Mg.map(({point}) => ({point, r: .19})),
    signals: ke, routes,
  });
`, {}, { timeout: 15_000 });

const validRoutes = city.routes.every(route => Number.isFinite(route.length) && route.length > 0 &&
  route.samples.length > 1 && route.samples.every(sample =>
    [sample.x, sample.z, sample.progress, sample.speed].every(Number.isFinite)));
if (city.roads.length !== 2765 || city.routes.length !== 9 || !validRoutes) {
  throw new Error('Incomplete KuzmaTA route or street export');
}

await mkdir(output, { recursive: true });
for (const [file, contents] of [
  ['terrain.mjs', `${terrainHeader}${mapSource}\nexport {
    h as groundHeight, Ot as surfaceHeight, fn as routeBetween, sn as nearestRoad,
    Me as redSignal, ht as isOnRoad
  };\n`],
  ['city.json', JSON.stringify(city)],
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
