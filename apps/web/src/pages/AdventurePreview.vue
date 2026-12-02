<script setup lang="ts">
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronDown,
  Clock3,
  Compass,
  MapPin,
  RotateCcw,
  SlidersHorizontal,
  UsersRound,
} from '@lucide/vue'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import JournalPreview from '../components/game/JournalPreview.vue'
import SceneAtmosphere from '../components/game/SceneAtmosphere.vue'
import SceneCue from '../components/narrative/SceneCue.vue'
import SceneRenderer from '../components/narrative/SceneRenderer.vue'
import GameDialog from '../components/ui/GameDialog.vue'
import PresentationSettings from '../components/ui/PresentationSettings.vue'
import WorldMark from '../components/WorldMark.vue'
import {
  previewAssignments,
  previewScene,
  previewTick,
} from '../presentation/preview-scene'
import { useScenePresentation } from '../presentation/useScenePresentation'
import { themes, usePreferences } from '../stores/preferences'

const preferences = usePreferences()
const compactViewport = window.matchMedia('(max-width: 56rem)')
const compactContext = ref(compactViewport.matches)
const { allowed, playing, sequence, timing, replay, showAll } =
  useScenePresentation()
const location = previewScene.blocks.find((block) => block.type === 'location')
const narrative = previewScene.blocks.filter((block) => block !== location)
const shift = computed(() => (preferences.theme === 'sci-fi' ? 5 : 0))
const action = ref('')
const actionFeedback = ref('')
const cueExample = ref<'none' | 'transmission' | 'emergency'>('none')
const actionInput = ref<HTMLTextAreaElement | null>(null)

async function suggest(label: string) {
  action.value = label
  actionFeedback.value = ''
  showAll()
  await nextTick()
  actionInput.value?.focus()
}

function prepareAction() {
  if (!action.value.trim()) return
  showAll()
  actionFeedback.value =
    'Действие подготовлено. Это сцена для визуального ревью.'
}

function updateLayout(event: MediaQueryListEvent) {
  compactContext.value = event.matches
}

onMounted(() => {
  compactViewport.addEventListener('change', updateLayout)
  replay()
})
onUnmounted(() => compactViewport.removeEventListener('change', updateLayout))
</script>

