import {
  turnRequestSchema,
  type NarrativeSettings,
  type TurnProgress,
  type ClientCampaignView,
  type ClientScene,
  type ClientTurnStatus,
  type TurnRequest,
} from '@infinite-worlds/contracts'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import {
  campaignApi,
  describeError,
  narrativeApi,
  RequestError,
} from '../api/campaigns'
import {
  committedPresentation,
  type CommittedPresentation,
} from '../presentation/effects'

const recoveryPrefix = 'infinite-worlds.turn.v1:'
const draftPrefix = 'infinite-worlds.draft.v1:'
const lastCampaignKey = 'infinite-worlds.last-campaign'
const memory = new Map<string, TurnRequest>()
const memoryDrafts = new Map<string, string>()
const memoryDraftKeys = new Map<string, string>()

type Session = { id: string; abort: AbortController; storageChanged: boolean }
type BrowserStorage = 'localStorage' | 'sessionStorage'
type Phase = 'idle' | 'loading' | 'ready' | 'recovering' | 'pending' | 'syncing'
type CampaignError = NonNullable<RequestError['problem']>
type Recovery = { request: TurnRequest; message: string } & (
  | { state: 'unknown' | 'pending' | 'failed' | 'rejected' }
  | { state: 'committed'; scene: ClientScene; animate: boolean }
)

function recoveryName(id: string, key: string) {
  return recoveryPrefix + id + ':' + key
}

