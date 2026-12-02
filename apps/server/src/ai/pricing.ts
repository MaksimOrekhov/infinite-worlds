import { z } from 'zod'

export const tariffVersion = 'openai-standard-2026-12-02'
export const tariffSource = 'https://developers.openai.com/api/docs/pricing'
const commonEfforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const optionalEfforts = ['none', ...commonEfforts] as const
export const tariffs = {
  'gpt-6-luna': {
    efforts: optionalEfforts,
    input: 100n,
    read: 10n,
    write30m: 125n,
    write12h: 250n,
    output: 500n,
    maxInput: 922_000,
  },
  'gpt-6.1-terra': {
    efforts: optionalEfforts,
    input: 1000n,
    read: 50n,
    write30m: 1250n,
    write12h: 2500n,
    output: 5000n,
    maxInput: 922_000,
  },
  'gpt-6.2-sol': {
    efforts: commonEfforts,
    input: 2000n,
    read: 100n,
    write30m: 2500n,
    write12h: 5000n,
    output: 10_000n,
    maxInput: 922_000,
  },
} as const

export type ModelId = keyof typeof tariffs
export function isModel(value: string): value is ModelId {
  return Object.hasOwn(tariffs, value)
}

const tokens = z.int().nonnegative()
export const usageSchema = z
  .object({
    input_tokens: tokens,
    output_tokens: tokens,
    total_tokens: tokens,
    input_tokens_details: z.object({
      cached_tokens: tokens,
      cache_write_tokens: tokens,
      cache_write_tokens_details: z
        .object({
          ttl_30m_tokens: tokens,
          ttl_12h_tokens: tokens,
        })
        .optional(),
    }),
    output_tokens_details: z.object({ reasoning_tokens: tokens }),
  })
  .superRefine((usage, ctx) => {
    const { cached_tokens, cache_write_tokens, cache_write_tokens_details } =
      usage.input_tokens_details
    const writes = cache_write_tokens_details
    if (
      usage.total_tokens !== usage.input_tokens + usage.output_tokens ||
      cached_tokens + cache_write_tokens > usage.input_tokens ||
      usage.output_tokens_details.reasoning_tokens > usage.output_tokens ||
      (!writes && cache_write_tokens !== 0) ||
      (writes &&
        writes.ttl_30m_tokens + writes.ttl_12h_tokens !== cache_write_tokens)
    )
      ctx.addIssue({ code: 'custom', message: 'Inconsistent token accounting' })
  })

export type TokenUsage = z.infer<typeof usageSchema>
export function priceUsage(model: ModelId, usage: TokenUsage) {
  const rates = tariffs[model]
  const {
    cached_tokens: cached,
    cache_write_tokens: writes,
    cache_write_tokens_details: breakdown,
  } = usage.input_tokens_details
  const long = usage.input_tokens > 272_000
  const inputCost =
    BigInt(usage.input_tokens - cached - writes) * rates.input +
    BigInt(cached) * rates.read +
    BigInt(breakdown?.ttl_30m_tokens ?? 0) * rates.write30m +
    BigInt(breakdown?.ttl_12h_tokens ?? 0) * rates.write12h
  return (
    inputCost * (long ? 2n : 1n) +
    BigInt(usage.output_tokens) *
      (long ? (rates.output * 3n) / 2n : rates.output)
  )
}

export function maximumCost(model: ModelId, input: number, output: number) {
  const rates = tariffs[model]
  // Standard with 30m cache retention, including the cold-cache case.
  const long = input > 272_000
  return (
    BigInt(input) * rates.write30m * (long ? 2n : 1n) +
    BigInt(output) * (long ? (rates.output * 3n) / 2n : rates.output)
  )
}

export type FundedLimits = {
  inputCeiling: number
  outputCeiling: number
  reservedNano: bigint
}

export function usageFundingViolation(
  model: ModelId,
  usage: TokenUsage,
  limits: FundedLimits,
) {
  if (usage.input_tokens > limits.inputCeiling) return 'input_ceiling'
  if (usage.output_tokens > limits.outputCeiling) return 'output_ceiling'
  if (priceUsage(model, usage) > limits.reservedNano) return 'reserve_exceeded'
  return undefined
}
