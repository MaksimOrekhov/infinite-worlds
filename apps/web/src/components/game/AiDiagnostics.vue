<script setup lang="ts">
import {
  type NarrativeUsage,
  type NarrativeSettings,
} from '@infinite-worlds/contracts'
import { shallowRef, watch } from 'vue'
import { narrativeApi } from '../../api/campaigns'

const props = defineProps<{
  settings: NarrativeSettings
  campaignId: string
}>()
const usage = shallowRef<{ local: NarrativeUsage; all: NarrativeUsage }>()
const unavailable = shallowRef(false)

watch(
  () => [props.campaignId, props.settings.mode] as const,
  async ([campaign, mode], _, onCleanup) => {
    usage.value = undefined
    unavailable.value = false
    if (mode === 'mock') return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const [local, all] = await Promise.all([
        narrativeApi.usage(controller.signal, campaign),
        narrativeApi.usage(controller.signal),
      ])
      if (!controller.signal.aborted) usage.value = { local, all }
    } catch {
      if (!controller.signal.aborted) unavailable.value = true
    }
  },
  { immediate: true },
)

const reasons = {
  budget: 'Исчерпан локальный бюджет.',
  concurrency: 'Слот платного запроса занят или удерживается до сверки.',
  cooldown: 'Провайдер временно ограничил запросы.',
  reconciliation:
    'Платные запросы приостановлены до сверки или проверки конфигурации.',
  policy: 'Настройки бюджета отличаются от общего журнала.',
  input_unverified: 'Нет подтверждённых границ входных токенов.',
}

const plural = new Intl.PluralRules('ru')
function operations(count: number) {
  const category = plural.select(count)
  const label =
    category === 'one'
      ? 'операция'
      : category === 'few'
        ? 'операции'
        : 'операций'
  return `${count} ${label}`
}

function usd(value: string) {
  const full = value.padStart(10, '0')
  const fraction = full.slice(-9).replace(/0+$/u, '').padEnd(2, '0')
  return '$' + full.slice(0, -9) + '.' + fraction
}
</script>

<template>
  <section
    class="ai-diagnostics"
    aria-label="Диагностика рассказчика"
  >
    <h3>Рассказчик</h3>
    <p v-if="settings.mode === 'mock'">Тестовый режим</p>
    <template v-else>
      <dl>
        <div>
          <dt>Режим</dt>
          <dd>OpenAI</dd>
        </div>
        <div>
          <dt>Интерпретация</dt>
          <dd>
            {{ settings.interpret.model }} · {{ settings.interpret.effort }}
          </dd>
        </div>
        <div>
          <dt>Повествование</dt>
          <dd>{{ settings.narrate.model }} · {{ settings.narrate.effort }}</dd>
        </div>
        <template v-if="usage">
          <div>
            <dt>Расход кампании</dt>
            <dd>{{ usd(usage.local.confirmedNano) }}</dd>
          </div>
          <div>
            <dt>Общий расход</dt>
            <dd>{{ usd(usage.all.confirmedNano) }}</dd>
          </div>
          <div v-if="usage.all.limitNano">
            <dt>Общий лимит</dt>
            <dd>{{ usd(usage.all.limitNano) }}</dd>
          </div>
          <div>
            <dt>Активный резерв</dt>
            <dd>{{ usd(usage.all.reservedNano) }}</dd>
          </div>
          <div>
            <dt>Резерв до сверки</dt>
            <dd>
              {{ usd(usage.all.unknownNano) }} ·
              {{ operations(usage.all.unknownCount) }}
            </dd>
          </div>
        </template>
      </dl>
      <p v-if="usage?.all.acceptedUnknownCount">
        Владелец разрешил продолжить работу с одним неизвестным начислением. Его
        полный резерв учитывается в бюджете.
      </p>
      <p v-if="unavailable">Сведения о бюджете недоступны.</p>
      <p v-else-if="!usage">Загружаем сведения о бюджете…</p>
      <p
        v-else-if="usage.local.blocked"
        class="ui-error"
      >
        {{ reasons[usage.local.blocked] }}
      </p>
    </template>
  </section>
</template>

<style scoped>
.ai-diagnostics {
  margin-block-start: 1.15rem;
  font-size: 0.88rem;
}
.ai-diagnostics h3 {
  margin: 0 0 0.65rem;
}
.ai-diagnostics dl {
  margin: 0;
}
.ai-diagnostics dl div {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.5rem;
  padding-block: 0.35rem;
}
.ai-diagnostics dt {
  color: var(--text-muted);
}
.ai-diagnostics dd {
  margin: 0;
  text-align: end;
  overflow-wrap: anywhere;
}
</style>
