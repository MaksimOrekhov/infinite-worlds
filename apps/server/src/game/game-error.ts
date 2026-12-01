export type GameErrorCode =
  | 'action_rejected'
  | 'unsupported_campaign'
  | 'turn_limit'
  | 'invalid_provider_response'
  | 'temporary'

export class GameError extends Error {
  readonly code: GameErrorCode

  constructor(code: GameErrorCode) {
    super(code)
    this.name = 'GameError'
    this.code = code
  }
}
