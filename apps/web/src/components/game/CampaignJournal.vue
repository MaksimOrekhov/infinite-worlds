<script setup lang="ts">
import { BookOpen } from '@lucide/vue'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import {
  type ClientCampaignView,
  type ClientScene,
} from '@infinite-worlds/contracts'
import { onUnmounted, ref } from 'vue'
import { campaignApi, describeError } from '../../api/campaigns'
import ArchiveDocument from '../ArchiveDocument.vue'
import SceneCue from '../narrative/SceneCue.vue'
import SceneRenderer from '../narrative/SceneRenderer.vue'
import GameDialog from '../ui/GameDialog.vue'

const props = defineProps<{
  campaign: ClientCampaignView
  epilogue?: boolean
}>()
const pageSize = 12
const scenes = ref<ClientScene[]>([])
const cursor = ref(-1)
const next = ref<number | null>(null)
const loading = ref(false)
const error = ref('')
let active: AbortController | undefined

function stop() {
  active?.abort()
  active = undefined
}
onUnmounted(stop)

async function load(after: number | 'latest') {
  stop()
  const request = new AbortController()
  active = request
  loading.value = true
  error.value = ''
  try {
    const id = props.campaign.id
    const start =
      after === 'latest'
        ? Math.max(
            -1,
            (await campaignApi.load(id, request.signal)).scene.worldVersion -
              pageSize,
          )
        : after
    const result = await campaignApi.journal(
      id,
      start,
      pageSize,
      request.signal,
    )
    if (active !== request || props.campaign.id !== id) return
    scenes.value = result.scenes
    cursor.value = start
    next.value = result.nextAfterVersion
  } catch (failure) {
    if (active === request) error.value = describeError(failure)
  } finally {
    if (active === request) loading.value = false
  }
}

function location(scene: ClientScene) {
  return (
    scene.blocks.find((block) => block.type === 'location')?.name ?? scene.title
  )
}
</script>

<template>
  <GameDialog
    title="Журнал кампании"
    :description="campaign.title"
    placement="side"
    @open-change="(open) => (open ? load('latest') : stop())"
  >
    <template #trigger>
      <button
        type="button"
        :class="epilogue ? 'ui-button' : 'rail-button'"
        :data-kind="epilogue ? 'primary' : undefined"
      >
        <BookOpen
          :size="18"
          aria-hidden="true"
        />
        Журнал
      </button>
    </template>
    <TabsRoot default-value="history">
      <TabsList
        class="journal-tabs"
        aria-label="Раздел журнала"
      >
        <TabsTrigger value="history">История</TabsTrigger>
        <TabsTrigger value="clues">Улики</TabsTrigger>
      </TabsList>
      <TabsContent value="history">
        <div class="journal-paging">
          <button
            type="button"
            class="ui-button"
            :disabled="loading"
            @click="load(-1)"
          >
            К началу
          </button>
          <button
            type="button"
            class="ui-button"
            :disabled="loading || cursor === -1"
            @click="load(Math.max(-1, cursor - pageSize))"
          >
            Раньше
          </button>
          <button
            type="button"
            class="ui-button"
            :disabled="loading || next === null"
            @click="next !== null && load(next)"
          >
            Дальше
          </button>
          <button
            type="button"
            class="ui-button"
            :disabled="loading"
            @click="load('latest')"
          >
            К последним
          </button>
        </div>
        <p
          v-if="loading"
          role="status"
        >
          Загружаем страницы журнала…
        </p>
        <p
          v-if="error"
          class="ui-error"
          role="alert"
        >
          {{ error }}
        </p>
        <ol class="journal-timeline">
          <li
            v-for="(scene, index) in scenes"
            :key="scene.worldVersion"
          >
            <details :open="index === scenes.length - 1">
              <summary>
                <span class="meta">Версия {{ scene.worldVersion }}</span>
                {{ location(scene) }}
              </summary>
              <div class="journal-scene">
                <SceneCue v-if="scene.cue?.effect === 'transmission'" />
                <SceneRenderer
                  :blocks="scene.blocks"
                  :playing="false"
                  :sequence="0"
                  :duration="0"
                  :interval="0"
                  :shift="0"
                />
              </div>
            </details>
          </li>
        </ol>
      </TabsContent>
      <TabsContent value="clues">
        <p v-if="!campaign.knowledge.length">Раскрытых улик пока нет.</p>
        <ul
          v-else
          class="clue-list"
        >
          <li
            v-for="(clue, index) in campaign.knowledge"
            :key="index"
          >
            {{ clue.text }}
          </li>
        </ul>
        <ArchiveDocument
          v-for="artifact in campaign.artifacts"
          :key="artifact.id"
          :artifact="artifact"
        />
      </TabsContent>
    </TabsRoot>
  </GameDialog>
</template>

<style scoped>
.journal-tabs {
  display: flex;
  gap: 0.9rem;
  margin-bottom: 1.15rem;
  border-bottom: 1px solid var(--border);
}
.journal-tabs button {
  border: 0;
  border-bottom: 2px solid transparent;
  padding: 0.65rem 0.5rem;
  background: transparent;
  color: var(--text-muted);
}
.journal-tabs button[data-state='active'] {
  color: var(--accent);
  border-bottom-color: var(--accent);
}
.journal-paging {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin-bottom: 1rem;
}
.journal-paging button {
  font-size: 0.79rem;
  min-height: 2.25rem;
}
.journal-timeline {
  margin: 0.75rem 0 0 0.3rem;
  padding: 0;
  list-style: none;
  border-inline-start: 1px solid var(--border);
}
.journal-timeline li {
  position: relative;
  margin-inline-start: 1rem;
  padding: 0.35rem 0 1rem;
}
.journal-timeline li::before {
  content: '';
  position: absolute;
  inset: 0.82rem auto auto -1.2rem;
  width: 0.32rem;
  height: 0.32rem;
  background: var(--accent);
  transform: rotate(45deg);
}
.journal-timeline summary {
  cursor: pointer;
  font-family: var(--font-title);
}
.journal-timeline summary .meta {
  display: inline-block;
  margin-inline: 0.5rem;
}
.journal-scene {
  padding-block-start: 0.7rem;
}
.clue-list {
  padding-inline-start: 1.2rem;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.clue-list li {
  margin-bottom: 0.6rem;
}
</style>
