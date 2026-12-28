export type PoliceUnit = 'patrol' | 'swat'
export type OfficerWeapon = 'baton' | 'pistol' | 'rifle'

export type Violation = 'speeding' | 'redLight' | 'streetFight' | 'pedestrianHit' | 'courierCall' |
  'civilianTheft' | 'pickupTheft' | 'patrolTheft' | 'patrolShot' | 'patrolRam' | 'officerAttack' | 'officerHit'

export interface PoliceRules {
  levels: Array<{ heat: number; radius: number; speed: number; searchSeconds: number }>
  units: PoliceUnit[]
  violations: Record<Violation, { points: number; text: string; cooldown: number }>
  officerAttacks: Record<OfficerWeapon, { range: number; windup: number; duration: number; cooldown: number; damage: number }>
}

export const raisesLevel = new Set<Violation>(['courierCall', 'civilianTheft', 'patrolRam', 'officerHit'])

export function officerWeapon(unit: PoliceUnit, wanted: number): OfficerWeapon {
  return unit === 'swat' ? 'rifle' : wanted >= 4 ? 'pistol' : 'baton'
}
