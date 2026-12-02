<script setup lang="ts">
import { useRouter } from 'vue-router'
import { useCampaignCreation } from '../../composables/useCampaignCreation'

const router = useRouter()
const {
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
} = useCampaignCreation(async (campaignId) => {
  await router.push({ name: 'adventure', params: { campaignId } })
})

const fields = [
  ['setting', 'Сеттинг'],
  ['genre', 'Жанр'],
  ['theme', 'Тематика'],
  ['atmosphere', 'Атмосфера'],
  ['role', 'Роль игрока'],
] as const
</script>

<template>
  <form
    class="creator"
    @submit.prevent="submit"
  >
    <fieldset :disabled="!!active">
      <legend>Настройки нового мира</legend>
      <div class="creator-fields">
        <label
          v-for="[key, label] in fields"
          :key="key"
        >
          {{ label }}
          <input
            v-model="brief[key]"
            maxlength="160"
            required
          />
        </label>
        <label>
          Сложность
          <select v-model="brief.difficulty">
            <option value="gentle">Мягкая</option>
            <option value="standard">Обычная</option>
            <option value="demanding">Требовательная</option>
          </select>
        </label>
        <label>
          Язык повествования
          <select v-model="brief.language">
            <option value="ru">Русский</option>
            <option value="en">English</option>
          </select>
        </label>
        <label>
          Продолжительность
          <select v-model="brief.duration">
            <option value="short">Короткая · ориентир 15–30 ходов</option>
          </select>
        </label>
      </div>
      <label>
        Пожелания
        <textarea
          v-model="brief.wishes"
          rows="3"
          maxlength="1200"
        />
      </label>
    </fieldset>
    <p
      v-if="status?.status === 'pending'"
      role="status"
    >
      {{
        status.stage === 'generating'
          ? 'Готовим мир и проверяем маршруты…'
          : 'Создаём стартовую сцену…'
      }}
    </p>
    <p
      v-if="error"
      class="ui-error"
      role="alert"
    >
      {{ error }}
    </p>
    <div class="creator-actions">
      <template v-if="!active">
        <button
          class="ui-button"
          data-kind="primary"
          type="submit"
        >
          Создать приключение
        </button>
        <button
          class="ui-button"
          type="button"
          @click="surprise"
        >
          Удиви меня
        </button>
      </template>
      <template v-else-if="!busy">
        <button
          v-if="
            missing || (status?.status === 'failed' && status.error.retryable)
          "
          class="ui-button"
          type="button"
          @click="run(true)"
        >
          Повторить подготовку
        </button>
        <button
          v-if="status?.status === 'failed'"
          class="ui-button"
          type="button"
          @click="edit"
        >
          Изменить анкету
        </button>
        <button
          class="ui-button"
          type="button"
          @click="run(false)"
        >
          Проверить статус
        </button>
      </template>
    </div>
  </form>
</template>

<style scoped>
.creator {
  margin-bottom: 2rem;
}
.creator fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.creator legend {
  font-weight: 600;
  margin-bottom: 0.8rem;
}
.creator-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: 0.8rem;
}
.creator label {
  display: grid;
  gap: 0.35rem;
  margin-bottom: 0.8rem;
}
.creator :is(input, select, textarea) {
  font: inherit;
  color: var(--text-primary);
  background: var(--surface-panel);
  border: 1px solid var(--border);
  border-radius: 0.15rem;
  padding: 0.55rem 0.65rem;
  width: 100%;
}
.creator textarea {
  resize: vertical;
}
.creator-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
}
</style>
