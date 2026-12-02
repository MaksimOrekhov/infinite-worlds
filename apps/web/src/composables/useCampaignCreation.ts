import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  campaignBriefSchema,
  campaignCreationRequestSchema,
  type CampaignBrief,
  type CampaignCreationRequest,
  type CampaignCreationStatus,
  type CampaignCreationFailureReason,
} from '@infinite-worlds/contracts'
import {
  campaignCreationApi,
  describeError,
  RequestError,
} from '../api/campaigns'

const pendingKey = 'infinite-worlds.creation.pending'
const draftKey = 'infinite-worlds.creation.draft'
const failureMessages: Record<CampaignCreationFailureReason, string> = {
  connect_timeout: 'OpenAI не ответил вовремя при подключении.',
  idle_timeout: 'Поток OpenAI слишком долго не выдавал данные.',
  phase_deadline: 'Этап превысил отведённое время.',
  job_deadline: 'Истёк общий срок создания кампании.',
  server_shutdown: 'Локальный сервер остановился во время создания.',
  lease_lost: 'Сервер потерял связь с задачей создания.',
  transport: 'Соединение с OpenAI оборвалось.',
  http_error: 'OpenAI вернул ошибку HTTP.',
  provider_terminal: 'OpenAI завершил обработку с ошибкой.',
  invalid_response: 'Ответ OpenAI не прошёл проверку формата.',
  response_identity: 'OpenAI вернул результат для другого запроса.',
  model_mismatch: 'OpenAI использовал неожиданную модель.',
  tier_mismatch: 'OpenAI использовал неожиданный тарифный режим.',
  usage_missing: 'OpenAI не сообщил расход токенов.',
  usage_invalid: 'OpenAI сообщил противоречивый расход токенов.',
  input_ceiling: 'Вход превысил утверждённый предел токенов.',
  output_ceiling: 'Фактический выход превысил утверждённый предел токенов.',
  reserve_exceeded: 'Стоимость ответа превысила финансовый резерв.',
  response_incomplete: 'OpenAI вернул незавершённый ответ.',
  response_refused: 'OpenAI отказался формировать ответ.',
  response_shape: 'Ответ OpenAI имеет неподдерживаемую структуру.',
  response_json: 'Ответ OpenAI не удалось разобрать как JSON.',
  response_schema: 'Данные ответа OpenAI не соответствуют схеме.',
  invalid_definition:
    'Сгенерированный мир не прошёл проверку правил и маршрутов.',
}

function describeCreationFailure(
  result: Extract<CampaignCreationStatus, { status: 'failed' }>,
) {
  const { diagnostic, recovery } = result
  const description =
    result.error.code === 'provider_busy'
      ? 'OpenAI ограничил частоту запросов.'
      : diagnostic
        ? [
            diagnostic.phase === 'generate'
              ? 'Генерация мира.'
              : 'Стартовая сцена.',
            diagnostic.step === 'count' ? 'Подсчёт входных токенов.' : '',
            failureMessages[diagnostic.reason],
          ]
            .filter(Boolean)
            .join(' ')
        : describeError(new RequestError(result.error))
  const action = {
    recover_background: 'Можно проверить результат уже отправленной генерации.',
    candidate_review:
      'Оплаченный результат сохранён на ограниченный срок. Для продолжения нужно исправить данные мира.',
    edit_reserved:
      'Полный резерв по этой попытке остаётся в бюджете до сверки. Можно вернуться к сохранённой анкете.',
    reconcile: 'Начисление нужно сверить. Повтор пока заблокирован.',
    resume_opening: 'Мир сохранён. Можно продолжить со стартовой сцены.',
    resubmit: 'Генерация не была отправлена. Можно отправить ту же анкету.',
    unavailable: 'Продолжить с этой попытки нельзя. Анкета сохранена.',
  }
  return recovery ? description + ' ' + action[recovery] : description
}
const presets = [
  {
    setting: 'Ремонтная мастерская',
    genre: 'Бытовая драма',
    theme: 'Доверие и ответственность',
    atmosphere: 'Тепло и напряжённо',
    role: 'Координатор мастерской',
  },
  {
    setting: 'Мобильная обсерватория',
    genre: 'Научная фантастика',
    theme: 'Полевое исследование',
    atmosphere: 'Открытие и тишина',
    role: 'Наблюдатель экспедиции',
  },
  {
    setting: 'Артель в городе каналов',
    genre: 'Политическая драма',
    theme: 'Будущее общей пристани',
    atmosphere: 'Сдержанно и остро',
    role: 'Представитель артели',
  },
  {
    setting: 'Станция на горном перевале',
    genre: 'Приключение',
    theme: 'Неожиданная договорённость',
    atmosphere: 'Светло и тревожно',
    role: 'Проводник группы',
  },
] as const
const defaults: CampaignBrief = {
  ...presets[0],
  difficulty: 'standard',
  duration: 'short',
  language: 'ru',
  wishes: '',
}
function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}
function write(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // The form remains usable when browser storage is unavailable.
  }
}

