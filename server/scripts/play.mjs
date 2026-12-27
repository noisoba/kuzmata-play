import { spawn, spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const backend = fileURLToPath(new URL('../', import.meta.url));
const client = resolve(process.env.KUZMATA_CLIENT ?? resolve(backend, '..'));
const dist = resolve(client, 'dist');
const host = process.env.KUZMATA_HOST ?? '127.0.0.1';
const port = Number(process.env.KUZMATA_PORT ?? 2567);
const cityPort = Number(process.env.KUZMATA_CITY_PORT ?? 2568);
if (![port, cityPort].every(value => Number.isInteger(value) && value > 0 && value <= 65535) || port === cityPort) {
  throw new Error('KUZMATA_PORT and KUZMATA_CITY_PORT must be different TCP ports');
}

function run(executable, args, cwd) {
  const result = spawnSync(executable, args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!process.argv.includes('--no-install')) {
  run('npm', ['ci'], backend);
  run('npm', ['ci'], client);
}
run(process.execPath, ['scripts/export-city.mjs', client], backend);
run('npm', ['run', 'build'], backend);
run('npm', ['run', 'build'], client);

const city = spawn(process.execPath, ['src/server.ts'], {
  cwd: backend,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(cityPort) },
  stdio: 'inherit',
});
const sockets = new Set();

const mediaTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav', '.webmanifest': 'application/manifest+json',
};

function upstream(req, headers = req.headers) {
  return request({
    hostname: '127.0.0.1', port: cityPort, method: req.method,
    path: req.url, headers,
  });
}

const front = createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (pathname === '/city' || pathname.startsWith('/matchmake/')) {
    const forwarded = upstream(req);
    forwarded.on('response', remote => {
      res.writeHead(remote.statusCode, remote.headers);
      remote.pipe(res);
    });
    forwarded.on('error', () => res.writeHead(502).end('City unavailable'));
    req.pipe(forwarded);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const file = resolve(dist, pathname === '/' ? 'index.html' : `.${pathname}`);
  if (!file.startsWith(dist + sep)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': mediaTypes[extname(file)] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404).end();
  }
});

front.on('connection', socket => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});
front.on('upgrade', (req, socket, head) => {
  const forwarded = upstream(req);
  forwarded.on('upgrade', (response, target, pending) => {
    const headers = response.rawHeaders.reduce((lines, value, index, entries) => {
      if (index % 2 === 0) lines.push(`${value}: ${entries[index + 1]}`);
      return lines;
    }, []);
    socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n${headers.join('\r\n')}\r\n\r\n`);
    if (head.length) target.write(head);
    if (pending.length) socket.write(pending);
    target.on('error', () => socket.destroy());
    target.on('close', () => socket.destroy());
    socket.on('close', () => target.destroy());
    socket.pipe(target).pipe(socket);
  });
  forwarded.on('response', remote => {
    remote.resume();
    socket.end(`HTTP/1.1 ${remote.statusCode} ${remote.statusMessage}\r\nConnection: close\r\n\r\n`);
  });
  forwarded.on('error', () => socket.destroy());
  socket.on('error', () => forwarded.destroy());
  socket.on('close', () => forwarded.destroy());
  forwarded.end();
});

function stop(exitCode) {
  process.exitCode = exitCode;
  front.close();
  for (const socket of sockets) socket.destroy();
  if (city.exitCode === null && city.signalCode === null) city.kill();
}

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopping = true;
    stop(0);
  });
}
city.on('error', error => {
  console.error(error);
  stop(1);
});
city.on('exit', code => {
  if (!stopping) stop(code || 1);
});
front.on('error', error => {
  stopping = true;
  console.error(error);
  stop(1);
});

for (let attempt = 0; ; attempt++) {
  if (stopping || city.exitCode !== null || city.signalCode !== null) break;
  try {
    const response = await fetch(`http://127.0.0.1:${cityPort}/city`, { signal: AbortSignal.timeout(1000) });
    if (response.ok && typeof (await response.json()).roomId === 'string') {
      front.listen(port, host, () => {
        const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
        console.log(`KuzmaTA: http://${displayHost}:${port}/?multiplayer=1`);
      });
      break;
    }
  } catch {
    // The game room is created after the map and transport initialize.
  }
  if (attempt === 99) {
    console.error('The city did not start');
    stop(1);
    break;
  }
  await delay(100);
}
