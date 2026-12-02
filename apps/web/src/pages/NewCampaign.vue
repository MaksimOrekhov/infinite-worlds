<script setup lang="ts">
import { ArrowLeft, ArrowRight, Archive, Orbit } from '@lucide/vue'
import { type ScenarioKey } from '@infinite-worlds/contracts'
import { onUnmounted, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { campaignApi, describeError } from '../api/campaigns'
import WorldAtlas from '../components/WorldAtlas.vue'
import WorldMark from '../components/WorldMark.vue'
import CampaignCreator from '../components/game/CampaignCreator.vue'

const choices = [
  {
    key: 'southern-range',
    title: 'Южный створ',
    genre: 'Научная фантастика',
    summary:
      'На исследовательском корабле пропала телеметрия. Как дежурный следователь, выясните судьбу записи до передачи вахты.',
  },
  {
    key: 'municipal-archive',
    title: 'Муниципальный архив',
    genre: 'Расследование',
    summary:
      'В каталоге нет описи, которую запросил посетитель. Как сотрудник архива, восстановите путь документа по доступным материалам.',
  },
] as const
const selection = ref<ScenarioKey>('southern-range')
const creating = ref(false)
const error = ref('')
const router = useRouter()
const connection = new AbortController()
onUnmounted(() => connection.abort())

async function create() {
  if (creating.value) return
  creating.value = true
  error.value = ''
  try {
    const world = await campaignApi.create(selection.value, connection.signal)
    if (!connection.signal.aborted)
      await router.push({ name: 'adventure', params: { campaignId: world.id } })
  } catch (failure) {
    if (!connection.signal.aborted) error.value = describeError(failure)
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <div class="folio-page">
    <header class="folio-bar">
      <RouterLink :to="{ name: 'menu' }">
        <ArrowLeft
          :size="17"
          aria-hidden="true"
        />
        Главное меню
      </RouterLink>
      <WorldMark />
    </header>
    <main>
      <h1>Новое приключение</h1>
      <CampaignCreator />
      <h2>Демонстрационные кампании</h2>
      <form
        class="scenario-form"
        @submit.prevent="create"
      >
        <fieldset :disabled="creating">
          <legend class="meta">Выберите мир</legend>
          <label
            v-for="world in choices"
            :key="world.key"
            class="scenario-choice"
          >
            <input
              v-model="selection"
              type="radio"
              name="scenario"
              :value="world.key"
              :aria-label="world.title"
            />
            <div class="scenario-art">
              <WorldAtlas v-if="world.key === 'southern-range'" />
              <Archive
                v-else
                :size="50"
                :stroke-width="0.8"
                aria-hidden="true"
              />
            </div>
            <div class="scenario-copy">
              <span class="meta">{{ world.genre }}</span>
              <strong>{{ world.title }}</strong>
              <span>{{ world.summary }}</span>
            </div>
            <Orbit
              :size="20"
              class="scenario-orbit"
              aria-hidden="true"
            />
          </label>
        </fieldset>
        <p
          v-if="error"
          class="ui-error"
          role="alert"
        >
          {{ error }}
        </p>
        <button
          type="submit"
          class="ui-button"
          data-kind="primary"
          :disabled="creating"
        >
          {{ creating ? 'Создаём кампанию…' : 'Создать кампанию' }}
          <ArrowRight
            :size="17"
            aria-hidden="true"
          />
        </button>
      </form>
    </main>
  </div>
</template>

<style scoped>
.scenario-form fieldset {
  display: grid;
  gap: 0.75rem;
  border: 0;
  padding: 0;
  margin: 0 0 1.5rem;
  min-width: 0;
}
.scenario-form legend {
  margin-bottom: 0.85rem;
}
.scenario-choice {
  display: grid;
  grid-template-columns: auto minmax(4rem, 11rem) 1fr auto;
  align-items: center;
  gap: 1.2rem;
  min-height: 8rem;
  padding: 0.8rem 1.25rem;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  background: linear-gradient(90deg, var(--surface-panel), transparent);
  transition: background var(--duration-ui) var(--ease-ui);
}
.scenario-choice:has(:checked) {
  border-bottom-color: var(--accent);
  background: var(--surface-panel);
}
.scenario-choice:focus-within {
  outline: 2px solid var(--focus-ring);
  outline-offset: 3px;
}
.scenario-choice input {
  accent-color: var(--accent);
}
.scenario-art {
  display: grid;
  place-items: center;
  overflow: hidden;
  min-height: 5.2rem;
  max-height: 7rem;
  color: var(--accent);
  background: var(--surface-base);
}
.scenario-art svg {
  max-height: 8rem;
}
.scenario-copy {
  display: grid;
  gap: 0.35rem;
  padding-block: 0.4rem;
}
.scenario-copy strong {
  font: 400 clamp(1.35rem, 2.8vw, 2rem) var(--font-title);
}
.scenario-copy > span:last-child {
  color: var(--text-muted);
  line-height: 1.55;
}
.scenario-orbit {
  opacity: 0;
  color: var(--accent);
}
.scenario-choice:has(:checked) .scenario-orbit {
  opacity: 1;
}
@media (max-width: 48rem) {
  .scenario-choice {
    grid-template-columns: auto 1fr;
    gap: 0.85rem;
  }
  .scenario-art,
  .scenario-orbit {
    display: none;
  }
}
</style>
