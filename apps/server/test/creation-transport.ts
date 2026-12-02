import { type CampaignBrief } from '@infinite-worlds/contracts'
import { observatory, workshop } from './generated-fixture.ts'

export const creatorEnvironment = {
  LOG_LEVEL: 'silent',
  IW_NARRATIVE_PROVIDER: 'openai',
  OPENAI_API_KEY: 'offline-creator-test',
  IW_OPENAI_TARIFF: 'openai-standard-2026-12-02',
  IW_OPENAI_REQUEST_NANOUSD: '31000000',
  IW_OPENAI_TURN_NANOUSD: '41000000',
  IW_OPENAI_CAMPAIGN_NANOUSD: '1500000000',
  IW_OPENAI_APPLICATION_NANOUSD: '3000000000',
  IW_OPENAI_GENERATOR_REQUEST_NANOUSD: '103000000',
  IW_OPENAI_OPENING_REQUEST_NANOUSD: '31000000',
  IW_OPENAI_DIRECTOR_REQUEST_NANOUSD: '26000000',
  IW_OPENAI_CREATION_NANOUSD: '134000000',
  IW_OPENAI_DIRECTOR_NANOUSD: '52000000',
  IW_OPENAI_TOKEN_COUNT_POLICY: 'verified-free',
  IW_OPENAI_TOKEN_COUNT_TERMS:
    'Offline transport fixture for input token count',
}
export const qualityEnvironment = {
  ...creatorEnvironment,
  IW_OPENAI_PROFILE: 'quality-first',
  IW_OPENAI_REQUEST_NANOUSD: '92160000',
  IW_OPENAI_TURN_NANOUSD: '122880000',
  IW_OPENAI_GENERATOR_REQUEST_NANOUSD: '286720000',
  IW_OPENAI_OPENING_REQUEST_NANOUSD: '61440000',
  IW_OPENAI_DIRECTOR_REQUEST_NANOUSD: '71680000',
  IW_OPENAI_CREATION_NANOUSD: '348160000',
  IW_OPENAI_DIRECTOR_NANOUSD: '143360000',
  IW_OPENAI_CAMPAIGN_NANOUSD: '5000000000',
  IW_OPENAI_APPLICATION_NANOUSD: '5231209500',
  IW_OPENAI_MAX_ATTEMPTS: '1',
}
export const sampleBrief: CampaignBrief = {
  setting: 'Ремонтная мастерская',
  genre: 'Драма',
  theme: 'Доверие',
  atmosphere: 'Мягкое напряжение',
  role: 'Координатор',
  difficulty: 'standard',
  duration: 'short',
  language: 'ru',
  wishes: '',
}
export type OfflineBody = {
  background?: boolean
  model: string
  max_output_tokens?: number
  input: [{ role: string }, { content: string }]
  text: { format: { name: string } }
}

export function offlineCampaignTransport(
  options: {
    intercept?: (
      phase: string,
      count: boolean,
      body: OfflineBody,
      signal?: AbortSignal,
    ) => Promise<Response | undefined>
  } = {},
) {
  const calls: { phase: string; count: boolean; bytes: number }[] = []
  let definitions = 0
  let responseIds = 0
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const raw = String(init?.body)
    const body = JSON.parse(raw) as OfflineBody
    const phase = body.text.format.name
    const count =
      String(url) === 'https://api.openai.com/v1/responses/input_tokens'
    if (!count && String(url) !== 'https://api.openai.com/v1/responses')
      throw new Error('Unexpected offline transport path')
    calls.push({ phase, count, bytes: Buffer.byteLength(raw) })
    const intercepted = await options.intercept?.(
      phase,
      count,
      body,
      init?.signal ?? undefined,
    )
    if (intercepted) {
      if (
        !body.background ||
        !intercepted.headers.get('content-type')?.includes('text/event-stream')
      )
        return intercepted
      const line = (await intercepted.text())
        .split('\n')
        .find((part) => part.startsWith('data: '))
      if (!line) throw new Error('Expected an SSE terminal fixture')
      return Response.json(
        {
          ...JSON.parse(line.slice(6)).response,
          id: `resp_offline_${++responseIds}`,
        },
        { headers: { 'x-request-id': 'req_offline' } },
      )
    }
    if (count)
      return Response.json({
        object: 'response.input_tokens',
        input_tokens: 350,
      })
    const input = JSON.parse(body.input[1].content)
    let result: unknown
    switch (phase) {
      case 'iw_campaign_definition_v1':
        result = definitions++ % 2 === 0 ? workshop : observatory
        break
      case 'iw_opening_v1':
      case 'iw_narration_v1':
        result = {
          lines: input.outcomes
            .map(({ id, wording }: { id: string; wording: string }) => ({
              outcomeId: id,
              text: wording,
            }))
            .slice(0, 12),
        }
        break
      case 'iw_intent_v1': {
        const topic = input.targets.generated?.conversations[0]
        if (!topic) throw new Error('Expected generated topic')
        const evidence = /записал|график|подпис/u.test(input.text)
        const command = {
          type: 'persuade',
          npcId: topic.npcId,
          topicId: topic.id,
          argument: evidence ? 'evidence' : 'threat',
          evidenceId: evidence
            ? (input.targets.generated.facts[0]?.id ?? null)
            : null,
        }
        result = {
          result: { kind: 'plan', steps: [{ command, requires: [] }] },
        }
        break
      }
      case 'iw_director_v1':
        result = { opportunity: input.opportunities[0]?.key ?? null }
        break
      default:
        throw new Error('Unexpected offline phase')
    }
    if (body.background)
      return backgroundResponse(
        body.model,
        `resp_offline_${++responseIds}`,
        result,
      )
    return ResponseSse(body.model, result)
  }
  return { fetch, calls }
}

const offlineUsage = {
  input_tokens: 350,
  output_tokens: 120,
  total_tokens: 470,
  input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 30 },
}

export function ResponseSse(
  model: string,
  result: unknown,
  usage: typeof offlineUsage | null = offlineUsage,
) {
  const event = {
    type: 'response.completed',
    response: {
      id: 'resp_offline',
      status: 'completed',
      model,
      service_tier: 'default',
      usage,
      output: [
        {
          type: 'message',
          content: [{ type: 'output_text', text: JSON.stringify(result) }],
        },
      ],
    },
  }
  return new Response(
    'event: response.completed\ndata: ' + JSON.stringify(event) + '\n\n',
    {
      headers: {
        'content-type': 'text/event-stream',
        'x-request-id': 'req_offline',
      },
    },
  )
}

export function backgroundResponse(
  model: string,
  id: string,
  result: unknown,
  status = 'completed',
  usage: typeof offlineUsage | null = offlineUsage,
) {
  return Response.json(
    {
      id,
      model,
      status,
      service_tier: 'default',
      usage,
      output:
        result === undefined
          ? []
          : [
              {
                type: 'message',
                content: [
                  { type: 'output_text', text: JSON.stringify(result) },
                ],
              },
            ],
    },
    { headers: { 'x-request-id': 'req_offline' } },
  )
}
