import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { benchmarkManifest } from './benchmark.ts'

const endpoint = 'https://api.openai.com/v1/responses/input_tokens'
const errorBody = z.object({
  error: z.object({
    type: z.string().nullish(),
    code: z.string().nullish(),
    param: z.string().nullish(),
    message: z.string().nullish(),
  }),
})
const errorTypes = new Set([
  'invalid_request_error',
  'authentication_error',
  'permission_error',
  'rate_limit_error',
  'server_error',
  'api_error',
])
const errorCodes = new Set([
  'unknown_parameter',
  'unsupported_parameter',
  'missing_required_parameter',
  'invalid_value',
  'invalid_type',
  'invalid_api_key',
  'model_not_found',
  'insufficient_quota',
  'billing_hard_limit_reached',
  'rate_limit_exceeded',
  'context_length_exceeded',
])
const parameterNames = new Set([
  'model',
  'input',
  'role',
  'content',
  'instructions',
  'reasoning',
  'effort',
  'tools',
  'text',
  'format',
  'schema',
  'type',
  'truncation',
  'prompt_cache_options',
  'prompt_cache_breakpoint',
  'mode',
  'ttl',
])
const messagePrefixes = [
  'Unknown parameter',
  'Unsupported parameter',
  'Missing required parameter',
  'Invalid value',
  'Invalid type',
  'Incorrect API key',
  'Rate limit reached',
  'You exceeded your current quota',
]

async function safeCountError(response: Response) {
  const parsed = errorBody.safeParse(
    await response.json().catch(() => undefined),
  )
  const error = parsed.success ? parsed.data.error : undefined
  const param = error?.param
  const safeParam =
    param &&
    param.length <= 120 &&
    /^[a-z_]+(?:\.[a-z_]+|\[\d{1,4}\])*$/u.test(param) &&
    param.match(/[a-z_]+/gu)?.every((name) => parameterNames.has(name))
      ? param
      : null
  // Provider prose may echo user data. Keep only known diagnostic phrases
  // plus a parameter path whose components belong to the request schema.
  const prefix = messagePrefixes.find((item) =>
    error?.message?.startsWith(item),
  )
  return {
    type: error?.type && errorTypes.has(error.type) ? error.type : null,
    code: error?.code && errorCodes.has(error.code) ? error.code : null,
    param: safeParam,
    message: (prefix
      ? [prefix, safeParam].filter(Boolean).join(' ')
      : 'OpenAI rejected the input token count request'
    ).slice(0, 160),
  }
}

export async function collectBenchmarkCounts(
  manifest: unknown,
  options: {
    key: string
    fetch?: typeof globalThis.fetch
    write: (entry: Record<string, unknown>) => void
  },
) {
  const expected = benchmarkManifest(true)
  if (
    expected.generations !== 32 ||
    !isDeepStrictEqual(manifest, { dryRun: true, ...expected })
  )
    throw new Error('Regenerate the current benchmark input manifest')
  const { key, write, fetch = globalThis.fetch } = options
  const counts: Record<string, number> = {}
  for (const { digest, model, countInput } of expected.cases) {
    if (Object.hasOwn(counts, digest)) continue
    const sample = { digest, model }
    write({
      ...sample,
      at: new Date().toISOString(),
      event: 'count_requested',
    })
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(countInput),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new Error('Input token count transport failed')
    })
    const requestId = response.headers.get('x-request-id')
    write({
      ...sample,
      at: new Date().toISOString(),
      event: 'count_response',
      status: response.status,
      requestId:
        requestId && /^req_[a-z\d]{1,80}$/iu.test(requestId) ? requestId : null,
      ...(!response.ok ? { error: await safeCountError(response) } : {}),
    })
    if (!response.ok)
      throw new Error('Input token count rejected: HTTP ' + response.status)
    const result = z
      .object({ input_tokens: z.int().positive().max(4096) })
      .safeParse(await response.json().catch(() => undefined))
    if (!result.success) throw new Error('Invalid input token count response')
    const { input_tokens } = result.data
    counts[digest] = input_tokens
    write({
      ...sample,
      at: new Date().toISOString(),
      event: 'count_verified',
      input_tokens,
    })
  }
  return { source: 'responses.input_tokens', tariff: expected.tariff, counts }
}

export async function countBenchmarkInputs() {
  const key = process.env.OPENAI_API_KEY?.trim()
  const destination = '.local/openai-verified-counts.json'
  if (
    !key ||
    process.env.CI ||
    process.env.INFINITE_WORLDS_BROWSER_TEST ||
    existsSync(destination)
  )
    throw new Error(
      'Input counting requires a pilot key and a new attestation file',
    )
  const manifest: unknown = JSON.parse(
    readFileSync('.local/openai-benchmark-inputs.json', 'utf8'),
  )
  const attestation = await collectBenchmarkCounts(manifest, {
    key,
    write: (entry) => console.log(JSON.stringify(entry)),
  })
  writeFileSync(destination, JSON.stringify(attestation), {
    flag: 'wx',
    mode: 0o600,
  })
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await countBenchmarkInputs()
}
