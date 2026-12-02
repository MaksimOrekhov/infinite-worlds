<script setup lang="ts">
import { SwitchRoot, SwitchThumb } from 'reka-ui'
import { computed, useId } from 'vue'
import {
  scales,
  speeds,
  themes,
  usePreferences,
  type Theme,
} from '../../stores/preferences'
import GameDialog from './GameDialog.vue'

const props = defineProps<{ showTheme?: boolean; campaignId?: string }>()
const preferences = usePreferences()
const effectsId = useId()
const contrastId = useId()
const glitchId = useId()
const chosenTheme = computed({
  get: () =>
    props.campaignId
      ? (preferences.overrides[props.campaignId] ?? 'passport')
      : preferences.theme,
  set: (value: Theme | 'passport') => {
    if (props.campaignId) preferences.setOverride(props.campaignId, value)
    else if (value !== 'passport') preferences.theme = value
  },
})
</script>

<template>
  <GameDialog
    title="Настройки"
    description="Подача текста и оформление на этом устройстве."
  >
    <template #trigger><slot /></template>
    <div class="settings-fields">
      <label
        v-if="showTheme"
        class="setting field"
      >
        <span>
          <strong>Оформление</strong>
          <small>
            {{
              campaignId
                ? 'Локальное оформление этого приключения.'
                : 'Предпросмотр той же сцены в другой теме.'
            }}
          </small>
        </span>
        <select v-model="chosenTheme">
          <option
            v-if="campaignId"
            value="passport"
          >
            Как в паспорте мира
          </option>
          <option
            v-for="(label, value) in themes"
            :key="value"
            :value="value"
          >
            {{ label }}
          </option>
        </select>
      </label>
      <label class="setting field">
        <span>
          <strong>Скорость раскрытия</strong>
          <small>Подача смысловых блоков сцены.</small>
        </span>
        <select v-model="preferences.speed">
          <option
            v-for="(label, value) in speeds"
            :key="value"
            :value="value"
          >
            {{ label }}
          </option>
        </select>
      </label>
      <div class="setting">
        <div>
          <strong :id="glitchId">Декоративный glitch</strong>
          <small>Короткий сдвиг рамки передачи без мерцания.</small>
        </div>
        <SwitchRoot
          v-model="preferences.glitch"
          class="setting-switch"
          :aria-labelledby="glitchId"
        >
          <SwitchThumb class="setting-thumb" />
        </SwitchRoot>
      </div>
      <div class="setting">
        <div>
          <strong :id="effectsId">Визуальные эффекты</strong>
          <small>Переходы и движение декоративных элементов.</small>
        </div>
        <SwitchRoot
          v-model="preferences.effects"
          class="setting-switch"
          :aria-labelledby="effectsId"
        >
          <SwitchThumb class="setting-thumb" />
        </SwitchRoot>
      </div>
      <div class="setting">
        <div>
          <strong :id="contrastId">Повышенный контраст</strong>
          <small>Более яркие границы и текст.</small>
        </div>
        <SwitchRoot
          v-model="preferences.highContrast"
          class="setting-switch"
          :aria-labelledby="contrastId"
        >
          <SwitchThumb class="setting-thumb" />
        </SwitchRoot>
      </div>
      <label class="setting field">
        <span><strong>Масштаб интерфейса</strong></span>
        <select v-model="preferences.scale">
          <option
            v-for="value in scales"
            :key="value"
            :value="value"
          >
            {{ value }}%
          </option>
        </select>
      </label>
    </div>
    <slot name="diagnostics" />
    <p
      v-if="!preferences.persistent"
      class="availability-note"
    >
      Настройки действуют до перезагрузки страницы.
    </p>
  </GameDialog>
</template>

<style scoped>
.settings-fields {
  border-block: 1px solid var(--border);
}
.setting {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem 1.25rem;
  padding: 0.85rem 0;
  font-size: 0.93rem;
}
.setting + .setting {
  border-top: 1px solid var(--border);
}
.setting strong {
  display: block;
  font-weight: 500;
}
.setting small,
.availability-note {
  display: block;
  margin-top: 0.15rem;
  color: var(--text-muted);
  font-size: 0.8rem;
}
.setting select {
  color: inherit;
  background: var(--surface-base);
  border: 1px solid var(--border);
  padding: 0.45rem;
  font-size: 0.82rem;
  max-width: 100%;
}
.setting-switch {
  flex: 0 0 auto;
  width: 2.7rem;
  height: 1.5rem;
  border: 1px solid var(--border);
  border-radius: 2rem;
  padding: 0.15rem;
  background: var(--surface-base);
  display: flex;
  align-items: center;
}
.setting-thumb {
  width: 0.95rem;
  height: 0.95rem;
  background: var(--text-muted);
  border-radius: 50%;
}
.setting-switch[data-state='checked'] {
  justify-content: flex-end;
  border-color: var(--accent);
}
.setting-switch[data-state='checked'] .setting-thumb {
  background: var(--accent);
}
@media (max-width: 36rem) {
  .setting.field {
    flex-wrap: wrap;
  }
}
[data-scale='200'] .setting.field {
  flex-wrap: wrap;
}
</style>
