import { randomUUID } from 'node:crypto'
import { type OpenAI } from 'openai'
import {
  type CampaignBrief,
  type CampaignCreationRequest,
  type CampaignCreationStatus,
  type TurnFailureCode,
} from '@infinite-worlds/contracts'
import {
  creationProfiles,
  qualityTiming,
  type OpenAiConfig,
} from '../ai/config.ts'
import {
  CreationFailure,
  type ResponseProblem,
  creationAbortReason,
  describeCreationProviderFailure,
  providerRequestId,
  providerResponseId,
  type CreationDiagnostic,
} from '../ai/creation-diagnostics.ts'
import {
  createOpenAiProvider,
  financialResponseProblem,
  parseCampaignCandidate,
  type AiTransportOptions,
} from '../ai/responses.ts'
import { type openCampaignStorage } from '../storage/campaign-storage.ts'
import { type FundedWork, type JobAttempt } from '../storage/finance.ts'
import {
  backgroundLimits,
  type BackgroundOwner,
} from '../storage/background-generation.ts'
import { isModel, usageSchema } from '../ai/pricing.ts'
import { GameError } from './game-error.ts'
import { initialWorld, stableId } from './model.ts'
import {
  preparePublicNarration,
  publicNarrativeContext,
} from './public-narration.ts'
import { sceneChoices } from './rules.ts'
import { validatePlayableCampaign } from './campaign-validation.ts'
import {
  normalizeCampaignCandidate,
  type CampaignDefinition,
} from './campaign-definition.ts'

const creationDeadlineMs = 420_000
const creationLeaseMs = 20_000
const creationRenewMs = 5_000

function waitForPoll(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, delay)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

