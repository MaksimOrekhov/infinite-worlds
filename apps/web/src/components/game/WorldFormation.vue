<script setup lang="ts">
import { ArrowDownRight, NotebookPen, RotateCw } from '@lucide/vue'
import { computed } from 'vue'
import type {
  CampaignBrief,
  CampaignCreationStatus,
} from '@infinite-worlds/contracts'
import WorldAtlas from '../WorldAtlas.vue'
import CampaignBriefFields from './CampaignBriefFields.vue'
import type { CreationArt } from '../../presentation/creation-art'

const brief = defineModel<CampaignBrief>({ required: true })
const props = defineProps<{
  art: CreationArt
  status?: CampaignCreationStatus
  busy: boolean
  error: string
  canEdit: boolean
  retryLabel: string
}>()
defineEmits<{ retry: []; edit: []; refresh: [] }>()
type Phase = Extract<CampaignCreationStatus, { status: 'pending' }>['stage']
const copy = {
  generating: ['Готовим мир', 'Создаём основу приключения.'],
  queued: ['Задача в очереди', 'Генерация мира ожидает запуска.'],
  in_progress: ['Мир принимает форму', 'OpenAI генерирует мир.'],
  recovering: [
    'Проверяем результат',
    'Проверяем результат ранее отправленной генерации.',
  ],
  validating: [
    'Мир обретает связность',
    'Проверяем правила и маршруты созданного мира.',
  ],
  opening: ['Первый свет', 'Подготавливаем стартовую сцену приключения.'],
} as const satisfies Record<Phase, readonly [string, string]>

const phase = computed(() =>
  props.status?.status === 'pending' ? props.status.stage : undefined,
)
const recovery = computed(() =>
  props.status?.status === 'failed' ? props.status.recovery : undefined,
)
const title = computed(() => {
  if (recovery.value === 'candidate_review') return 'Результат сохранён'
  if (props.error) return 'Создание прервано'
  if (phase.value) return copy[phase.value][0]
  return 'Создание приключения'
})
const statusMessage = computed(() => {
  if (phase.value) return copy[phase.value][1]
  if (props.status?.status === 'ready') return 'Открываем подтверждённую сцену.'
  return 'Связываемся с сервером.'
})
</script>

<template>
  <section
    class="world-formation"
    :data-formation-art="art"
    :data-creation-stage="phase"
    :data-recovery="recovery"
  >
    <div class="formation-copy">
      <p class="cinematic-kicker">Создание мира</p>
      <h1
        id="creation-heading"
        :key="title"
        class="cinematic-enter"
      >
        {{ title }}
      </h1>
      <p
        v-if="error"
        class="formation-status creation-error"
        role="alert"
      >
        {{ error }}
      </p>
      <p
        v-else
        class="formation-status"
        role="status"
        aria-atomic="true"
      >
        {{ statusMessage }}
      </p>
      <p
        v-if="!error"
        class="formation-note"
      >
        После обновления страницы снова проверим эту же задачу.
      </p>
      <div
        v-if="!busy"
        class="formation-actions"
      >
        <button
          v-if="retryLabel"
          class="cinematic-action"
          data-kind="primary"
          type="button"
          @click="$emit('retry')"
        >
          {{ retryLabel }}
          <ArrowDownRight
            :size="17"
            aria-hidden="true"
          />
        </button>
        <button
          v-if="canEdit"
          class="cinematic-action"
          type="button"
          @click="$emit('edit')"
        >
          Изменить анкету
          <NotebookPen
            :size="17"
            aria-hidden="true"
          />
        </button>
        <button
          class="cinematic-action"
          type="button"
          @click="$emit('refresh')"
        >
          Проверить статус
          <RotateCw
            :size="17"
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
    <div class="formation-art">
      <WorldAtlas
        :art="art"
        mode="formation"
      />
    </div>
    <div class="formation-brief">
      <dl>
        <div>
          <dt>Сеттинг</dt>
          <dd>{{ brief.setting }}</dd>
        </div>
        <div>
          <dt>Атмосфера</dt>
          <dd>{{ brief.atmosphere }}</dd>
        </div>
      </dl>
      <details>
        <summary>Посмотреть отправленную анкету</summary>
        <CampaignBriefFields
          v-model="brief"
          locked
        />
      </details>
    </div>
  </section>
</template>