function draftKeyName(id: string) {
  return draftPrefix + id + ':submitted-key'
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
  const settings = shallowRef<NarrativeSettings>()
  const progress = shallowRef<TurnProgress>()
  const recent = shallowRef<CommittedPresentation>()
  const phase = ref<Phase>('idle')
  const notice = ref('')
  const draft = ref('')
  const persistent = ref(true)
  const records = shallowRef<Recovery[]>([])
  const recovery = computed(
    () =>
      records.value.find(({ state }) => state !== 'failed') ?? records.value[0],
  )
  const error = computed(() => recovery.value?.message || notice.value)
  const busy = computed(() => phase.value !== 'idle' && phase.value !== 'ready')
  let active: Session | undefined

  function isCurrent(session: Session) {
    return active === session && !session.abort.signal.aborted
  }

  function storeValue(kind: BrowserStorage, name: string, value: string) {
    try {
      const storage = window[kind]
      if (value) storage.setItem(name, value)
      else storage.removeItem(name)
      return true
    } catch {
      persistent.value = false
      return false
    }
  }

  function updateRecord(entry: Recovery) {
    const key = entry.request.idempotencyKey
    records.value = records.value.some(
      ({ request }) => request.idempotencyKey === key,
    )
      ? records.value.map((record) =>
          record.request.idempotencyKey === key ? entry : record,
        )
      : [...records.value, entry]
  }

  function remember(session: Session, request: TurnRequest) {
    const name = recoveryName(session.id, request.idempotencyKey)
    const value = JSON.stringify(request)
    storeValue('localStorage', name, value)
    // Keep an independent copy when another tab resolves the shared record first.
    if (storeValue('sessionStorage', name, value)) memory.delete(name)
    else memory.set(name, request)
    updateRecord({ request, state: 'unknown', message: '' })
  }

  function forget(session: Session, request: TurnRequest) {
    const name = recoveryName(session.id, request.idempotencyKey)
    memory.delete(name)
    storeValue('localStorage', name, '')
    storeValue('sessionStorage', name, '')
    records.value = records.value.filter(
      (entry) => entry.request.idempotencyKey !== request.idempotencyKey,
    )
  }

  function scanRecords(id: string) {
    const prefix = recoveryPrefix + id + ':'
    const found = new Map([...memory].filter(([key]) => key.startsWith(prefix)))
    let storageUnavailable = false
    for (const kind of ['localStorage', 'sessionStorage'] as const) {
      try {
        const storage = window[kind]
        for (const name of Object.keys(storage)) {
          if (!name.startsWith(prefix)) continue
          try {
            const parsed = turnRequestSchema.safeParse(
              JSON.parse(storage.getItem(name) ?? 'null'),
            )
            if (
              parsed.success &&
              name === recoveryName(id, parsed.data.idempotencyKey)
            )
              found.set(name, parsed.data)
          } catch {
            // An invalid record cannot be replayed.
          }
        }
      } catch {
        persistent.value = false
        storageUnavailable = true
      }
    }
    if (storageUnavailable) {
      for (const { request } of records.value)
        found.set(recoveryName(id, request.idempotencyKey), request)
    }
    const previous = new Map(
      records.value.map((entry) => [entry.request.idempotencyKey, entry]),
    )
    records.value = [...found.values()]
      .sort((a, b) => a.expectedWorldVersion - b.expectedWorldVersion)
      .map(
        (request) =>
          previous.get(request.idempotencyKey) ?? {
            request,
            state: 'unknown',
            message: 'Результат хода пока неизвестен.',
          },
      )
  }

  function setDraftKey(id: string, key: string) {
    if (key) memoryDraftKeys.set(id, key)
    else memoryDraftKeys.delete(id)
    storeValue('sessionStorage', draftKeyName(id), key)
  }

  function setDraft(text: string) {
    if (!active) return
    draft.value = text
    memoryDrafts.set(active.id, text)
    storeValue('sessionStorage', draftPrefix + active.id, text)
    setDraftKey(active.id, '')
  }

  async function synchronize(session: Session) {
    const next = await campaignApi.load(session.id, session.abort.signal)
    if (!isCurrent(session)) return
    if (
      next.id !== session.id ||
      (view.value && next.scene.worldVersion < view.value.scene.worldVersion)
    )
      throw new RequestError(null)
    view.value = next
  }

  async function synchronizedCommit(
    session: Session,
    entry: Extract<Recovery, { state: 'committed' }>,
  ) {
    const { request, scene, animate } = entry
    const previous = view.value
    const previousVersion = previous?.scene.worldVersion ?? -1
    phase.value = 'syncing'
    await synchronize(session)
    if (!isCurrent(session)) return
    if (!view.value || view.value.scene.worldVersion < scene.worldVersion)
      throw new RequestError(null)
    forget(session, request)
    if (memoryDraftKeys.get(session.id) === request.idempotencyKey) setDraft('')
    if (
      animate &&
      previousVersion < scene.worldVersion &&
      view.value.scene.worldVersion === scene.worldVersion
    )
      recent.value = committedPresentation(previous, view.value)
  }

  async function finishRejection(session: Session, entry: Recovery) {
    await synchronize(session)
    if (!isCurrent(session)) return
    forget(session, entry.request)
    if (memoryDraftKeys.get(session.id) === entry.request.idempotencyKey)
      setDraftKey(session.id, '')
    notice.value = entry.message
  }

  async function outcome(
    session: Session,
    request: TurnRequest,
    result: ClientTurnStatus,
    animate = false,
  ) {
    if (!isCurrent(session)) return
    if (result.status === 'committed') {
      const entry = {
        request,
        state: 'committed',
        scene: result.scene,
        animate,
        message: '',
      } as const
      updateRecord(entry)
      await synchronizedCommit(session, entry)
    } else if (result.status === 'failed') {
      const entry: Recovery = {
        request,
        state: result.error.retryable ? 'failed' : 'rejected',
        message: describeError(new RequestError(result.error)),
      }
      updateRecord(entry)
      if (entry.state === 'rejected') await finishRejection(session, entry)
    } else {
      updateRecord({
        request,
        state: 'pending',
        message: 'Ход всё ещё обрабатывается. Можно проверить его состояние.',
      })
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

  async function poll(session: Session, request: TurnRequest, animate = false) {
    phase.value = 'pending'
    const delays = [350, 600, 900, 1200, 1800, 2200, 2800, 3200, 4000]
    const openAi = settings.value?.mode === 'openai'
    const stop = openAi
      ? narrativeApi.progress(session.id, request.idempotencyKey, (event) => {
          if (!isCurrent(session)) return
          const previous = progress.value
          if (
            !previous ||
            event.attempt > previous.attempt ||
            (event.attempt === previous.attempt &&
              event.sequence > previous.sequence)
          )
            progress.value = event
        })
      : undefined
    progress.value = undefined
    function cleanup() {
      stop?.()
      session.abort.signal.removeEventListener('abort', cleanup)
    }
    session.abort.signal.addEventListener('abort', cleanup, { once: true })
    try {
      if (openAi) delays.push(...Array<number>(16).fill(3000))
      for (const delay of delays) {
        await wait(delay, session.abort.signal)
        if (!isCurrent(session)) return
        const result = await findStatus(session, request)
        if (!isCurrent(session)) return
        if (!result) throw new RequestError(null)
        if (result.status !== 'pending') {
          await outcome(session, request, result, animate)
          return
        }
      }
    } finally {
      cleanup()
      if (isCurrent(session)) progress.value = undefined
    }
  }

  function retain(session: Session, request: TurnRequest, failure: unknown) {
    if (!isCurrent(session)) return
    const entry = records.value.find(
      (record) => record.request.idempotencyKey === request.idempotencyKey,
    )
    if (entry) updateRecord({ ...entry, message: describeError(failure) })
  }

  async function inspect(session: Session, entry: Recovery) {
    const { request } = entry
    if (entry.state === 'committed') {
      await synchronizedCommit(session, entry)
      return
    }
    if (entry.state === 'rejected') {
      await finishRejection(session, entry)
      return
    }
    const result = await findStatus(session, request)
    if (!isCurrent(session)) return
    if (result) await outcome(session, request, result)
    else if (entry.state === 'unknown')
      updateRecord({
        request,
        state: 'unknown',
        message: 'Результат хода пока неизвестен.',
      })
    else throw new RequestError(null)
    return result
  }

  async function recover(session: Session) {
    phase.value = 'recovering'
    scanRecords(session.id)
    for (const entry of records.value) {
      if (!isCurrent(session)) return
      phase.value = 'recovering'
      try {
        await inspect(session, entry)
      } catch (failure) {
        retain(session, entry.request, failure)
      }
    }
    if (!isCurrent(session)) return
    const entry = recovery.value
    if (entry?.state === 'pending') {
      try {
        await poll(session, entry.request)
      } catch (failure) {
        retain(session, entry.request, failure)
      }
    }
    finish(session)
  }

  function finalRejection(problem: CampaignError | null) {
    return (
      problem &&
      !problem.retryable &&
      [
        'action_rejected',
        'unsupported_campaign',
        'turn_limit',
        'version_conflict',
        'key_conflict',
        'input_limit',
        'input_unverified',
        'attempt_limit',
        'provider_auth',
        'provider_refused',
      ].includes(problem.code)
    )
  }

  async function send(
    session: Session,
    request: TurnRequest,
    animate: boolean,
  ) {
    remember(session, request)
    phase.value = 'pending'
    let result: ClientTurnStatus | null
    try {
      result = await campaignApi.submit(
        session.id,
        request,
        session.abort.signal,
      )
    } catch (failure) {
      if (!isCurrent(session)) return
      if (failure instanceof RequestError && finalRejection(failure.problem)) {
        const entry: Recovery = {
          request,
          state: 'rejected',
          message: describeError(failure),
        }
        updateRecord(entry)
        await finishRejection(session, entry)
        return
      }
      phase.value = 'recovering'
      result = await findStatus(session, request)
      if (!isCurrent(session)) return
      if (!result) {
        if (
          failure instanceof RequestError &&
          failure.problem &&
          ['budget_exceeded', 'provider_busy'].includes(failure.problem.code)
        ) {
          await finishRejection(session, {
            request,
            state: 'rejected',
            message: describeError(failure),
          })
        } else retain(session, request, failure)
        return
      }
    }
    await outcome(session, request, result, animate)
    if (result.status === 'pending' && isCurrent(session))
      await poll(session, request, animate)
  }

  function close() {
    active?.abort.abort()
    active = undefined
    records.value = []
    phase.value = 'idle'
    view.value = undefined
    settings.value = undefined
    progress.value = undefined
    recent.value = undefined
    notice.value = ''
  }

  async function open(id: string) {
    close()
    const session = { id, abort: new AbortController(), storageChanged: false }
    active = session
    phase.value = 'loading'
    draft.value = memoryDrafts.get(id) ?? ''
    try {
      draft.value = sessionStorage.getItem(draftPrefix + id) ?? draft.value
      const key = sessionStorage.getItem(draftKeyName(id))
      if (key) memoryDraftKeys.set(id, key)
    } catch {
      persistent.value = false
    }
    try {
      await Promise.all([
        synchronize(session),
        narrativeApi
          .settings(session.abort.signal)
          .then((value) => {
            if (isCurrent(session)) settings.value = value
          })
          .catch(() => undefined),
      ])
      if (!isCurrent(session)) return
      if (view.value?.status === 'active')
        storeValue('localStorage', lastCampaignKey, id)
      await recover(session)
    } catch (failure) {
      if (!isCurrent(session)) return
      notice.value = describeError(failure)
      finish(session)
    }
  }

  async function submit(action: TurnRequest['action']) {
    const session = active
    if (
      !session ||
      busy.value ||
      recovery.value ||
      view.value?.status !== 'active'
    )
      return
    scanRecords(session.id)
    if (recovery.value) {
      await recover(session)
      return
    }
    const request = turnRequestSchema.safeParse({
      idempotencyKey: crypto.randomUUID(),
      expectedWorldVersion: view.value.scene.worldVersion,
      action,
    })
    if (!request.success) return
    if (
      request.data.action.type === 'freeText' &&
      request.data.action.text === draft.value.trim()
    )
      setDraftKey(session.id, request.data.idempotencyKey)
    notice.value = ''
    try {
      await send(session, request.data, true)
    } catch (failure) {
      retain(session, request.data, failure)
    } finally {
      finish(session)
    }
  }

  async function retry() {
    const session = active
    if (!session || busy.value) return
    const entry = recovery.value
    if (!entry) {
      await open(session.id)
      return
    }
    const { request } = entry
    phase.value = 'recovering'
    try {
      const result = await inspect(session, entry)
      if (!isCurrent(session)) return
      if (result?.status === 'pending') await poll(session, request)
      if (
        result === null ||
        (result?.status === 'failed' && result.error.retryable)
      ) {
        await synchronize(session)
        if (!isCurrent(session)) return
        // The server checks this exact key and version before starting an attempt.
        await send(session, request, false)
      }
    } catch (failure) {
      retain(session, request, failure)
    } finally {
      finish(session)
    }
  }

  async function editFailed() {
    const session = active
    const entry = recovery.value
    if (!session || busy.value || entry?.state !== 'failed') return false
    const { request } = entry
    phase.value = 'recovering'
    try {
      await synchronize(session)
      if (!isCurrent(session)) return false
      const result = await findStatus(session, request)
      if (!isCurrent(session)) return false
      if (
        !result ||
        !view.value ||
        view.value.scene.worldVersion < request.expectedWorldVersion
      )
        throw new RequestError(null)
      if (result.status !== 'failed') {
        await outcome(session, request, result)
        if (result.status === 'pending') await poll(session, request)
        return false
      }
      forget(session, request)
      if (memoryDraftKeys.get(session.id) === request.idempotencyKey)
        setDraftKey(session.id, '')
      scanRecords(session.id)
      notice.value = ''
      return !recovery.value && view.value.status === 'active'
    } catch (failure) {
      retain(session, request, failure)
      return false
    } finally {
      finish(session)
    }
  }

  function finish(session: Session) {
    if (!isCurrent(session)) return
    phase.value = 'ready'
    if (session.storageChanged) {
      session.storageChanged = false
      void recover(session)
    }
  }

  function storageChanged(event: StorageEvent) {
    if (!active || !event.key?.startsWith(recoveryPrefix + active.id + ':'))
      return
    if (busy.value) active.storageChanged = true
    else void recover(active)
  }

  return {
    view,
    settings,
    progress,
    recent,
    phase,
    busy,
    error,
    draft,
    persistent,
    recoveryState: computed(() => recovery.value?.state),
    open,
    close,
    submit,
    retry,
    editFailed,
    setDraft,
    storageChanged,
  }
})
