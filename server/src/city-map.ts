import { readFile } from 'node:fs/promises'
import { offset } from './map.ts'
import type { CityMap, MapData, Point, Pose } from './map.ts'
import type { PoolRules } from './pool.ts'

export const MAP_VERSION = '202612271701'

export interface InitialPlacement {
  spawn?: Pose
  routeStart?: number
  spawns?: Array<Pose & { interior?: number; wanted?: number }>
  vehicles?: Record<string, Pose & { parked?: boolean }>
}

interface MapModule {
  groundHeight: CityMap['height']
  surfaceHeight: (point: Point) => number
  routeBetween: CityMap['path']
  isOnRoad: CityMap['isOnRoad']
  redSignal: CityMap['redSignal']
  interiorHeight: CityMap['interiorHeight']
}

export async function loadCityMap(): Promise<CityMap> {
  const data = await readFile(new URL('../.generated/city.json', import.meta.url), 'utf8')
  const map: MapData = JSON.parse(data)
  if (map.mapVersion !== MAP_VERSION || !map.sidewalks?.length || !map.police || !map.talgat?.fans.length ||
      !map.barReactions?.hushStart || !map.barReactions.cues.length) {
    throw new Error(`Карта должна быть из сборки KuzmaTA ${MAP_VERSION}. Повторите экспорт карты.`)
  }
  const terrain: MapModule = await import(new URL('../.generated/terrain.mjs', import.meta.url).href)
  const poolRules: PoolRules = await import(new URL('../.generated/pool.mjs', import.meta.url).href)
  const teslaSpawn = { ...offset(map.teslaSpawn, 1.45, 0), yaw: map.teslaSpawn.yaw }
  return {
    ...map,
    spawn: { ...offset(map.teslaSpawn, 2, 1.8), yaw: map.spawn.yaw },
    teslaSpawn,
    mopedSpawn: map.mopedSpawn ?? { ...offset(teslaSpawn, 3.7, -0.6), yaw: teslaSpawn.yaw },
    height: (x, z) => terrain.surfaceHeight({ x, z }),
    path: terrain.routeBetween,
    isOnRoad: terrain.isOnRoad,
    redSignal: terrain.redSignal,
    interiorHeight: terrain.interiorHeight,
    poolRules,
  }
}