export function createCampaignCreationService(
  getStorage: () => ReturnType<typeof openCampaignStorage>,
  options: {
    openAi?: OpenAiConfig
    aiTransport?: AiTransportOptions
    clock?: () => number
  },
) {
  const config = options.openAi
  const provider = config && createOpenAiProvider(config, options.aiTransport)
  const clock = options.clock ?? Date.now
  const shutdown = new AbortController()
  const running = new Set<Promise<void>>()

  const backgroundEnabled =
    !!provider &&
    !(
      options.aiTransport?.fetch &&
      options.aiTransport.foregroundGeneratorFixture
    )
  let recoveryTimer: ReturnType<typeof setInterval> | undefined

  async function publishOpening(
    definition: CampaignDefinition,
    scenario: ReturnType<typeof validatePlayableCampaign>,
    language: CampaignBrief['language'],
    work: FundedWork<JobAttempt>,
    signal: AbortSignal,
    checkDeadline: () => void,
    complete: () => void,
    qualityFirst: boolean,
  ) {
    const active = provider!
    const storage = getStorage()
    const { attempt } = work
    const seed = {
      ...scenario.seed,
      id: attempt.campaignId,
      scene: { title: definition.title, choices: [], blocks: [] },
    }
    const world = initialWorld(seed, true)
    const intro = [definition.role, definition.premise].join(' ')
    const context = publicNarrativeContext(
      world,
      language,
      undefined,
      qualityFirst,
    )
    const description =
      qualityFirst &&
      seed.locations.find(
        ({ id, knownToPlayer }) =>
          knownToPlayer && id === seed.playerLocationId,
      )?.description
    if (description) context.publicLocationDescription = description
    const narration = preparePublicNarration(
      world,
      [
        {
          id: stableId(attempt.campaignId, 'opening'),
          visibility: 'required',
          kind: 'description',
          detail: intro,
        },
      ],
      context,
      seed.facts,
      { definition },
      qualityFirst,
    )
    checkDeadline()
    const draft = await active.opening(
      narration.input,
      work,
      storage.finance,
      signal,
      qualityFirst,
    )
    checkDeadline()
    const { choices, choicePlans } = sceneChoices(world, scenario)
    const blocks = narration.render(draft).blocks
    checkDeadline()
    storage.createCampaign(
      {
        ...seed,
        scene: {
          ...seed.scene,
          blocks,
          choices,
        },
        choicePlans,
      },
      definition,
      complete,
    )
  }

  function track(task: Promise<void>) {
    running.add(task)
    void task.then(
      () => running.delete(task),
      () => running.delete(task),
    )
  }

  function observeBackground(
    token: BackgroundOwner,
    response: OpenAI.Responses.Response,
    httpStatus: number,
  ) {
    const { background } = getStorage()
    const { row } = background.get(token)
    const { status, service_tier: tier, model } = response
    const responseId = providerResponseId(response.id)
    const terminal = [
      'completed',
      'failed',
      'incomplete',
      'cancelled',
    ].includes(status ?? '')
    const identity = responseId === row.response_id
    const expected = model === row.funded_model && tier === 'default'
    const usage = usageSchema.safeParse(response.usage).data
    const acceptedUsage = identity && terminal ? usage : undefined
    const metadata = {
      phase: 'generate' as const,
      step: 'response' as const,
      httpStatus,
      requestId: row.request_id ?? undefined,
      responseId: row.response_id ?? undefined,
      terminal: identity && terminal,
      usageReceived: !!acceptedUsage,
    }
    if (
      identity &&
      model === row.funded_model &&
      (tier == null || tier === 'default') &&
      (status === 'queued' || status === 'in_progress')
    ) {
      background.observe(token, status)
      return true
    }
    const problem: ResponseProblem | undefined = !identity
      ? { reason: 'response_identity' }
      : !isModel(row.funded_model) || model !== row.funded_model
        ? { reason: 'model_mismatch' }
        : tier !== 'default' && (terminal || tier != null)
          ? { reason: 'tier_mismatch' }
          : !terminal
            ? { reason: 'response_shape' }
            : financialResponseProblem(
                response,
                row.funded_model,
                {
                  inputCeiling: row.input_upper,
                  outputCeiling: row.output_limit,
                  reservedNano: BigInt(row.funded_reserve),
                },
                acceptedUsage,
              )
    let diagnostic: CreationDiagnostic | undefined
    let candidateJson: string | undefined
    if (problem) {
      diagnostic = { ...metadata, ...problem }
    } else {
      try {
        candidateJson = provider!.backgroundCandidate(
          response,
          row.candidate_limit_bytes,
        )
      } catch (error) {
        diagnostic = describeCreationProviderFailure(
          metadata,
          shutdown.signal,
          error,
          status !== 'completed'
            ? {
                code:
                  response.error?.code ?? response.incomplete_details?.reason,
              }
            : undefined,
        )
      }
    }
    background.terminal(
      token,
      {
        outcome: !identity
          ? 'background_identity'
          : terminal && status
            ? status
            : 'invalid_response',
        terminal: identity && terminal,
        latencyMs: Math.max(0, clock() - row.sent_at),
        requestId: row.request_id ?? undefined,
        responseId: row.response_id ?? undefined,
        model:
          identity && typeof model === 'string' && isModel(model)
            ? model
            : undefined,
        tier:
          identity &&
          ['default', 'flex', 'priority', 'auto', 'scale'].includes(tier ?? '')
            ? tier
            : undefined,
        usage: acceptedUsage,
        diagnostic: diagnostic && {
          reason: diagnostic.reason,
          issues: diagnostic.issues,
        },
      },
      diagnostic,
      candidateJson,
      !identity || !expected || !terminal,
    )
    return false
  }

  async function runBackground(
    token: BackgroundOwner,
    manual: boolean,
    initial?: Awaited<
      ReturnType<NonNullable<typeof provider>['prepareBackground']>
    >,
  ) {
    const { background, finance, jobs } = getStorage()
    const heartbeat = setInterval(() => {
      try {
        background.renew(token)
      } catch {
        abort.abort('lease_lost')
      }
    }, creationRenewMs)
    const abort = new AbortController()
    const signal = AbortSignal.any([shutdown.signal, abort.signal])
    let phase: CreationDiagnostic['phase'] = 'generate'
    let openingStarted = false
    let openingTimer: ReturnType<typeof setTimeout> | undefined
    try {
      if (initial) {
        const { row } = background.get(token)
        const result = await provider!.backgroundPost(
          initial.body,
          row.operation_id,
          signal,
          row.quality_first === 1,
        )
        const id = providerResponseId(result.data.id)
        if (!id)
          throw new CreationFailure('temporary', {
            phase,
            step: 'response',
            reason: 'invalid_response',
            httpStatus: result.response.status,
            requestId: providerRequestId(result.request_id),
          })
        background.remember(token, id, providerRequestId(result.request_id))
        observeBackground(token, result.data, result.response.status)
      }
      while (true) {
        signal.throwIfAborted()
        const state = jobs.creationStatus(token.id)
        if (state?.status !== 'pending') return
        const remote = background.get(token)
        const { row } = remote
        if (row.state === 'staged') {
          let definition = remote.checkpoint
          let normalizedPassport = false
          if (!definition) {
            try {
              const candidate = background.readCandidate(token)
              const normalized = normalizeCampaignCandidate(candidate)
              normalizedPassport = normalized !== candidate
              definition = parseCampaignCandidate(normalized)
            } catch (error) {
              background.retainRejectedCandidate(
                token,
                describeCreationProviderFailure(
                  {
                    phase,
                    step: 'validation',
                    terminal: true,
                    usageReceived: true,
                  },
                  signal,
                  error,
                ),
              )
              return
            }
          }
          let scenario: ReturnType<typeof validatePlayableCampaign>
          try {
            scenario = validatePlayableCampaign(
              row.campaign_id,
              definition,
              remote.brief.language,
            )
          } catch {
            if (remote.checkpoint) {
              background.close(token, 'invalid_provider_response', {
                phase,
                step: 'validation',
                reason: 'invalid_definition',
              })
            } else {
              background.retainRejectedCandidate(token, {
                phase,
                step: 'validation',
                reason: 'invalid_definition',
              })
            }
            return
          }
          background.checkpoint(token, definition, normalizedPassport)
          phase = 'opening'
          const qualityFirst = row.quality_first === 1
          const openingMs = qualityFirst
            ? qualityTiming.connectMs + qualityTiming.streaming.opening.callMs
            : config!.connectMs + 35_000
          const remaining = row.deadline_at - clock()
          if (!remote.work.reservations.length || remaining < openingMs) {
            background.close(token, 'interrupted', {
              phase,
              step: 'response',
              reason: 'job_deadline',
            })
            return
          }
          openingTimer = setTimeout(
            () => abort.abort('job_deadline'),
            remaining,
          )
          const checkDeadline = () => {
            if (clock() >= row.deadline_at) abort.abort('job_deadline')
            signal.throwIfAborted()
            background.get(token)
          }
          openingStarted = true
          await publishOpening(
            definition,
            scenario,
            remote.brief.language,
            remote.work,
            signal,
            checkDeadline,
            () => background.close(token),
            qualityFirst,
          )
          return
        }
        const now = clock()
        const cutoff = manual
          ? row.recover_until
          : (row.auto_deadline_at ?? row.deadline_at)
        if (
          now >= cutoff ||
          (!manual && row.auto_polls >= backgroundLimits.automatic) ||
          (manual && row.manual_polls >= backgroundLimits.manual)
        ) {
          background.park(token, true, {
            phase,
            step: 'response',
            reason: 'job_deadline',
          })
          return
        }
        const nextPollAt = Math.max(row.next_poll_at, finance.retryAfter())
        if (nextPollAt > now) {
          await waitForPoll(Math.min(nextPollAt, cutoff) - now, signal)
          continue
        }
        const poll = background.reserveGet(token, manual)
        if (!poll) continue
        const timeout = AbortSignal.timeout(poll.timeout)
        const pollSignal = AbortSignal.any([signal, timeout])
        try {
          const result = await provider!.backgroundGet(
            poll.id,
            pollSignal,
            poll.timeout,
          )
          observeBackground(token, result.data, result.response.status)
        } catch (error) {
          signal.throwIfAborted()
          if (!(error instanceof CreationFailure)) throw error
          const { diagnostic, restriction } = error
          if (diagnostic.httpStatus === 404 || diagnostic.httpStatus === 410) {
            background.terminal(
              token,
              {
                outcome: 'background_unavailable',
                terminal: false,
                latencyMs: Math.max(0, clock() - row.sent_at),
                responseId: poll.id,
                requestId: row.request_id ?? undefined,
              },
              diagnostic,
            )
            return
          }
          if (diagnostic.httpStatus && diagnostic.httpStatus < 500) {
            background.park(token, true, diagnostic, restriction)
            return
          }
        }
        if (manual) {
          const current = jobs.creationStatus(token.id)
          if (current?.status !== 'pending') return
          if (background.get(token).row.state !== 'staged') {
            background.park(token, true)
            return
          }
        }
      }
    } catch (error) {
      try {
        const remote = background.get(token)
        const providerFailure =
          error instanceof CreationFailure ? error : undefined
        const diagnostic =
          providerFailure?.diagnostic ??
          describeCreationProviderFailure(
            { phase, step: 'response' },
            signal,
            error,
          )
        const code =
          error instanceof GameError
            ? error.code === 'input_unverified'
              ? 'temporary'
              : error.code
            : 'interrupted'
        if (remote.row.state === 'sending') {
          background.terminal(
            token,
            {
              outcome: code === 'provider_busy' ? code : diagnostic.reason,
              terminal: false,
              latencyMs: Math.max(0, clock() - remote.row.sent_at),
              requestId: diagnostic.requestId,
              block: providerFailure?.restriction?.block,
              retryAfter: providerFailure?.restriction?.retryAfter,
            },
            diagnostic,
          )
        } else if (openingStarted) {
          background.close(token, code, diagnostic)
        } else {
          background.park(token, manual, diagnostic)
        }
      } catch {
        // Loss of lease leaves the newer owner or finance recovery in control.
      }
    } finally {
      clearTimeout(openingTimer)
      clearInterval(heartbeat)
    }
  }

  function scanRecovery() {
    const { background, finance } = getStorage()
    background.cleanupExpiredCandidates()
    if (background.needsExpiry()) finance.recover()
    for (const { job_id: id } of background.recoverable()) {
      const token = background.claim(id, false)
      if (token) track(runBackground(token, false))
    }
  }

  return {
    status(key: string) {
      return getStorage().jobs.creationStatus(key)
    },
    startRecovery() {
      if (!backgroundEnabled) return
      scanRecovery()
      recoveryTimer = setInterval(scanRecovery, 2000)
      recoveryTimer.unref()
    },
    recover(id: string) {
      const storage = getStorage()
      const current = storage.jobs.creationStatus(id)
      if (
        backgroundEnabled &&
        !shutdown.signal.aborted &&
        current?.status === 'failed' &&
        current.recovery === 'recover_background'
      ) {
        const token = storage.background.claim(id, true)
        if (token) track(runBackground(token, true))
      }
      return storage.jobs.creationStatus(id)
    },
    submit(request: CampaignCreationRequest): CampaignCreationStatus {
      shutdown.signal.throwIfAborted()
      const { brief } = request
      const storage = getStorage()
      let funded: FundedWork<JobAttempt> | undefined
      let qualityFirst = config?.qualityFirst ?? false
      const reserved = storage.jobs.startCreation(
        request,
        creationLeaseMs,
        (attempt, resumed) => {
          if (!provider || !config) throw new GameError('provider_auth')
          if (!config.budget.work) throw new GameError('budget_exceeded')
          if (resumed)
            qualityFirst = storage.background.openingUsesQualityFirst(
              attempt.jobId,
            )
          else if (backgroundEnabled)
            storage.background.assertCandidateCapacity()
          funded = storage.finance.reserve(
            attempt,
            creationProfiles(qualityFirst),
            resumed ? ['opening'] : ['generate', 'opening'],
            config.budget,
          )
        },
      )
      if (reserved.kind === 'existing') return reserved.status
      if (!provider || !funded) throw new GameError('storage_unavailable')
      const { attempt, checkpoint } = reserved
      const work = funded
      const active = provider
      const abort = new AbortController()
      const deadlineMs = qualityFirst
        ? qualityTiming.creationMs
        : creationDeadlineMs
      const endsAt = clock() + deadlineMs
      const signal = AbortSignal.any([shutdown.signal, abort.signal])
      const deadline = setTimeout(() => abort.abort('job_deadline'), deadlineMs)
      const checkDeadline = () => {
        if (clock() >= endsAt) abort.abort('job_deadline')
        signal.throwIfAborted()
      }
      const heartbeat = setInterval(() => {
        try {
          checkDeadline()
          // Keep the lease through the deadline so the owner can finalize failure.
          storage.jobs.renew(attempt, clock() + creationLeaseMs)
        } catch {
          abort.abort('lease_lost')
        }
      }, creationRenewMs)

      async function execute() {
        if (!checkpoint && backgroundEnabled) {
          try {
            const input = await active.prepareBackground(
              { brief, variety: randomUUID() },
              work,
              storage.finance,
              signal,
              qualityFirst,
            )
            checkDeadline()
            const token = storage.background.begin(
              work,
              input.digest,
              input.verifiedInputCount,
              config!.budget,
              endsAt,
              qualityFirst,
            )
            clearTimeout(deadline)
            clearInterval(heartbeat)
            await runBackground(token, false, input)
          } catch (error) {
            const diagnostic =
              error instanceof CreationFailure
                ? error.diagnostic
                : describeCreationProviderFailure(
                    { phase: 'generate', step: 'count' },
                    signal,
                    error,
                  )
            const code =
              error instanceof GameError && error.code !== 'input_unverified'
                ? error.code
                : 'temporary'
            storage.jobs.fail(attempt, code, diagnostic)
            storage.finance.releaseUnused(work)
          } finally {
            clearTimeout(deadline)
            clearInterval(heartbeat)
          }
          return
        }
        let phase: CreationDiagnostic['phase'] = checkpoint
          ? 'opening'
          : 'generate'
        try {
          const definition =
            checkpoint ??
            (await active.generate(
              { brief, variety: randomUUID() },
              work,
              storage.finance,
              signal,
            ))
          checkDeadline()
          const scenario = checked(definition, phase)
          checkDeadline()
          if (!checkpoint) storage.jobs.saveDefinition(attempt, definition)

          phase = 'opening'
          await publishOpening(
            definition,
            scenario,
            brief.language,
            work,
            signal,
            checkDeadline,
            () => storage.jobs.completeCreation(attempt),
            qualityFirst,
          )
        } catch (error) {
          const reason = creationAbortReason(signal)
          const code: TurnFailureCode =
            reason === 'server_shutdown'
              ? 'interrupted'
              : error instanceof GameError && error.code !== 'input_unverified'
                ? error.code
                : 'temporary'
          const diagnostic =
            error instanceof CreationFailure
              ? error.diagnostic
              : reason
                ? { phase, step: 'response' as const, reason }
                : undefined
          storage.jobs.fail(attempt, code, diagnostic)
        } finally {
          clearTimeout(deadline)
          clearInterval(heartbeat)
          storage.finance.releaseUnused(work)
        }
      }

      function checked(
        definition: CampaignDefinition,
        phase: CreationDiagnostic['phase'],
      ) {
        try {
          return validatePlayableCampaign(
            attempt.campaignId,
            definition,
            brief.language,
          )
        } catch {
          throw new CreationFailure('invalid_provider_response', {
            phase,
            step: 'validation',
            reason: 'invalid_definition',
          })
        }
      }

      track(execute())
      return { status: 'pending', stage: checkpoint ? 'opening' : 'generating' }
    },
    async stop() {
      clearInterval(recoveryTimer)
      shutdown.abort('server_shutdown')
      await Promise.allSettled(running)
    },
  }
}
