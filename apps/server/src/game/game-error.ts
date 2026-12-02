import { type TurnFailureCode } from '@infinite-worlds/contracts'

export class GameError extends Error {
  readonly code: TurnFailureCode

  constructor(code: TurnFailureCode) {
    super(code)
    this.name = 'GameError'
    this.code = code
  }
}
