import { expect, it, vi } from 'vitest'
import OpenAI from 'openai'
import { benchmarkManifest } from '../src/ai/benchmark.ts'
import { collectBenchmarkCounts } from '../src/ai/benchmark-count.ts'
import { createCountVerifier } from '../src/ai/responses.ts'
import { responsesRequest } from '../src/ai/wire.ts'

it('sends only count API fields and preserves the exact prompt, cache breakpoint and JSON schema', async () => {
  const generation = responsesRequest(
    'interpret',
    { model: 'gpt-6-luna', effort: 'low', input: 4096, output: 1024 },
    {
      text: 'Подожду',
      targets: { locations: [], npcs: [], topics: [], tasks: [], leads: [] },
      context: { language: 'ru', location: null, recent: [] },
    },
  )
  expect(generation.prompt_cache_options).toEqual({
    mode: 'explicit',
    ttl: '30m',
  })
  expect(generation.input[0].content).toEqual([
    {
      type: 'input_text',
      text: expect.any(String),
      prompt_cache_breakpoint: { mode: 'explicit' },
    },
  ])
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    expect(String(url)).toBe('https://api.openai.com/v1/responses/input_tokens')
    expect(JSON.parse(String(init?.body))).toStrictEqual({
      model: generation.model,
      input: generation.input,
      text: generation.text,
      reasoning: { effort: 'low' },
      tools: [],
      truncation: 'disabled',
    })
    return Response.json({ object: 'response.input_tokens', input_tokens: 300 })
  })
  const count = createCountVerifier(
    new OpenAI({ apiKey: 'offline', maxRetries: 0, fetch }),
  )
  await expect(count(generation, new AbortController().signal)).resolves.toBe(
    300,
  )
  expect(fetch).toHaveBeenCalledOnce()
})

it('prepares all 32 input attestations from the exact current manifest', async () => {
  const manifest = { dryRun: true, ...benchmarkManifest(true) }
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ object: 'response.input_tokens', input_tokens: 300 }),
  )
  const result = await collectBenchmarkCounts(
    JSON.parse(JSON.stringify(manifest)),
    {
      key: 'offline',
      fetch,
      write: vi.fn(),
    },
  )
  expect(result.counts).toEqual(
    Object.fromEntries(manifest.cases.map(({ digest }) => [digest, 300])),
  )
  expect(
    fetch.mock.calls.map(([, options]) => JSON.parse(String(options?.body))),
  ).toStrictEqual(manifest.cases.map(({ countInput }) => countInput))
  expect(fetch).toHaveBeenCalledTimes(32)
})

it('rejects a stale cache field in a manifest before contacting the counter', async () => {
  const manifest = { dryRun: true, ...benchmarkManifest(true) }
  Object.assign(manifest.cases[0].countInput!, {
    prompt_cache_options: { mode: 'explicit', ttl: '30m' },
  })
  const fetch = vi.fn<typeof globalThis.fetch>()
  await expect(
    collectBenchmarkCounts(manifest, { key: 'offline', fetch, write: vi.fn() }),
  ).rejects.toThrow('Regenerate')
  expect(fetch).not.toHaveBeenCalled()
})

it('records only bounded safe fields from a 400 and makes no follow-up calls', async () => {
  const key = 'offline-project-key-fixture'
  const privateText = 'private player action'
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json(
      {
        error: {
          type: 'invalid_request_error',
          code: 'unknown_parameter',
          param: 'input[0].content[0].prompt_cache_breakpoint',
          message:
            'Unknown parameter: ' + privateText.repeat(100) + ' Bearer ' + key,
          input: privateText,
        },
      },
      { status: 400, headers: { 'x-request-id': 'req_1234abcd' } },
    ),
  )
  const write = vi.fn()
  await expect(
    collectBenchmarkCounts(
      { dryRun: true, ...benchmarkManifest(true) },
      { key, fetch, write },
    ),
  ).rejects.toThrow('HTTP 400')
  expect(fetch).toHaveBeenCalledOnce()
  expect(write.mock.calls.map(([entry]) => entry.event)).toEqual([
    'count_requested',
    'count_response',
  ])
  expect(write.mock.calls[1][0]).toMatchObject({
    status: 400,
    requestId: 'req_1234abcd',
    error: {
      type: 'invalid_request_error',
      code: 'unknown_parameter',
      param: 'input[0].content[0].prompt_cache_breakpoint',
      message: 'Unknown parameter input[0].content[0].prompt_cache_breakpoint',
    },
  })
  const output = JSON.stringify(write.mock.calls)
  expect(output).not.toContain(key)
  expect(output).not.toContain(privateText)
  expect(output).not.toContain('Authorization')
})
