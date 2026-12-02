<script setup lang="ts">
import { type TurnProgress } from '@infinite-worlds/contracts'
import { CircleCheck, Clock3, Search } from '@lucide/vue'
import { computed } from 'vue'

const props = defineProps<{
  phase: keyof typeof statuses | 'idle' | 'loading' | 'ready'
  recovery?: 'unknown' | 'pending' | 'committed' | 'failed' | 'rejected'
  error: string
  progress?: TurnProgress
}>()
defineEmits<{ retry: []; edit: [] }>()

const statuses = {
  pending: { text: 'Ход обрабатывается…', icon: Clock3 },
  recovering: { text: 'Проверяем состояние хода…', icon: Search },
  syncing: { text: 'Ход подтверждён. Загружаем сцену…', icon: CircleCheck },
}
const status = computed(() => {
  const { phase } = props
  if (phase === 'pending' || phase === 'recovering' || phase === 'syncing')
    return statuses[phase]
  return undefined
})
const stageText = {
  processing: 'Ход обрабатывается…',
  interpreting: 'Интерпретируем действие…',
  checking: 'Проверяем игровые правила…',
  simulating: 'Симулируем ход…',
  narrating: 'Создаём повествование…',
  validating: 'Проверяем сцену…',
  saving: 'Сохраняем сцену…',
  finished: 'Проверяем результат хода…',
}
const retryLabels = {
  unknown: 'Проверить и повторить',
  failed: 'Проверить и повторить',
  pending: 'Проверить состояние',
  committed: 'Загрузить сцену',
  rejected: 'Обновить кампанию',
}
const context = computed(() => {
  switch (props.recovery) {
    case 'unknown':
      return 'Результат хода пока неизвестен.'
    case 'pending':
      return 'Ход ещё обрабатывается.'
    case 'committed':
      return 'Ход подтверждён. Сцена ещё загружается.'
    case 'failed':
      return 'Ход завершился ошибкой.'
    default:
      return ''
  }
})
</script>

<template>
  <p
    v-if="status"
    role="status"
    class="turn-status"
    :data-phase="phase"
  >
    <component
      :is="status.icon"
      :size="17"
      aria-hidden="true"
    />
    {{
      phase === 'pending' && progress ? stageText[progress.stage] : status.text
    }}
  </p>
  <div
    v-else-if="error"
    class="turn-error"
    :data-recovery="recovery"
  >
    <p
      class="ui-error"
      role="alert"
    >
      <strong v-if="context && context !== error">{{ context }}</strong>
      {{ error }}
    </p>
    <div
      v-if="recovery"
      class="turn-error-actions"
    >
      <button
        type="button"
        class="ui-button"
        @click="$emit('retry')"
      >
        {{ retryLabels[recovery] }}
      </button>
      <button
        v-if="recovery === 'failed'"
        type="button"
        class="ui-button"
        @click="$emit('edit')"
      >
        Изменить действие
      </button>
    </div>
  </div>
</template>

<style scoped>
.turn-status {
  display: flex;
  align-items: center;
  gap: 0.62rem;
  margin: 0.7rem 0 0;
  padding: 0.55rem 0.7rem;
  border-inline-start: 2px solid var(--accent);
  background: var(--surface-inset);
  color: var(--text-primary);
  font-size: 0.88rem;
}
.turn-status[data-phase='recovering'] {
  border-inline-start-style: dashed;
}
.turn-status[data-phase='syncing'] {
  border-inline-start-width: 4px;
}
.turn-status svg {
  color: var(--accent);
  flex-shrink: 0;
}
.turn-error p {
  overflow-wrap: anywhere;
}
.turn-error strong {
  display: block;
  margin-block-end: 0.2rem;
}
.turn-error-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}
</style>
