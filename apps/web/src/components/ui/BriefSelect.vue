<script setup lang="ts" generic="Value extends string">
import { Check, ChevronDown } from '@lucide/vue'
import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui'
import { useId } from 'vue'

const value = defineModel<Value>({ required: true })
const props = defineProps<{
  label: string
  choices: readonly { value: Value; label: string }[]
  disabled?: boolean
}>()
const id = useId()

function choose(next: unknown) {
  const choice = props.choices.find((option) => option.value === next)
  if (choice) value.value = choice.value
}
</script>

<template>
  <div class="brief-select">
    <label :for="id">{{ label }}</label>
    <SelectRoot
      :model-value="value"
      :disabled="disabled"
      @update:model-value="choose"
    >
      <SelectTrigger
        :id="id"
        class="brief-trigger"
      >
        <SelectValue class="brief-value" />
        <ChevronDown
          :size="17"
          :stroke-width="1.5"
          aria-hidden="true"
        />
      </SelectTrigger>
      <SelectContent
        class="brief-options"
        position="popper"
        align="start"
        :side-offset="6"
        :collision-padding="16"
      >
        <SelectViewport>
          <SelectItem
            v-for="choice in choices"
            :key="choice.value"
            :value="choice.value"
            class="brief-option"
          >
            <SelectItemText>{{ choice.label }}</SelectItemText>
            <SelectItemIndicator>
              <Check
                :size="16"
                aria-hidden="true"
              />
            </SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectRoot>
  </div>
</template>

<style scoped>
.brief-select {
  min-width: 0;
  display: grid;
  gap: 0.32rem;
  color: var(--film-muted);
  font-size: 0.88rem;
}
.brief-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  width: 100%;
  min-height: 2.75rem;
  gap: 0.75rem;
  padding: 0.55rem 0.65rem;
  border: 1px solid var(--film-line);
  border-radius: 0;
  color: var(--film-text);
  background: var(--film-panel);
  text-align: start;
  transition: border-color var(--duration-ui) var(--film-ease);
}
.brief-trigger svg,
.brief-option svg {
  flex: none;
  color: var(--film-accent);
}
.brief-trigger:not(:disabled):hover,
.brief-trigger[data-state='open'] {
  border-color: var(--film-accent);
}
.brief-value {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.brief-select :deep(.brief-options) {
  z-index: 3;
  width: var(--reka-select-trigger-width);
  max-height: var(--reka-select-content-available-height);
  overflow-y: auto;
  padding: 0.28rem;
  border: 1px solid var(--film-accent);
  color: var(--film-text);
  background: var(--film-panel);
  box-shadow: 0 0.9rem 2rem rgb(0 0 0 / 55%);
}
.brief-option {
  min-height: 2.6rem;
  padding: 0.45rem 0.45rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.3rem;
  user-select: none;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.brief-option[data-highlighted] {
  background: var(--film-base);
  outline: 1px solid var(--film-line);
  outline-offset: -1px;
}
</style>
