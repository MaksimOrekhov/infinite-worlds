import {
  turnRequestSchema,
  type ClientCampaignView,
  type ClientScene,
  type ClientTurnStatus,
  type TurnRequest,
} from '@infinite-worlds/contracts'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { campaignApi, describeError, RequestError } from '../api/campaigns'

const recoveryPrefix = 'infinite-worlds.turn.v1:'
const draftPrefix = 'infinite-worlds.draft.v1:'
const lastCampaignKey = 'infinite-worlds.last-campaign'
const memory = new Map<string, TurnRequest>()
const memoryDrafts = new Map<string, string>()

type Session = { id: string; abort: AbortController }
type Phase =
  'idle' | 'loading' | 'ready' | 'recovering' | 'pending' | 'syncing' | 'error'

function recoveryName(id: string, key: string) {
  return recoveryPrefix + id + ':' + key
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

export function lastCampaignId() {
  try {
    return localStorage.getItem(lastCampaignKey)
  } catch {
    return null
  }
}

export const useAdventure = defineStore('adventure', () => {
  const view = shallowRef<ClientCampaignView>()
  const recent = shallowRef<ClientScene>()
  const phase = ref<Phase>('idle')
  const error = ref('')
  const draft = ref('')
  const persistent = ref(true)
  const retryRequest = shallowRef<TurnRequest>()
  const busy = computed(() =>
    ['loading', 'recovering', 'pending', 'syncing'].includes(phase.value),
  )
  let active: Session | undefined

  function isCurrent(session: Session) {
    return active === session && !session.abort.signal.aborted
  }

  function remember(session: Session, request: TurnRequest) {
    const name = recoveryName(session.id, request.idempotencyKey)
    memory.set(name, request)
    try {
      localStorage.setItem(name, JSON.stringify(request))
    } catch {
      persistent.value = false
    }
  }

  function forget(session: Session, request: TurnRequest) {
    const name = recoveryName(session.id, request.idempotencyKey)
    memory.delete(name)
    try {
      localStorage.removeItem(name)
    } catch {
      persistent.value = false
    }
  }

  function requestsFor(id: string) {
    const prefix = recoveryPrefix + id + ':'
    const records = new Map(
      [...memory].filter(([key]) => key.startsWith(prefix)),
    )
    try {
      for (const name of Object.keys(localStorage)) {
        if (!name.startsWith(prefix)) continue
        let value: unknown
        try {
          value = JSON.parse(localStorage.getItem(name) ?? 'null')
        } catch {
          continue
        }
        const parsed = turnRequestSchema.safeParse(value)
        if (
          parsed.success &&
          name === recoveryName(id, parsed.data.idempotencyKey)
        ) {
          records.set(name, parsed.data)
        }
      }
    } catch {
      persistent.value = false
    }
    return [...records.values()].sort(
      (a, b) => a.expectedWorldVersion - b.expectedWorldVersion,
    )
  }

  function setDraft(text: string) {
    if (!active) return
    draft.value = text
    memoryDrafts.set(active.id, text)
    try {
      if (text) sessionStorage.setItem(draftPrefix + active.id, text)
      else sessionStorage.removeItem(draftPrefix + active.id)
    } catch {
      persistent.value = false
    }
  }

  async function synchronize(session: Session) {
    const next = await campaignApi.load(session.id, session.abort.signal)
    if (!isCurrent(session)) return
    if (next.id !== session.id) throw new RequestError(null)
    if (!view.value || next.scene.worldVersion >= view.value.scene.worldVersion)
      view.value = next
  }

  async function synchronizedCommit(
    session: Session,
    request: TurnRequest,
    scene: ClientScene,
    animate: boolean,
  ) {
    const previousVersion = view.value?.scene.worldVersion ?? -1
    phase.value = 'syncing'
    await synchronize(session)
    if (!isCurrent(session)) return
    if (!view.value || view.value.scene.worldVersion < scene.worldVersion)
      throw new RequestError(null)
    forget(session, request)
    if (
      request.action.type === 'freeText' &&
      draft.value.trim() === request.action.text
    )
      setDraft('')
    if (
      animate &&
      previousVersion < scene.worldVersion &&
      view.value.scene.worldVersion === scene.worldVersion
    ) {
      recent.value = scene
    }
    if (retryRequest.value?.idempotencyKey === request.idempotencyKey)
      retryRequest.value = undefined
    phase.value = 'ready'
  }

  function failed(
    session: Session,
    request: TurnRequest,
    failure: CampaignErrorShape,
  ) {
    error.value = describeError(new RequestError(failure))
    phase.value = 'error'
    if (
      failure.retryable &&
      view.value?.scene.worldVersion === request.expectedWorldVersion
    ) {
      retryRequest.value = request
    } else {
      forget(session, request)
      if (retryRequest.value?.idempotencyKey === request.idempotencyKey)
        retryRequest.value = undefined
    }
  }

  async function outcome(
    session: Session,
    request: TurnRequest,
    result: ClientTurnStatus,
    animate = false,
  ) {
    if (!isCurrent(session)) return
    if (result.status === 'committed') {
      await synchronizedCommit(session, request, result.scene, animate)
    } else if (result.status === 'failed') {
      await synchronize(session)
      if (isCurrent(session)) failed(session, request, result.error)
    } else {
      phase.value = 'pending'
      for (const delay of [350, 600, 900, 1200, 1800, 2200, 2800, 3200, 4000]) {
        await wait(delay, session.abort.signal)
        if (!isCurrent(session)) return
        const latest = await campaignApi.status(
          session.id,
          request.idempotencyKey,
          session.abort.signal,
        )
        if (!isCurrent(session)) return
        if (latest.status !== 'pending') {
          await outcome(session, request, latest, animate)
          return
        }
      }
      error.value = 'Ход всё ещё обрабатывается. Можно проверить его состояние.'
      retryRequest.value = request
      phase.value = 'error'
    }
  }

  async function findStatus(session: Session, request: TurnRequest) {
    try {
      return await campaignApi.status(
        session.id,
        request.idempotencyKey,
        session.abort.signal,
      )
    } catch (failure) {
      if (
        failure instanceof RequestError &&
        failure.problem?.code === 'turn_missing'
      )
        return null
      throw failure
    }
  }

  function retain(
    session: Session,
    request: TurnRequest | undefined,
    failure: unknown,
  ) {
    if (!isCurrent(session)) return
    if (request) retryRequest.value = request
    error.value = describeError(failure)
    phase.value = 'error'
  }

  async function recoverRecord(
    session: Session,
    request: TurnRequest,
    resend: boolean,
  ) {
    const result = await findStatus(session, request)
    if (!isCurrent(session)) return
    if (
      !result ||
      (result.status === 'failed' && result.error.retryable && resend)
    ) {
      await synchronize(session)
      if (!isCurrent(session)) return
      if (
        view.value?.scene.worldVersion !== request.expectedWorldVersion ||
        view.value.status !== 'active'
      ) {
        failed(session, request, { code: 'version_conflict', retryable: false })
        return
      }
      if (resend) await send(session, request, false)
      else failed(session, request, { code: 'temporary', retryable: true })
      return
    }
    await outcome(session, request, result)
  }

  async function recover(session: Session) {
    const records = requestsFor(session.id)
    for (const request of records) {
      if (!isCurrent(session)) return
      phase.value = 'recovering'
      try {
        await recoverRecord(session, request, false)
      } catch (failure) {
        retain(session, request, failure)
      }
    }
    if (isCurrent(session) && retryRequest.value) phase.value = 'error'
  }

  async function send(
    session: Session,
    request: TurnRequest,
    animate: boolean,
  ) {
    phase.value = 'pending'
    let result: ClientTurnStatus
    try {
      result = await campaignApi.submit(
        session.id,
        request,
        session.abort.signal,
      )
    } catch (failure) {
      if (!isCurrent(session)) return
      if (
        failure instanceof RequestError &&
        failure.problem &&
        !failure.problem.retryable
      ) {
        await synchronize(session)
        if (isCurrent(session)) failed(session, request, failure.problem)
      } else {
        phase.value = 'recovering'
        await recoverRecord(session, request, false)
        if (
          isCurrent(session) &&
          retryRequest.value &&
          failure instanceof RequestError &&
          failure.problem?.code === 'campaign_busy'
        ) {
          error.value = describeError(failure)
        }
      }
      return
    }
    await outcome(session, request, result, animate)
  }

  function close() {
    active?.abort.abort()
    active = undefined
    retryRequest.value = undefined
    phase.value = 'idle'
    view.value = undefined
    recent.value = undefined
    error.value = ''
  }

  async function open(id: string) {
    close()
    const session = { id, abort: new AbortController() }
    active = session
    phase.value = 'loading'
    draft.value = memoryDrafts.get(id) ?? ''
    try {
      draft.value = sessionStorage.getItem(draftPrefix + id) ?? draft.value
    } catch {
      persistent.value = false
    }
    try {
      await synchronize(session)
      if (!isCurrent(session)) return
      if (view.value?.status === 'active') {
        try {
          localStorage.setItem(lastCampaignKey, id)
        } catch {
          persistent.value = false
        }
      }
      phase.value = 'ready'
      await recover(session)
    } catch (failure) {
      retain(session, undefined, failure)
    }
  }

  async function submit(action: TurnRequest['action']) {
    const session = active
    if (
      !session ||
      busy.value ||
      retryRequest.value ||
      view.value?.status !== 'active'
    )
      return
    if (requestsFor(session.id).length) {
      phase.value = 'recovering'
      await recover(session)
      if (isCurrent(session) && phase.value === 'recovering')
        phase.value = 'ready'
      return
    }
    const request = turnRequestSchema.safeParse({
      idempotencyKey: crypto.randomUUID(),
      expectedWorldVersion: view.value.scene.worldVersion,
      action,
    })
    if (!request.success) return
    phase.value = 'pending'
    error.value = ''
    remember(session, request.data)
    try {
      await send(session, request.data, true)
    } catch (failure) {
      retain(session, request.data, failure)
    }
  }

  async function retry() {
    const session = active
    if (!session || busy.value) return
    const request = retryRequest.value
    if (!request) {
      await open(session.id)
      return
    }
    phase.value = 'recovering'
    error.value = ''
    try {
      await recoverRecord(session, request, true)
    } catch (failure) {
      retain(session, request, failure)
    }
  }

  function storageChanged(event: StorageEvent) {
    if (
      active &&
      !busy.value &&
      event.key?.startsWith(recoveryPrefix + active.id + ':')
    ) {
      void recover(active)
    }
  }

  async function refresh() {
    const session = active
    if (!session || busy.value) return
    try {
      await synchronize(session)
    } catch (failure) {
      retain(session, retryRequest.value, failure)
    }
  }

  return {
    view,
    recent,
    phase,
    busy,
    error,
    draft,
    persistent,
    retryRequest,
    open,
    close,
    submit,
    retry,
    setDraft,
    storageChanged,
    refresh,
  }
})

type CampaignErrorShape = NonNullable<RequestError['problem']>
