import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  campaignBriefSchema,
  campaignCreationRequestSchema,
  type CampaignBrief,
  type CampaignCreationRequest,
  type CampaignCreationStatus,
} from '@infinite-worlds/contracts'
import {
  campaignCreationApi,
  describeError,
  RequestError,
} from '../api/campaigns'

const pendingKey = 'infinite-worlds.creation.pending'
const draftKey = 'infinite-worlds.creation.draft'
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
      status.value = submit
        ? await campaignCreationApi.submit(request, signal)
        : await campaignCreationApi.status(request.idempotencyKey, signal)
      while (status.value.status === 'pending' && !signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 600))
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
        error.value = describeError(new RequestError(status.value.error))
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
    if (busy.value || status.value?.status !== 'failed') return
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
    missing,
    submit,
    edit,
    surprise,
    run,
  }
}