export function useCampaignCreation(
  open: (id: string) => void | Promise<void>,
) {
  const active = shallowRef(
    campaignCreationRequestSchema.safeParse(read(pendingKey)).data,
  )
  const brief = ref({
    ...(active.value?.brief ??
      campaignBriefSchema.safeParse(read(draftKey)).data ??
      defaults),
  })
  const status = shallowRef<CampaignCreationStatus>()
  const busy = ref(false)
  const error = ref('')
  const missing = ref(false)
  const connection = new AbortController()
  const canEdit = computed(
    () =>
      status.value?.status === 'failed' &&
      status.value.recovery !== 'reconcile' &&
      status.value.recovery !== 'recover_background',
  )
  const retryLabel = computed(() => {
    if (missing.value) return 'Повторить подготовку'
    if (status.value?.status !== 'failed') return ''
    if (status.value.recovery === 'recover_background')
      return 'Проверить результат генерации'
    if (!status.value.error.retryable) return ''
    return status.value.recovery === 'resume_opening'
      ? 'Продолжить со стартовой сцены'
      : 'Повторить подготовку'
  })
  watch(brief, (value) => write(draftKey, value), { deep: true })
  onUnmounted(() => connection.abort())

  async function run(submit: boolean) {
    if (busy.value || !active.value) return
    const request = active.value
    const signal = connection.signal
    busy.value = true
    error.value = ''
    missing.value = false
    try {
      if (
        submit &&
        status.value?.status === 'failed' &&
        status.value.recovery === 'recover_background'
      )
        status.value = await campaignCreationApi.recover(
          request.idempotencyKey,
          signal,
        )
      else
        status.value = submit
          ? await campaignCreationApi.submit(request, signal)
          : await campaignCreationApi.status(request.idempotencyKey, signal)
      while (status.value.status === 'pending' && !signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        if (signal.aborted) return
        status.value = await campaignCreationApi.status(
          request.idempotencyKey,
          signal,
        )
      }
      if (signal.aborted) return
      if (status.value.status === 'ready') {
        await open(status.value.campaignId)
        active.value = undefined
        write(pendingKey, undefined)
      } else if (status.value.status === 'failed') {
        error.value = describeCreationFailure(status.value)
      }
    } catch (failure) {
      if (signal.aborted) return
      missing.value =
        failure instanceof RequestError &&
        failure.problem?.code === 'campaign_missing'
      error.value = missing.value
        ? 'Сервер пока не зарегистрировал запрос. Можно отправить ту же анкету ещё раз.'
        : describeError(failure)
    } finally {
      busy.value = false
    }
  }

  function submit() {
    if (active.value || busy.value) return
    const validated = campaignBriefSchema.safeParse(brief.value)
    if (!validated.success) {
      error.value =
        'Заполните настройки приключения и проверьте длину пожеланий.'
      return
    }
    const request: CampaignCreationRequest = {
      idempotencyKey: crypto.randomUUID(),
      brief: validated.data,
    }
    active.value = request
    write(pendingKey, request)
    void run(true)
  }
  function edit() {
    if (busy.value || !canEdit.value) return
    write(draftKey, brief.value)
    active.value = undefined
    status.value = undefined
    error.value = ''
    write(pendingKey, undefined)
  }
  function surprise() {
    if (active.value) return
    const choices = presets.filter(
      ({ setting }) => setting !== brief.value.setting,
    )
    Object.assign(
      brief.value,
      choices[Math.floor(Math.random() * choices.length)],
    )
  }
  onMounted(() => {
    if (active.value) void run(false)
  })
  return {
    active,
    brief,
    status,
    busy,
    error,
    canEdit,
    retryLabel,
    submit,
    edit,
    surprise,
    run,
  }
}
