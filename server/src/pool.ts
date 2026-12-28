interface Opponent {
  name: string
  skill: string
}

interface Ball {
  x: number
  y: number
  vx: number
  vy: number
  sunk: boolean
  orientation: { x: number; y: number; z: number; w: number }
}

interface Shot {
  angle: number
  power: number
  calledPocket: number
  place?: { x: number; y: number }
}

type Sound = (kind: string, force: number) => void

interface Game {
  opponent?: Opponent
  balls: Ball[]
  turn: number
  angle: number
  power: number
  calledPocket: number
  shots: number
  fouls: number
  rolling: boolean
  inHand: boolean
  onEight: boolean
  winner: number | null
  finished: boolean
  solids: number | null
  note: string
  shoot: (sound: Sound) => void
  advance: (elapsed: number, sound: Sound) => void
  placeCue: (x: number, y: number) => boolean
}

export interface PoolRules {
  PoolGame: new (opponent?: Opponent) => Game
  opponentShot: (game: Game) => Shot
}

export class PoolTable {
  owner = ''
  revision = 0
  #game?: Game
  #nextShot = 0
  readonly rules: PoolRules
  readonly index: number
  readonly guests: Opponent[]

  constructor(rules: PoolRules, index: number, guests: Opponent[]) {
    this.rules = rules
    this.index = index
    this.guests = guests
  }

  claim(id: string, name: unknown) {
    if (this.owner && this.owner !== id) return false
    if (typeof name !== 'string') return false
    const opponent = this.guests.find(guest => guest.name === name)
    if (name && !opponent) return false
    if (this.#game && !this.#game.finished) {
      if ((this.#game.opponent?.name ?? '') !== name) return false
    } else {
      this.#game = new this.rules.PoolGame(opponent)
      this.#nextShot = 0
    }
    this.owner = id
    this.revision++
    return true
  }

  release(id: string) {
    if (this.owner !== id) return
    this.owner = ''
    this.revision++
  }

  continuing(opponent: string) {
    return this.#game?.opponent?.name === opponent && !this.#game.finished
  }

  shoot(id: string, shot: Record<string, unknown>, emit: Sound) {
    const game = this.#game
    if (!game || this.owner !== id || game.finished || game.rolling || game.turn !== 0 || this.revision !== shot.revision) return
    const { angle, power, calledPocket, x, y } = shot
    if (typeof angle !== 'number' || !Number.isFinite(angle) ||
        typeof power !== 'number' || !Number.isFinite(power) || power < 1 || power > 100 ||
        typeof calledPocket !== 'number' || !Number.isInteger(calledPocket) ||
        calledPocket < (game.onEight ? 0 : -1) || calledPocket > 5) return
    if (game.inHand && typeof x === 'number' && typeof y === 'number' &&
        (x !== game.balls[0].x || y !== game.balls[0].y) && !game.placeCue(x, y)) return
    this.#shoot(game, { angle, power, calledPocket }, emit)
  }

  #shoot(game: Game, shot: Shot, emit: Sound) {
    game.angle = shot.angle
    game.power = shot.power
    game.calledPocket = shot.calledPocket
    game.shoot(emit)
    this.#nextShot = 0
    this.revision++
  }

  step(elapsed: number, now: number, emit: Sound) {
    const game = this.#game
    if (!game || game.finished) return
    if (game.rolling) {
      game.advance(elapsed, emit)
      this.revision++
    } else if (this.owner && game.turn === 1) {
      if (!this.#nextShot) this.#nextShot = now + 1.3
      if (now >= this.#nextShot) {
        const shot = this.rules.opponentShot(game)
        if (shot.place) game.placeCue(shot.place.x, shot.place.y)
        this.#shoot(game, shot, emit)
      }
    }
  }

  snapshot() {
    const game = this.#game
    if (!game) return
    return {
      owner: this.owner, revision: this.revision, opponent: game.opponent,
      balls: game.balls.map(({ x, y, vx, vy, sunk, orientation: q }) => ({
        x, y, vx, vy, sunk, orientation: [q.x, q.y, q.z, q.w],
      })),
      turn: game.turn, angle: game.angle, power: game.power, calledPocket: game.calledPocket,
      shots: game.shots, fouls: game.fouls, rolling: game.rolling, inHand: game.inHand,
      winner: game.winner, solids: game.solids, note: game.note,
    }
  }
}
