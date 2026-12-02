<script setup lang="ts">
import { ArrowLeft, ArrowRight, Plus } from '@lucide/vue'
import { type CampaignCard } from '@infinite-worlds/contracts'
import { onMounted, onUnmounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { campaignApi, describeError } from '../api/campaigns'
import WorldMark from '../components/WorldMark.vue'

const statuses = {
  active: 'Активна',
  completed: 'Завершена',
  unsupported: 'Только чтение',
}
const dateFormat = new Intl.DateTimeFormat('ru', {
  dateStyle: 'medium',
  timeStyle: 'short',
})
const cards = ref<CampaignCard[]>([])
const nextOffset = ref<number | null>(0)
const loading = ref(false)
const error = ref('')
const connection = new AbortController()
onUnmounted(() => connection.abort())
onMounted(load)

async function load() {
  if (loading.value || nextOffset.value === null) return
  loading.value = true
  error.value = ''
  try {
    const result = await campaignApi.list(nextOffset.value, connection.signal)
    if (connection.signal.aborted) return
    const merged = new Map(cards.value.map((card) => [card.id, card]))
    for (const card of result.campaigns) merged.set(card.id, card)
    cards.value = [...merged.values()]
    nextOffset.value = result.nextOffset
  } catch (failure) {
    if (!connection.signal.aborted) error.value = describeError(failure)
  } finally {
    loading.value = false
  }
}

function motif(id: string) {
  return Number.parseInt(id.slice(-2), 16) % 70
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
      <header class="library-heading">
        <h1>Библиотека миров</h1>
        <RouterLink
          v-if="cards.length"
          :to="{ name: 'new-campaign' }"
          class="ui-button"
        >
          <Plus
            :size="17"
            aria-hidden="true"
          />
          Новое приключение
        </RouterLink>
      </header>
      <p
        v-if="loading && !cards.length"
        role="status"
      >
        Загружаем сохранения…
      </p>
      <p
        v-if="error"
        class="ui-error"
        role="alert"
      >
        {{ error }}
      </p>
      <div
        v-if="!loading && !error && !cards.length"
        class="empty-library"
      >
        <WorldMark />
        <h2>Пока нет сохранённых миров</h2>
        <RouterLink
          :to="{ name: 'new-campaign' }"
          class="ui-button"
          data-kind="primary"
        >
          Начать новое приключение
        </RouterLink>
      </div>
      <ul
        v-if="cards.length"
        class="world-register"
      >
        <li
          v-for="card in cards"
          :key="card.id"
          :data-card-preset="card.visualPassport.presetId"
        >
          <RouterLink
            :to="{ name: 'adventure', params: { campaignId: card.id } }"
            class="world-record"
          >
            <svg
              viewBox="0 0 128 90"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M8 45h112M64 8v74" />
              <ellipse
                cx="64"
                cy="45"
                rx="43"
                ry="25"
                :transform="`rotate(${motif(card.id) - 35} 64 45)`"
              />
              <path d="m64 13 32 32-32 32-32-32 32-32Z" />
              <circle
                :cx="35 + motif(card.id)"
                cy="45"
                r="3"
                fill="currentColor"
              />
            </svg>
            <div>
              <span class="meta">{{ statuses[card.status] }}</span>
              <h2>{{ card.title }}</h2>
              <time :datetime="new Date(card.updatedAt).toISOString()">
                Обновлено {{ dateFormat.format(card.updatedAt) }}
              </time>
            </div>
            <span class="record-action">
              {{ card.status === 'active' ? 'Продолжить' : 'Читать' }}
              <ArrowRight
                :size="17"
                aria-hidden="true"
              />
            </span>
          </RouterLink>
        </li>
      </ul>
      <button
        v-if="error || (nextOffset !== null && cards.length)"
        type="button"
        class="ui-button"
        :disabled="loading"
        @click="load"
      >
        {{
          loading ? 'Загрузка…' : error ? 'Повторить загрузку' : 'Показать ещё'
        }}
      </button>
    </main>
  </div>
</template>

<style scoped>
.library-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}
.empty-library {
  display: grid;
  justify-items: start;
  gap: 1rem;
  border-block: 1px solid var(--border);
  padding-block: 3rem;
}
.empty-library svg {
  width: 3.3rem;
  color: var(--accent);
}
.empty-library h2 {
  font: 1.45rem var(--font-title);
  margin: 0;
}
.world-register {
  margin: 1.75rem 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--border);
}
.world-record {
  display: grid;
  grid-template-columns: minmax(4.5rem, 9.5rem) 1fr auto;
  gap: clamp(0.85rem, 2vw, 1.75rem);
  align-items: center;
  padding: 1rem 0.75rem;
  border-bottom: 1px solid var(--border);
  transition: background var(--duration-ui) var(--ease-ui);
}
.world-record:hover {
  background: var(--surface-panel);
}
.world-record > svg {
  width: 100%;
  max-height: 6rem;
  color: var(--accent);
  fill: none;
  stroke: currentColor;
  background: var(--surface-panel);
}
[data-card-preset='sci-fi'] .world-record > svg {
  color: #81dde5;
}
[data-card-preset='psychological-horror'] .world-record > svg {
  color: #e3a87a;
}
.world-record h2 {
  margin: 0.25rem 0;
  font: 1.6rem var(--font-title);
}
.world-record time {
  color: var(--text-muted);
  font-size: 0.85rem;
}
.record-action {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  color: var(--accent);
  font-size: 0.9rem;
}
@media (max-width: 48rem) {
  .record-action {
    grid-column: 2;
  }
}
</style>
