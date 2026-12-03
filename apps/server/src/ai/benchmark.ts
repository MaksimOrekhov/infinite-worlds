import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { stableId } from '../game/model.ts'
import { southernRange } from '../game/fixtures.ts'
import { loadAiConfig, type ModelProfile, type OpenAiConfig } from './config.ts'
import {
  createOpenAiProvider,
  readVerifiedCounts,
  type AiTransportOptions,
} from './responses.ts'
import { maximumCost, tariffVersion } from './pricing.ts'
import { requestDigest, responsesRequest, tokenCountRequest } from './wire.ts'
import { openCampaignStorage } from '../storage/campaign-storage.ts'
import { type FundedTurn } from '../storage/finance.ts'
import {
  migrateDatabase,
  openMigratedDatabase,
  resolveDatabasePath,
} from '../storage/database.ts'

import { benchmarkSamples as samples, type Sample } from './benchmark-cases.ts'
import { GameError } from '../game/game-error.ts'
import { claimLocalSpending } from './local-spending.ts'

function profile(sample: Sample): ModelProfile {
  return {
    model: sample.model,
    effort: 'low',
    input: 4096,
    output: sample.phase === 'interpret' ? 1024 : 2048,
  }
}

export function benchmarkManifest(includeInputs = false) {
  const cases = samples.map((sample) => {
    const settings = profile(sample)
    const body = responsesRequest(sample.phase, settings, sample.input)
    return {
      id: sample.id,
      model: sample.model,
      phase: sample.phase,
      expected: sample.expected,
      digest: requestDigest(body),
      conditionalNanoUsd: maximumCost(
        settings.model,
        settings.input,
        settings.output,
      ).toString(),
      ...(includeInputs ? { countInput: tokenCountRequest(body) } : {}),
    }
  })
  return {
    tariff: tariffVersion,
    generations: cases.length,
    auxiliaryHttpCalls: 0,
    conditionalNanoUsd: cases
      .reduce((total, entry) => total + BigInt(entry.conditionalNanoUsd), 0n)
      .toString(),
    cases,
  }
}

async function run(requested: string | undefined, maximum: string | undefined) {
  if (
    process.env.IW_BENCHMARK_APPROVED !== '1' ||
    process.env.CI ||
    !requested ||
    !/^[1-9][0-9]{0,15}$/u.test(requested) ||
    maximum !== String(samples.length)
  )
    throw new Error(
      'Benchmark requires explicit approval, --max-generations 32 and --budget-nanousd',
    )
  const config = loadAiConfig(process.env)
  if (config.mode !== 'openai' || !config.verifiedCountsFile)
    throw new Error(
      'Benchmark requires OpenAI mode and approved input attestations',
    )
  const budget = BigInt(requested)
  const spending = claimLocalSpending('benchmark')
  try {
    await runBenchmark(config, budget, {
      path: resolveDatabasePath('.local/data/openai-benchmark.sqlite'),
      write: (entry) => console.log(JSON.stringify(entry)),
    })
  } finally {
    spending.close()
  }
}

class BenchmarkLedgerError extends Error {
  readonly reason: string

  constructor(reason: string) {
    super('Benchmark stopped by financial checks: ' + reason)
    this.reason = reason
  }
}

