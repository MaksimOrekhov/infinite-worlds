import {
  campaignErrorSchema,
  clientCampaignListSchema,
  clientCampaignViewSchema,
  clientJournalSchema,
  clientTurnStatusSchema,
  type CampaignError,
  type ScenarioKey,
  type TurnRequest,
} from '@infinite-worlds/contracts'

export class RequestError extends Error {
  constructor(
    readonly problem: CampaignError | null,
    readonly malformed = false,
  ) {
    super(problem?.code ?? (malformed ? 'invalid_response' : 'network'))
  }
}

const errorText: Partial<Record<CampaignError['code'], string>> = {
  action_rejected:
    'Мир не принял это действие. Попробуйте сформулировать его иначе.',
  unsupported_campaign: 'Эта версия кампании доступна для чтения.',
  turn_limit: 'Ход слишком большой. Разделите его на несколько действий.',
  campaign_busy: 'Другой ход этой кампании ещё обрабатывается.',
  version_conflict:
    'Кампания изменилась. Проверьте текущую сцену перед отправкой.',
  campaign_missing: 'Сохранение не найдено.',
  key_conflict: 'Этот ключ уже связан с другим запросом.',
  invalid_input: 'Проверьте данные действия.',
  interrupted: 'Предыдущая попытка прервана.',
}

export function describeError(error: unknown) {
  if (error instanceof RequestError && error.malformed)
    return 'Сервер вернул некорректные данные. Подтверждённая сцена сохранена.'
  if (error instanceof RequestError && error.problem) {
    return (
      errorText[error.problem.code] ??
      'Локальный сервер временно не может выполнить запрос.'
    )
  }
  return 'Не удалось получить ответ от локального сервера. Проверьте соединение и повторите.'
}

async function request<T>(
  path: string,
  schema: { parse(value: unknown): T },
  signal: AbortSignal,
  body?: unknown,
): Promise<T> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  const timer = setTimeout(abort, 20_000)
  try {
    const response = await fetch('/api/campaigns' + path, {
      signal: controller.signal,
      cache: 'no-store',
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    })
    const payload: unknown = await response.json()
    if (!response.ok) {
      const validated = campaignErrorSchema.safeParse(payload)
      throw new RequestError(validated.success ? validated.data : null)
    }
    try {
      return schema.parse(payload)
    } catch {
      throw new RequestError(null, true)
    }
  } catch (error) {
    if (error instanceof RequestError) throw error
    throw new RequestError(null)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export const campaignApi = {
  list: (offset: number, signal: AbortSignal) =>
    request(`?offset=${offset}&limit=20`, clientCampaignListSchema, signal),
  create: (scenarioKey: ScenarioKey, signal: AbortSignal) =>
    request('', clientCampaignViewSchema, signal, { scenarioKey }),
  load: (id: string, signal: AbortSignal) =>
    request(`/${encodeURIComponent(id)}`, clientCampaignViewSchema, signal),
  journal: (
    id: string,
    afterVersion: number,
    limit: number,
    signal: AbortSignal,
  ) =>
    request(
      `/${encodeURIComponent(id)}/journal?afterVersion=${afterVersion}&limit=${limit}`,
      clientJournalSchema,
      signal,
    ),
  submit: (id: string, action: TurnRequest, signal: AbortSignal) =>
    request(
      `/${encodeURIComponent(id)}/turns`,
      clientTurnStatusSchema,
      signal,
      action,
    ),
  status: (id: string, key: string, signal: AbortSignal) =>
    request(
      `/${encodeURIComponent(id)}/turns/${encodeURIComponent(key)}`,
      clientTurnStatusSchema,
      signal,
    ),
}
