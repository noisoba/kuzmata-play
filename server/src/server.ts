import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createEndpoint, createRouter, defineRoom, defineServer, matchMaker } from '@colyseus/core'
import { WebSocketTransport } from '@colyseus/ws-transport'
import { loadCityMap } from './city-map.ts'
import type { InitialPlacement } from './city-map.ts'
import { cityRoom, PROTOCOL_VERSION } from './room.ts'

const port = Number(process.env.PORT ?? 2567)
const host = process.env.HOST ?? '127.0.0.1'
const fixturePath = process.env.KUZMATA_INITIAL_PLACEMENT
const placement: InitialPlacement | undefined = fixturePath
  ? JSON.parse(await readFile(fixturePath, 'utf8'))
  : undefined
const map = await loadCityMap()
let roomId: string | undefined
const http = createServer()
const game = defineServer({
  transport: new WebSocketTransport({ server: http, maxPayload: 4096 }),
  greet: false,
  rooms: { tbilisi: defineRoom(cityRoom(map, placement)) },
  routes: createRouter({
    city: createEndpoint('/city', { method: 'GET' }, async () =>
      Response.json(roomId ? { roomId, protocolVersion: PROTOCOL_VERSION, mapVersion: map.mapVersion } : { error: 'Город запускается' }, {
        status: roomId ? 200 : 503,
        headers: { 'cache-control': 'no-store' },
      })),
  }),
})
matchMaker.controller.exposedMethods = ['joinById']
try {
  const bindFailure = new Promise<never>((_, reject) => http.once('error', reject))
  await Promise.race([game.listen(port, host), bindFailure])
  const room = await matchMaker.createRoom('tbilisi', {})
  roomId = room.roomId
  console.log(`KuzmaTA: tbilisi ${roomId}, http://${host}:${port}`)
} catch (error) {
  process.exitCode = 1
  console.error(error)
  await game.gracefullyShutdown(false)
}
