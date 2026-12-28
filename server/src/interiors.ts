import { circleContact } from './contact.ts'
import { distance, offset } from './map.ts'
import type { CityMap, MenuItem, Point } from './map.ts'

export interface InteriorAction {
  type: 'bar' | 'leaveBar' | 'metro' | 'order' | 'pool'
  index: number
  label: string
}

export interface Visit {
  interior: number | null
  energy: number
  intox: number
  soberRate: number
  blackedOut: boolean
  poddonOrders: Set<MenuItem>
  cucumber: boolean
  order?: { key: MenuItem; startedAt: number; nextSound: number }
}

export interface BarReactionRules {
  reactions: Record<'beer' | 'khinkali', number>
  laughDelay: number
  laughEnds: number
  hushStart: number
  hushEnds: number
  cues: Array<{ at: number; kind: string; text?: string; toastSeconds?: number }>
}

export function nearbyPlace(map: CityMap, player: Point & Visit): InteriorAction | undefined {
  const { interior } = player
  if (interior !== null) {
    const bar = map.interiors[interior]
    const floor = map.interiorHeight(interior, player)
    if (distance(player, bar.counter) < 1.75 && Math.abs(floor - bar.counterHeight) < 0.82) {
      return { type: 'order', index: interior, label: 'Заказать у стойки' }
    }
    if (distance(player, bar.exit) < 1.2) return { type: 'leaveBar', index: interior, label: 'Выйти на улицу' }
    const { pool, x, z } = bar.room
    if (pool && Math.abs(map.interiorHeight(interior, { x: pool.x + x, z: pool.z + z }) - floor) < 0.82 &&
        circleContact({ x: player.x - x, z: player.z - z }, 1.12, pool)) {
      return { type: 'pool', index: interior, label: 'Играть в бильярд' }
    }
    return
  }
  const station = map.metro.findIndex(stop => distance(player, offset(stop, 0, 1.4)) < 2.25)
  if (station >= 0) return { type: 'metro', index: station, label: `Метро → ${map.metro[1 - station].name}` }
  const door = map.interiors.findIndex(bar => distance(player, offset(bar, 0, 0.85)) < 2.05)
  if (door >= 0) return { type: 'bar', index: door, label: `Зайти в «${map.interiors[door].name}»` }
}

export function clearInterior(map: CityMap, index: number, from: Point, to: Point) {
  const bar = map.interiors[index]
  return Math.abs(map.interiorHeight(index, from) - map.interiorHeight(index, to)) < 0.8 &&
    !bar.walls.some(wall => circleContact(to, 0.29, wall))
}

export function soberUp(visit: Visit, recovery: number, elapsed: number) {
  if (Math.ceil(visit.intox) >= 100) visit.blackedOut = true
  visit.intox = Math.max(0, visit.intox - elapsed * visit.soberRate)
  if (visit.intox <= recovery) visit.blackedOut = false
}
