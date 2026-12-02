import { ZodError } from 'zod'
import { GameError } from '../game/game-error.ts'

type StorageErrorCode =
  | 'invalid_input'
  | 'invalid_change'
  | 'campaign_missing'
  | 'campaign_busy'
  | 'version_conflict'
  | 'key_conflict'
  | 'attempt_inactive'
  | 'conflict'
  | 'busy'
  | 'unavailable'

export class StorageError extends Error {
  readonly code: StorageErrorCode

  constructor(code: StorageErrorCode) {
    super(code)
    this.name = 'StorageError'
    this.code = code
  }
}

export function storageOperation<T>(action: () => T): T {
  try {
    return action()
  } catch (error) {
    if (error instanceof StorageError || error instanceof GameError) {
      throw error
    }
    if (error instanceof ZodError) {
      throw new StorageError('invalid_input')
    }
    const driverError =
      error instanceof Error && error.cause instanceof Error
        ? error.cause
        : error
    const code =
      driverError instanceof Error && 'code' in driverError
        ? driverError.code
        : undefined
    if (typeof code === 'string') {
      if (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED')) {
        throw new StorageError('busy')
      }
      if (code.startsWith('SQLITE_CONSTRAINT')) {
        throw new StorageError('conflict')
      }
    }
    throw new StorageError('unavailable')
  }
}
