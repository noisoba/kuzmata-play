import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { loadCityMap } from '../../src/city-map.ts';
import { cityRoom, PROTOCOL_VERSION } from '../../src/room.ts';

export const loopbackOrigin = 'https://kuzmata.test';

// Chromium runs the shipped client and SDK. Route browser messages to the real
// Colyseus transport so the scenarios can also run without an HTTP listener.
export async function createBrowserLoopback() {
  const map = await loadCityMap();
  const loadLayout = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
  const [placement, trafficPlacement, venuesPlacement, portalPlacement, streetPlacement, swatPlacement, talgatPlacement] = await Promise.all([
    loadLayout('./layout.json'), loadLayout('./layout-traffic.json'), loadLayout('./layout-venues.json'),
    loadLayout('./layout-portals.json'), loadLayout('./layout-street.json'), loadLayout('./layout-swat.json'),
    loadLayout('./layout-talgat.json'),
  ]);
  const dist = process.env.KUZMATA_CLIENT
    ? resolve(process.env.KUZMATA_CLIENT, 'dist')
    : fileURLToPath(new URL('../../../dist', import.meta.url));
  const root = resolve(dist);
  const transport = new WebSocketTransport({ noServer: true });
  const server = new Server({ transport, greet: false, gracefullyShutdown: false });
  server.define('tbilisi', cityRoom(map));
  server.define('tbilisi-fixture', cityRoom(map, placement));
  server.define('tbilisi-traffic', cityRoom(map, trafficPlacement));
  server.define('tbilisi-venues', cityRoom(map, venuesPlacement));
  server.define('tbilisi-portals', cityRoom(map, portalPlacement));
  server.define('tbilisi-street', cityRoom(map, streetPlacement));
  server.define('tbilisi-swat', cityRoom(map, swatPlacement));
  server.define('tbilisi-talgat', cityRoom(map, talgatPlacement));
  await matchMaker.accept(true);

  let roomId;
  return {
    async selectCity(layout) {
      ({ roomId } = await matchMaker.createRoom(layout ? `tbilisi-${layout}` : 'tbilisi', {}));
    },
    async configure(context, delay) {
      const selectedRoomId = roomId;
      await context.route('https://kuzmata.test/**', async route => {
        const request = route.request();
        const pathname = decodeURIComponent(new URL(request.url()).pathname);
        if (pathname === '/city') {
          return route.fulfill({ json: { roomId: selectedRoomId, protocolVersion: PROTOCOL_VERSION, mapVersion: map.mapVersion } });
        }
        if (pathname === `/matchmake/joinById/${selectedRoomId}` && request.method() === 'POST') {
          try {
            const json = await matchMaker.joinById(selectedRoomId, request.postDataJSON(), { headers: new Headers(request.headers()), ip: '127.0.0.1' });
            return route.fulfill({ json });
          } catch (error) {
            return route.fulfill({ status: 400, json: { code: error.code, error: error.message } });
          }
        }
        const file = resolve(root, pathname === '/' ? 'index.html' : `.${pathname}`);
        if (!file.startsWith(`${root}${sep}`)) return route.fulfill({ status: 403 });
        try {
          return await route.fulfill({ path: file });
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          return route.fulfill({ status: 404 });
        }
      });
      await context.routeWebSocket('wss://kuzmata.test/**', connection => {
        const url = new URL(connection.url());
        const peer = new EventEmitter();
        peer.readyState = 1;
        peer.send = (packet, _options, callback) => {
          const bytes = Buffer.from(packet);
          setTimeout(() => {
            if (peer.readyState === 1) connection.send(bytes);
            callback?.();
          }, delay);
        };
        const close = (code, reason) => {
          if (peer.readyState === 3) return;
          peer.readyState = 3;
          peer.emit('close', code);
          connection.close({ code, reason });
        };
        peer.close = close;
        connection.onClose(close);
        connection.onMessage(packet => {
          setTimeout(() => {
            if (peer.readyState === 1) peer.emit('message', Buffer.from(packet));
          }, delay);
        });
        return transport.onConnection(peer, { url: url.pathname + url.search, headers: {}, socket: {} });
      });
    },
    close: () => server.gracefullyShutdown(false),
  };
}