<template>
  <div class="adventure">
    <SceneAtmosphere />
    <header class="adventure-header">
      <RouterLink
        class="adventure-brand"
        :to="{ name: 'menu' }"
        aria-label="Infinite Worlds, главное меню"
      >
        <WorldMark />
        <span>Infinite Worlds</span>
      </RouterLink>
      <span class="campaign-name">
        <span aria-hidden="true" />
        {{ previewScene.title }}
      </span>
      <span class="game-time">
        <Clock3
          :size="17"
          :stroke-width="1.6"
          aria-hidden="true"
        />
        Минута 06
      </span>
    </header>

    <div class="adventure-layout">
      <nav
        class="adventure-nav"
        aria-label="Навигация приключения"
      >
        <RouterLink
          :to="{ name: 'menu' }"
          class="rail-button return-link"
        >
          <ArrowLeft
            :size="18"
            :stroke-width="1.55"
            aria-hidden="true"
          />
          Главное меню
        </RouterLink>
        <div class="rail-links">
          <JournalPreview />
          <GameDialog
            title="Персонажи"
            description="Известные персонажи этой сцены."
            placement="side"
          >
            <template #trigger>
              <button
                type="button"
                class="rail-button"
              >
                <UsersRound
                  :size="18"
                  :stroke-width="1.55"
                  aria-hidden="true"
                />
                Персонажи
              </button>
            </template>
            <ul class="reference-list">
              <li>Лада</li>
              <li>Сана</li>
              <li>Марк</li>
            </ul>
          </GameDialog>
          <GameDialog
            title="Локации"
            description="Известные места на борту."
            placement="side"
          >
            <template #trigger>
              <button
                type="button"
                class="rail-button"
              >
                <Compass
                  :size="18"
                  :stroke-width="1.55"
                  aria-hidden="true"
                />
                Локации
              </button>
            </template>
            <ul class="reference-list">
              <li>Мостик</li>
              <li>Лаборатория</li>
              <li>Архив</li>
            </ul>
          </GameDialog>
          <PresentationSettings show-theme>
            <button
              type="button"
              class="rail-button"
            >
              <SlidersHorizontal
                :size="18"
                :stroke-width="1.55"
                aria-hidden="true"
              />
              Настройки
            </button>
          </PresentationSettings>
        </div>
      </nav>

      <main class="adventure-current">
        <header class="scene-header">
          <p class="scene-context meta">
            <MapPin
              :size="15"
              :stroke-width="1.55"
              aria-hidden="true"
            />
            Локация
          </p>
          <h1>
            {{
              location?.type === 'location' ? location.name : previewScene.title
            }}
          </h1>
        </header>

        <section
          class="scene-story"
          aria-label="Повествование"
        >
          <SceneCue
            v-if="cueExample !== 'none'"
            :emergency-example="cueExample === 'emergency'"
            :playing="playing"
            :glitch="preferences.glitch"
          />
          <SceneRenderer
            :blocks="narrative"
            :playing="playing"
            :sequence="sequence"
            :duration="timing.duration"
            :interval="timing.interval"
            :shift="shift"
          />
        </section>

        <section
          class="scene-actions"
          aria-labelledby="scene-actions-heading"
        >
          <h2
            id="scene-actions-heading"
            class="meta"
          >
            Возможные действия
          </h2>
          <div class="choice-list">
            <button
              v-for="choice in previewScene.choices"
              :key="choice.id"
              type="button"
              class="choice"
              @click="suggest(choice.label)"
            >
              {{ choice.label }}
              <ArrowRight
                :size="15"
                :stroke-width="1.5"
                aria-hidden="true"
              />
            </button>
          </div>
          <form
            class="action-form"
            @submit.prevent="prepareAction"
          >
            <label
              for="draft-action"
              class="sr-only"
            >
              Ваше действие
            </label>
            <textarea
              id="draft-action"
              ref="actionInput"
              v-model="action"
              maxlength="4000"
              rows="2"
              placeholder="Что вы делаете?"
              @input="actionFeedback = ''"
            />
            <button
              type="submit"
              class="ui-button submit-action"
              data-kind="primary"
              :disabled="!action.trim()"
            >
              Совершить ход
              <ArrowRight
                :size="16"
                stroke-width="1.6"
                aria-hidden="true"
              />
            </button>
          </form>
          <p
            class="action-feedback"
            role="status"
          >
            {{ actionFeedback }}
          </p>
        </section>
      </main>

      <aside
        class="adventure-context"
        aria-label="Контекст приключения"
      >
        <details
          class="assignment-context"
          :open="!compactContext && preferences.scale < 175"
        >
          <summary class="meta">
            <Bookmark
              :size="16"
              :stroke-width="1.4"
              aria-hidden="true"
            />
            Поручения
            <ChevronDown
              class="assignment-toggle"
              :size="15"
              aria-hidden="true"
            />
          </summary>
          <ul class="assignment-list">
            <li
              v-for="assignment in previewAssignments"
              :key="assignment.person"
            >
              <span class="assignment-name">{{ assignment.person }}</span>
              <strong>{{ assignment.task }}</strong>
              <small>Осталось {{ assignment.dueTick - previewTick }} мин</small>
            </li>
          </ul>
        </details>
        <div class="presentation-context">
          <p class="theme-label">{{ themes[preferences.theme] }}</p>
          <label class="theme-label">
            Образец эффекта
            <select
              v-model="cueExample"
              @change="replay"
            >
              <option value="none">Сцена</option>
              <option value="transmission">Передача</option>
              <option value="emergency">Аварийный акцент</option>
            </select>
          </label>
          <button
            type="button"
            class="presentation-button"
            :disabled="!allowed"
            @click="playing ? showAll() : replay()"
          >
            <RotateCcw
              v-if="!playing"
              :size="14"
              aria-hidden="true"
            />
            {{ playing ? 'Показать всё' : 'Повторить подачу' }}
          </button>
        </div>
      </aside>
    </div>

    <footer class="adventure-footer">Визуальный прототип</footer>
  </div>
</template>

<style scoped src="./adventure.css"></style>
