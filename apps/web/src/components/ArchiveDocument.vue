<script setup lang="ts">
import { FileText, Landmark } from '@lucide/vue'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { type PublicArtifact } from '@infinite-worlds/contracts'
import GameDialog from './ui/GameDialog.vue'

defineProps<{ artifact: PublicArtifact }>()
</script>

<template>
  <GameDialog
    :title="artifact.title"
    description="Документ из муниципального архива."
    placement="side"
  >
    <template #trigger>
      <button
        type="button"
        class="ui-button document-trigger"
      >
        <FileText
          :size="17"
          aria-hidden="true"
        />
        {{ artifact.title }}
      </button>
    </template>
    <TabsRoot
      class="archive-document"
      :default-value="artifact.sections[0].title"
    >
      <div class="document-header">
        <Landmark
          :size="29"
          aria-hidden="true"
        />
        <span>Муниципальный архив</span>
      </div>
      <TabsList
        class="document-tabs"
        aria-label="Разделы документа"
      >
        <TabsTrigger
          v-for="section in artifact.sections"
          :key="section.title"
          :value="section.title"
        >
          {{ section.title }}
        </TabsTrigger>
      </TabsList>
      <TabsContent
        v-for="section in artifact.sections"
        :key="section.title"
        :value="section.title"
        class="document-section"
      >
        <h3>{{ section.title }}</h3>
        <p>{{ section.text }}</p>
      </TabsContent>
    </TabsRoot>
  </GameDialog>
</template>

<style scoped>
.document-trigger {
  justify-content: flex-start;
  text-align: start;
  border-inline-start: 3px double var(--accent);
  background: linear-gradient(
    105deg,
    var(--scene-paper, var(--surface-panel)),
    var(--surface-inset)
  );
}
.document-trigger svg {
  color: var(--accent);
  flex-shrink: 0;
}
.archive-document {
  color: #2a2520;
  background:
    radial-gradient(ellipse at 63% 28%, #fff8e690, transparent 68%),
    repeating-linear-gradient(0deg, #f1e7d2 0 23px, #ece0c8 24px);
  border: 1px solid #aa9274;
  padding: clamp(1rem, 3vw, 2rem);
  box-shadow: 0.45rem 0.45rem #92725660;
  --focus-ring: #35281f;
}
.document-header {
  display: flex;
  align-items: center;
  gap: 1rem;
  border-block-end: 2px solid #7d6b55;
  padding-block-end: 1rem;
  font: 1.35rem var(--font-title);
}
.document-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-block: 1rem;
}
.document-tabs button {
  padding: 0.5rem 0.85rem;
  border: 1px solid #86715b;
  background: transparent;
}
.document-tabs button[data-state='active'] {
  background: #e0cba6;
  font-weight: 600;
}
.document-section {
  border-inline-start: 2px solid #73573d;
  padding-inline-start: 1rem;
  font:
    1.1rem/1.6 'PT Serif',
    Georgia,
    serif;
}
.document-section h3 {
  margin: 0;
  font-size: 1rem;
}
.document-section p {
  margin: 0.35rem 0 0;
  overflow-wrap: anywhere;
}
</style>
