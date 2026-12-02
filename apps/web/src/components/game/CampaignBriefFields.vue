<script setup lang="ts">
import { ref } from 'vue'
import type { CampaignBrief } from '@infinite-worlds/contracts'
import { creationPresets } from '../../presentation/creation-art'
import BriefSelect from '../ui/BriefSelect.vue'

const brief = defineModel<CampaignBrief>({ required: true })
defineProps<{ locked?: boolean }>()

const fields = [
  { key: 'setting', label: 'Сеттинг', ideas: ['Город под приливом'] },
  { key: 'genre', label: 'Жанр', ideas: ['Мистическое расследование'] },
  { key: 'theme', label: 'Тематика', ideas: ['Поиск дома'] },
  { key: 'atmosphere', label: 'Атмосфера', ideas: ['Сумерки и предчувствие'] },
  { key: 'role', label: 'Роль игрока', ideas: [] },
] as const
type Field = (typeof fields)[number]
const inputs = ref<Partial<Record<Field['key'], HTMLInputElement>>>({})
const difficulties = [
  { value: 'gentle', label: 'Мягкая' },
  { value: 'standard', label: 'Обычная' },
  { value: 'demanding', label: 'Требовательная' },
] as const
const languages = [
  { value: 'ru', label: 'Русский' },
  { value: 'en', label: 'English' },
] as const
const durations = [{ value: 'short', label: 'Короткая · 15–30 ходов' }] as const

function bindInput(key: Field['key'], element: unknown) {
  if (element instanceof HTMLInputElement) inputs.value[key] = element
}
function options(field: Field) {
  return [
    ...new Set([
      ...(field.ideas as readonly string[]),
      ...creationPresets.map(({ fields }) => fields[field.key]),
    ]),
  ]
}
function useOption(field: Field, value: string, event: MouseEvent) {
  brief.value[field.key] = value
  const disclosure = (event.currentTarget as HTMLButtonElement).closest(
    'details',
  )
  if (disclosure) disclosure.open = false
  inputs.value[field.key]?.focus()
}
function closeIdeas(event: KeyboardEvent) {
  const disclosure = event.currentTarget as HTMLDetailsElement
  if (!disclosure.open) return
  event.stopPropagation()
  disclosure.open = false
  disclosure.querySelector('summary')?.focus()
}
</script>

<template>
  <fieldset
    class="brief-fields"
    :disabled="locked"
  >
    <legend :class="{ 'sr-only': locked }">Параметры истории</legend>
    <div class="fields">
      <div
        v-for="field in fields"
        :key="field.key"
        class="field"
        :class="{ span: field.key === 'role' }"
      >
        <label>
          {{ field.label }}
          <input
            :ref="(element) => bindInput(field.key, element)"
            v-model="brief[field.key]"
            maxlength="160"
            required
          />
        </label>
        <details
          v-if="!locked && field.key !== 'role'"
          class="field-ideas"
          @keydown.esc="closeIdeas"
        >
          <summary :aria-label="'Идеи для поля «' + field.label + '»'">
            Идеи
          </summary>
          <ul>
            <li
              v-for="idea in options(field)"
              :key="idea"
            >
              <button
                type="button"
                @click="useOption(field, idea, $event)"
              >
                {{ idea }}
              </button>
            </li>
          </ul>
        </details>
      </div>
      <div class="configuration span">
        <BriefSelect
          v-model="brief.difficulty"
          label="Сложность"
          :choices="difficulties"
          :disabled="locked"
        />
        <BriefSelect
          v-model="brief.language"
          label="Язык повествования"
          :choices="languages"
          :disabled="locked"
        />
        <BriefSelect
          v-model="brief.duration"
          label="Продолжительность"
          :choices="durations"
          :disabled="locked"
        />
      </div>
      <label class="span">
        Пожелания
        <textarea
          v-model="brief.wishes"
          rows="2"
          maxlength="1200"
        />
      </label>
    </div>
  </fieldset>
</template>

<style scoped>
.brief-fields {
  min-width: 0;
  width: 100%;
  margin: 0;
  padding: 0;
  border: 0;
}
.brief-fields legend {
  color: var(--film-text);
  font-weight: 600;
  margin-bottom: 0.65rem;
}
.fields,
.configuration {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem 0.95rem;
}
.configuration {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding-block: 0.1rem;
}
.fields .span {
  grid-column: 1 / -1;
}
.fields label {
  display: grid;
  gap: 0.32rem;
  color: var(--film-muted);
  min-width: 0;
  font-size: 0.88rem;
}
.fields :is(input, textarea) {
  min-width: 0;
  width: 100%;
  min-height: 2.75rem;
  padding: 0.55rem 0.65rem;
  border: 1px solid var(--film-line);
  border-radius: 0;
  color: var(--film-text);
  background-color: var(--film-panel);
  font: inherit;
}
.fields :is(input, textarea):focus-visible {
  outline: 2px solid var(--film-accent);
  outline-offset: 3px;
}
.fields :is(input, textarea):disabled {
  opacity: 1;
}
.fields textarea {
  resize: vertical;
}
.field {
  min-width: 0;
  position: relative;
}
.field-ideas {
  margin-top: 0.13rem;
  color: var(--film-accent);
  font-size: 0.85rem;
}
.field-ideas summary {
  width: fit-content;
  min-height: 1.65rem;
  padding: 0.22rem 0.15rem;
  cursor: pointer;
}
.field-ideas ul {
  position: absolute;
  z-index: 1;
  inset-inline: 0;
  display: grid;
  padding: 0.32rem;
  margin: 0;
  border: 1px solid var(--film-line);
  background: var(--film-panel);
  box-shadow: 0 0.65rem 1.3rem #0005;
  list-style: none;
}
.field-ideas button {
  width: 100%;
  min-height: 2.65rem;
  padding: 0.28rem 0.4rem;
  text-align: start;
  overflow-wrap: anywhere;
  border: 0;
  color: var(--film-text);
  background: transparent;
}
.field-ideas button:is(:hover, :focus-visible) {
  color: var(--film-accent);
  background: var(--film-base);
  outline-offset: -2px;
}
@media (min-width: 1800px) {
  .fields {
    gap: 0.83rem 1.15rem;
  }
  .fields :is(label, :deep(.brief-select)) {
    font-size: 0.97rem;
  }
  .fields :is(input, textarea, :deep(.brief-trigger)) {
    min-height: 3.05rem;
    padding-inline: 0.82rem;
  }
}
@media (max-width: 470px) {
  .configuration {
    grid-template-columns: 1fr;
  }
}
[data-scale='200'] :is(.fields, .configuration) {
  grid-template-columns: 1fr;
}
</style>