<style scoped>
.world-formation {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template:
    'copy illustration' auto 'brief illustration' auto / minmax(0, 0.86fr)
    minmax(0, 1.14fr);
  justify-items: stretch;
  align-items: start;
  align-content: center;
  min-height: calc(100svh - var(--film-header-height));
  padding: 1.6rem 0 1.75rem clamp(0rem, 2.4vw, 2.25rem);
  gap: 1.25rem 1rem;
}
.formation-copy {
  grid-area: copy;
  align-self: end;
  min-width: 0;
}
.formation-copy .cinematic-kicker {
  margin: 0;
}
h1 {
  max-width: 12ch;
  margin: 0.55rem 0 1.16rem;
  font: 400 clamp(2.4rem, 5.85vw, 6.05rem)/1.01 var(--font-title);
  letter-spacing: -0.064em;
  overflow-wrap: anywhere;
}
.formation-status {
  position: relative;
  margin: 0;
  padding-inline-start: 1.15rem;
  color: var(--film-text);
  font-size: clamp(1rem, 1.4vw, 1.23rem);
  line-height: 1.47;
  overflow-wrap: anywhere;
}
.formation-status::before {
  position: absolute;
  inset: 0.56em auto auto 0;
  width: 0.43rem;
  height: 0.43rem;
  content: '';
  background: var(--film-accent);
  transform: rotate(45deg);
}
.formation-note {
  max-width: 39ch;
  color: var(--film-muted);
  margin: 0.65rem 0 0;
  font-size: 0.91rem;
  line-height: 1.54;
}
.formation-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.55rem;
  margin-top: 1rem;
}
.formation-actions button {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 0.88rem;
}
.formation-art {
  grid-area: illustration;
  pointer-events: none;
  align-self: center;
  justify-self: center;
  width: min(100% + 3rem, 45rem, max(32rem, calc(100svh - 6.4rem)));
}
@media (min-width: 751px) {
  [data-formation-art='sci-fi'] .formation-art {
    transform: translateY(-2.5%);
  }
  [data-formation-art='psychological-horror'] .formation-art {
    width: min(100% + 6rem, 49rem, max(32rem, calc(100svh - 3.5rem)));
    transform: translate(4%, 4%);
    mask-image: radial-gradient(
      ellipse at 52% 49%,
      #000 45%,
      #000d 63%,
      transparent 76%
    );
  }
}
[data-recovery] .formation-art {
  opacity: 0.73;
}
.formation-brief {
  grid-area: brief;
  max-width: 31rem;
  width: 100%;
  min-width: 0;
  border-top: 1px solid var(--film-line);
  padding-top: 0.9rem;
}
dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 0;
}
dt {
  color: var(--film-muted);
  font-size: 0.82rem;
  margin-bottom: 0.15rem;
}
dd {
  color: var(--film-text);
  margin: 0;
  font-size: 0.94rem;
  overflow-wrap: anywhere;
}
.formation-brief summary {
  cursor: pointer;
  color: var(--film-muted);
  min-height: 2.75rem;
  align-content: center;
  font-size: 0.87rem;
}
.formation-brief summary:hover {
  color: var(--film-text);
}
@media (min-width: 1800px) {
  .world-formation {
    grid-template-columns: minmax(0, 0.73fr) minmax(0, 1.27fr);
    gap: 1.85rem 2rem;
    padding-inline-start: clamp(2.6rem, 5vw, 8rem);
  }
  h1 {
    max-width: 13ch;
    font-size: clamp(6.6rem, min(6vw, 12vh), 10rem);
    margin-block: 0.9rem 1.65rem;
  }
  .formation-status {
    max-width: 43ch;
    font-size: 1.32rem;
  }
  .formation-note {
    font-size: 1.05rem;
    max-width: 44ch;
  }
  .formation-brief {
    max-width: 35rem;
    padding-top: 1.15rem;
  }
  .formation-art {
    width: min(100% + 6rem, 78rem, calc(100svh - 9rem));
  }
  [data-formation-art='psychological-horror'] .formation-art {
    width: min(100% + 13rem, 94rem, calc(100svh - 1rem));
    transform: translate(2.5%, 2.5%);
  }
}
@media (max-width: 750px) {
  .world-formation {
    grid-template: 'copy' auto 'illustration' auto 'brief' auto / minmax(
        0,
        1fr
      );
    align-content: start;
    gap: 0.45rem;
    padding: 1.4rem 0 1.6rem;
  }
  h1 {
    font-size: clamp(2.45rem, 8.5vw, 4.2rem);
    margin-bottom: 0.74rem;
    max-width: 16ch;
  }
  .formation-art {
    width: min(90%, 23rem);
    margin-block: -0.3rem -0.55rem;
  }
}
[data-scale='200'] .world-formation {
  grid-template: 'copy' auto 'illustration' auto 'brief' auto / minmax(0, 1fr);
  padding-inline: 0;
  align-content: start;
}
[data-scale='200'] h1 {
  font-size: clamp(1.7rem, 7.3vw, 4rem);
}
[data-scale='200'] .formation-art {
  width: min(77%, 15rem);
  transform: none;
}
@media (max-width: 360px) {
  [data-scale='200'] .formation-brief dl {
    grid-template-columns: 1fr;
  }
  [data-scale='200'] .world-formation {
    padding-block-start: 0.6rem;
  }
  [data-scale='200'] h1 {
    font-size: 1.55rem;
  }
}
</style>
