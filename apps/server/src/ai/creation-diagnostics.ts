import OpenAI from 'openai'
import {
  type CampaignCreationFailureReason,
  type TurnFailureCode,
} from '@infinite-worlds/contracts'
import { GameError } from '../game/game-error.ts'

export type ResponseProblem = {
  reason: CampaignCreationFailureReason
  issues?: { code: string; path: (string | number)[] }[]
}

export class ResponseFailure extends GameError {
  readonly problem: ResponseProblem

  constructor(
    problem: ResponseProblem,
    code: TurnFailureCode = 'invalid_provider_response',
  ) {
    super(code)
    this.problem = problem
  }
}

export type CreationDiagnostic = ResponseProblem & {
  phase: 'generate' | 'opening'
  step: 'count' | 'response' | 'validation'
  httpStatus?: number
  errorCode?: string
  errorType?: string
  requestId?: string
  responseId?: string
  latencyMs?: number
  terminal?: boolean
  usageReceived?: boolean
}

export type ProviderRestriction = {
  code: 'provider_auth' | 'provider_busy'
  block?: 'provider_auth'
  retryAfter?: number
}

export class CreationFailure extends GameError {
  readonly diagnostic: CreationDiagnostic
  readonly restriction?: ProviderRestriction

  constructor(
    code: TurnFailureCode,
    diagnostic: CreationDiagnostic,
    restriction?: ProviderRestriction,
  ) {
    super(code)
    this.diagnostic = diagnostic
    this.restriction = restriction
  }
}

export function creationAbortReason(signal: AbortSignal) {
  const reason: unknown = signal.reason
  switch (reason) {
    case 'connect_timeout':
    case 'idle_timeout':
    case 'phase_deadline':
    case 'job_deadline':
    case 'server_shutdown':
    case 'lease_lost':
      return reason
  }
  return undefined
}

export function providerRequestId(value: unknown) {
  return typeof value === 'string' && /^req_[a-z\d_-]{1,120}$/iu.test(value)
    ? value
    : undefined
}

export function providerResponseId(value: unknown) {
  return typeof value === 'string' && /^resp_[a-z\d_-]{1,120}$/iu.test(value)
    ? value
    : undefined
}

const providerCodes = new Set([
  'authentication_error',
  'billing_hard_limit_reached',
  'content_filter',
  'content_policy_violation',
  'context_length_exceeded',
  'insufficient_quota',
  'invalid_api_key',
  'invalid_json',
  'invalid_prompt',
  'invalid_request_error',
  'invalid_type',
  'max_output_tokens',
  'model_not_found',
  'not_found_error',
  'permission_denied',
  'rate_limit_exceeded',
  'rate_limit_error',
  'server_error',
  'service_unavailable',
  'unsupported_parameter',
  'unsupported_value',
])

function providerCode(value: unknown) {
  return typeof value === 'string' && providerCodes.has(value)
    ? value
    : undefined
}

export function describeCreationProviderFailure(
  input: Omit<CreationDiagnostic, 'reason' | 'errorCode' | 'errorType'>,
  signal: AbortSignal,
  error: unknown,
  terminalError?: { code?: string | null; type?: string | null },
): CreationDiagnostic {
  const apiError = error instanceof OpenAI.APIError ? error : undefined
  const status = apiError?.status
  const httpStatus =
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
      ? status
      : input.httpStatus
  const streamError =
    apiError &&
    !status &&
    !(apiError instanceof OpenAI.APIConnectionError) &&
    !(apiError instanceof OpenAI.APIUserAbortError)
  let reason: CampaignCreationFailureReason = 'transport'
  const abort = creationAbortReason(signal)
  if (abort && !input.terminal) reason = abort
  else if (status !== undefined && status >= 400) reason = 'http_error'
  else if (error instanceof ResponseFailure) reason = error.problem.reason
  else if (terminalError || streamError) reason = 'provider_terminal'
  else if (
    error instanceof OpenAI.APIConnectionTimeoutError &&
    input.httpStatus === undefined
  )
    reason = 'connect_timeout'
  else if (
    error instanceof SyntaxError ||
    (error instanceof GameError && error.code === 'invalid_provider_response')
  )
    reason = 'invalid_response'
  return {
    ...input,
    reason,
    issues: error instanceof ResponseFailure ? error.problem.issues : undefined,
    httpStatus,
    requestId: input.requestId ?? providerRequestId(apiError?.requestID),
    errorCode: providerCode(terminalError?.code ?? apiError?.code),
    errorType: providerCode(terminalError?.type ?? apiError?.type),
  }
}