export async function runBenchmark(
  config: OpenAiConfig,
  budget: bigint,
  options: {
    path: string
    write: (entry: Record<string, unknown>) => void
    transport?: AiTransportOptions
  },
) {
  if (budget <= 0n || budget > config.budget.application)
    throw new Error('Benchmark budget exceeds configured application limit')
  const policy = { ...config.budget, application: budget }
  const counts = readVerifiedCounts(config.verifiedCountsFile)
  if (!counts) throw new Error('Benchmark requires input attestations')
  let estimated = 0n
  for (const sample of samples) {
    const settings = profile(sample)
    const digest = requestDigest(
      responsesRequest(sample.phase, settings, sample.input),
    )
    const input = counts[digest]
    if (!input || input > settings.input)
      throw new Error(
        'Benchmark input attestation missing or over limit: ' + digest,
      )
    const cost = maximumCost(settings.model, input, settings.output)
    if (cost > policy.request || cost > policy.turn)
      throw new Error(
        'Benchmark request exceeds configured request or turn limit',
      )
    estimated += cost
  }
  if (estimated > policy.application || estimated > policy.campaign)
    throw new Error('Benchmark exceeds its explicit token-cost limits')

  const { path, write, transport } = options
  await migrateDatabase(path)
  const storage = openCampaignStorage(path)
  const reader = openMigratedDatabase(path)
  const id = stableId('benchmark', 'ledger')
  function requireReadyLedger() {
    const usage = storage.finance.usage(undefined, policy)
    if (usage.unknownCount > 0 || BigInt(usage.unknownNano) !== 0n)
      throw new BenchmarkLedgerError('unknown_charge')
    if (usage.blocked) throw new BenchmarkLedgerError(usage.blocked)
    // Amounts alone cannot detect an inconsistent zero-valued active record.
    const active = reader
      .prepare(
        "SELECT 1 FROM usage_records WHERE billing_state IN ('reserved', 'dispatching') LIMIT 1",
      )
      .get()
    if (active || BigInt(usage.reservedNano) !== 0n)
      throw new BenchmarkLedgerError('active_reservation')
    return usage
  }
  try {
    storage.finance.recover()
    requireReadyLedger()
    storage.finance.configure(policy)
    const spent = requireReadyLedger()
    if (
      BigInt(spent.confirmedNano) + estimated > policy.application ||
      BigInt(storage.finance.usage(id).confirmedNano) + estimated >
        policy.campaign
    )
      throw new BenchmarkLedgerError('insufficient_series_budget')
    if (!storage.loadPublicCampaign(id)) {
      storage.createCampaign({
        ...structuredClone(southernRange.seed),
        id,
        scene: { title: 'Benchmark', blocks: [], choices: [] },
      })
    }

    write({
      kind: 'benchmark',
      ...benchmarkManifest(false),
      estimatedNanoUsd: estimated.toString(),
    })
    const narrationTotals = {
      scenes: 0,
      invalidScenes: 0,
      accepted: 0,
      rejected: 0,
      replaced: 0,
      fallback: 0,
      required: 0,
    }
    for (const sample of samples) {
      requireReadyLedger()
      const profiles = { ...config.profiles, [sample.phase]: profile(sample) }
      const provider = createOpenAiProvider(
        { ...config, profiles, budget: policy, qualityFirst: false },
        { ...transport, requireKnownCharges: true },
      )
      const key = randomUUID()
      const request = {
        idempotencyKey: key,
        expectedWorldVersion: 0,
        action: {
          type: 'freeText' as const,
          text: `${sample.id} ${sample.model} ${sample.phase}`,
        },
      }
      let funded: FundedTurn | undefined
      const turn = storage.reserveTurn(
        id,
        request,
        config.leaseMs,
        (attempt) => {
          funded = storage.finance.reserve(
            attempt,
            profiles,
            [sample.phase],
            policy,
          )
        },
      )
      if (turn.status !== 'reserved' || !funded)
        throw new Error('Could not reserve benchmark sample')
      const deadline = Date.now() + config.deadlineMs
      const stop = new AbortController()
      const signal = AbortSignal.any([
        stop.signal,
        AbortSignal.timeout(config.deadlineMs),
      ])
      const heartbeat = setInterval(() => {
        try {
          storage.renewTurn(turn.attempt, config.leaseMs, deadline)
        } catch {
          stop.abort()
        }
      }, config.renewMs)
      let failure: unknown
      let settled = false
      try {
        let proposal: Awaited<ReturnType<typeof provider.interpret>> | undefined
        let rawOutput: { type: 'text' | 'refusal'; text: string }[] | undefined
        let evaluation:
          ReturnType<Sample['evaluate']> | { valid: false; error: string }
        try {
          if (sample.phase === 'interpret') {
            proposal = await provider.interpret(
              sample.input,
              funded,
              storage.finance,
              signal,
            )
            evaluation = sample.evaluate(proposal)
          } else {
            const draft = await provider.narrate(
              sample.input,
              funded,
              storage.finance,
              signal,
              (output) => {
                rawOutput = output
              },
            )
            const result = sample.evaluate(draft)
            evaluation = result
            narrationTotals.scenes++
            for (const key of [
              'accepted',
              'rejected',
              'replaced',
              'fallback',
              'required',
            ] as const)
              narrationTotals[key] += result.stats[key]
          }
        } catch (error) {
          if (sample.phase === 'narrate') narrationTotals.invalidScenes++
          evaluation = {
            valid: false,
            error:
              error instanceof GameError ? error.code : 'benchmark_failure',
          }
          failure = error
        }
        const metrics = reader
          .prepare(
            `
          SELECT input_tokens, cached_input_tokens, cache_write_30m, cache_write_12h, output_tokens,
            reasoning_tokens, first_output_ms, first_text_ms, latency_ms, actual_nano, billing_state,
            actual_model, service_tier
          FROM usage_records WHERE campaign_id = ? AND operation_id = ?
        `,
          )
          .get(id, funded.reservations[0].operationId) as
          | {
              billing_state: string
              actual_nano: number | null
              actual_model: string | null
              service_tier: string | null
            }
          | undefined
        settled =
          metrics?.billing_state === 'settled' &&
          metrics.actual_nano !== null &&
          metrics.actual_model === sample.model &&
          metrics.service_tier === 'default'
        write({
          kind: 'sample',
          id: sample.id,
          model: sample.model,
          phase: sample.phase,
          expected: sample.expected,
          proposal,
          rawOutput,
          evaluation,
          metrics,
        })
      } finally {
        clearInterval(heartbeat)
        storage.finance.releaseUnused(funded)
        storage.failTurn(turn.attempt, 'rejected')
      }
      requireReadyLedger()
      if (!settled) throw new BenchmarkLedgerError('unsettled_sample')
      if (
        failure &&
        !(
          failure instanceof GameError &&
          [
            'invalid_provider_response',
            'provider_refused',
            'provider_incomplete',
          ].includes(failure.code)
        )
      )
        throw failure
    }
    write({
      kind: 'totals',
      narration: {
        ...narrationTotals,
        fallbackRate: narrationTotals.required
          ? narrationTotals.fallback / narrationTotals.required
          : 0,
      },
      ...storage.finance.usage(undefined, policy),
    })
  } catch (error) {
    write({
      kind: 'aborted',
      reason:
        error instanceof BenchmarkLedgerError
          ? error.reason
          : error instanceof GameError
            ? error.code
            : 'benchmark_failure',
      ...storage.finance.usage(undefined, policy),
    })
    throw error
  } finally {
    reader.close()
    storage.close()
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      run: { type: 'boolean' },
      'max-generations': { type: 'string' },
      'budget-nanousd': { type: 'string' },
      'emit-count-inputs': { type: 'boolean' },
    },
  })
  if (values.run) await run(values['budget-nanousd'], values['max-generations'])
  else
    console.log(
      JSON.stringify(
        { dryRun: true, ...benchmarkManifest(values['emit-count-inputs']) },
        null,
        2,
      ),
    )
}
