import { ErrorCode, Room, ServerError } from '@colyseus/core'
import type { Client } from '@colyseus/core'
import { CityWorld, SIMULATION_HZ } from './world.ts'
import type { Snapshot } from './world.ts'
import type { CityMap } from './map.ts'
import type { InitialPlacement } from './city-map.ts'

const millis = 1000 / SIMULATION_HZ
export const PROTOCOL_VERSION = 4

function changed<T>(last: Record<string, T>, next: Record<string, T>) {
  return Object.fromEntries(Object.entries(next).filter(([id, value]) => {
    const previous = last[id]
    return !previous || JSON.stringify(previous) !== JSON.stringify(value)
  }))
}

export function cityRoom(map: CityMap, placement?: InitialPlacement) {
  return class TbilisiRoom extends Room {
    autoDispose = false
    maxClients = 24
    #world!: CityWorld
    #ready = new Set<string>()
    #last?: Snapshot
    #remaining = 0

    static async onAuth(_token: string, options: unknown) {
      if (
        !options || typeof options !== 'object' ||
        !('protocolVersion' in options) || options.protocolVersion !== PROTOCOL_VERSION ||
        !('mapVersion' in options) || options.mapVersion !== map.mapVersion
      ) {
        throw new ServerError(ErrorCode.AUTH_FAILED, 'Версии города и игры различаются. Обновите страницу.')
      }
      return true
    }

    onCreate() {
      this.#world = new CityWorld(map, effect => this.broadcast('effect', effect), placement, (ids, event) => {
        for (const client of this.clients) {
          if (this.#ready.has(client.sessionId) && ids.includes(client.sessionId)) client.send('effect', event)
        }
      })
      this.onMessage('input', (client, payload) => this.#world.input(client.sessionId, payload))
      this.onMessage('action', (client, payload) => this.#world.action(client.sessionId, payload))
      this.onMessage('outfit', (client, payload) => this.#world.dress(client.sessionId, payload))
      this.onMessage('player-name', (client, payload) => this.#world.rename(client.sessionId, payload))
      this.onMessage('ready', client => {
        if (this.#ready.has(client.sessionId)) return
        this.#ready.add(client.sessionId)
        client.send('state', this.#world.snapshot(this.roomId))
      })
      this.setSimulationInterval(elapsed => {
        this.#remaining += Math.min(elapsed, 150)
        for (; this.#remaining >= millis; this.#remaining -= millis) this.#world.step()
        if (!this.#ready.size) {
          this.#last = undefined
          return
        }
        const tick = this.#world.tick
        if (!this.#last || tick - this.#last.tick >= 3) this.#broadcastState()
      }, millis)
    }

    onJoin(client: Client, options: unknown) {
      this.#world.join(client.sessionId, options)
    }

    onLeave(client: Client) {
      this.#ready.delete(client.sessionId)
      this.#world.leave(client.sessionId)
    }

    #broadcastState() {
      const current = this.#world.snapshot(this.roomId)
      const previous = this.#last
      this.#last = current
      if (!previous || Math.floor(current.tick / 180) > Math.floor(previous.tick / 180)) {
        for (const client of this.clients) {
          if (this.#ready.has(client.sessionId)) client.send('state', current)
        }
        return
      }
      const patch = {
        roomId: current.roomId, tick: current.tick, cityTime: current.cityTime,
        players: changed(previous.players, current.players),
        vehicles: changed(previous.vehicles, current.vehicles),
        pedestrians: changed(previous.pedestrians, current.pedestrians),
        removedPedestrians: Object.keys(previous.pedestrians).filter(id => !Object.hasOwn(current.pedestrians, id)),
        tables: Object.fromEntries(Object.entries(current.tables).filter(([index, state]) => previous.tables[Number(index)]?.revision !== state.revision)),
        portals: JSON.stringify(previous.portals) !== JSON.stringify(current.portals) ? current.portals : undefined,
        weaponDrops: previous.weaponDrops.length !== current.weaponDrops.length ||
          previous.weaponDrops.some((drop, index) => drop.id !== current.weaponDrops[index]?.id) ? current.weaponDrops : undefined,
        foodDrops: JSON.stringify(previous.foodDrops) !== JSON.stringify(current.foodDrops) ? current.foodDrops : undefined,
        civilians: JSON.stringify(previous.civilians) !== JSON.stringify(current.civilians) ? current.civilians : undefined,
        guests: JSON.stringify(previous.guests) !== JSON.stringify(current.guests) ? current.guests : undefined,
        barLaughter: JSON.stringify(previous.barLaughter) !== JSON.stringify(current.barLaughter) ? current.barLaughter : undefined,
        talgat: JSON.stringify(previous.talgat) !== JSON.stringify(current.talgat) ? current.talgat : undefined,
        removedPlayers: Object.keys(previous.players).filter(id => !Object.hasOwn(current.players, id)),
      }
      for (const client of this.clients) {
        if (this.#ready.has(client.sessionId)) client.send('patch', patch)
      }
    }
  }
}
