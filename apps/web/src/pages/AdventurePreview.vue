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

<style scoped>
.adventure {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-rows: auto 1fr auto;
  min-height: 100svh;
  padding-inline: clamp(1.4rem, 4vw, 6rem);
}
.adventure-header,
.adventure-layout,
.adventure-footer {
  width: 100%;
  max-width: 101rem;
  margin-inline: auto;
}
.adventure-header {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 1.3rem;
  min-height: 5.2rem;
  border-bottom: 1px solid var(--border);
}
.adventure-brand {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: 0.75rem;
  font: 400 1.1rem var(--font-title);
}
.adventure-brand svg {
  width: 1.9rem;
  height: 1.9rem;
  color: var(--accent);
  flex-shrink: 0;
}
.campaign-name {
  display: inline-flex;
  align-items: center;
  gap: 0.68rem;
  font-size: 0.94rem;
  font-weight: 500;
}
.campaign-name span {
  width: 0.34rem;
  height: 0.34rem;
  transform: rotate(45deg);
  background: var(--accent);
}
.game-time {
  display: inline-flex;
  align-items: center;
  gap: 0.52rem;
  justify-self: end;
  color: var(--text-muted);
  font: 0.81rem var(--font-meta);
}
.game-time svg {
  color: var(--accent);
}
.adventure-layout {
  display: grid;
  grid-template-columns: minmax(9.4rem, 1fr) minmax(0, 43rem) minmax(
      11.25rem,
      1fr
    );
  gap: clamp(1.35rem, 4vw, 5.25rem);
  align-self: start;
  padding-block: clamp(2.2rem, 6.85vh, 5.25rem) 2rem;
}
.adventure-nav {
  min-width: 0;
}
.rail-links {
  display: grid;
  gap: 0.22rem;
  margin-top: 1.6rem;
}
.adventure :deep(.rail-button) {
  min-height: 2.65rem;
  display: flex;
  align-items: center;
  color: var(--text-muted);
  gap: 0.65rem;
  border: 0;
  border-inline-start: 1px solid transparent;
  padding: 0.38rem 0.55rem;
  text-align: left;
  font-size: 0.92rem;
  background: transparent;
}
.adventure :deep(.rail-button:hover),
.adventure :deep(.rail-button:focus-visible) {
  color: var(--text-primary);
  background: var(--surface-inset);
  border-inline-start-color: var(--accent);
}
.rail-button svg,
.adventure :deep(.rail-button svg) {
  color: var(--accent);
  flex-shrink: 0;
}
.return-link {
  width: fit-content;
}
.adventure-current {
  min-width: 0;
  width: 100%;
  max-width: var(--reading-width);
  justify-self: center;
}
.scene-header {
  margin-bottom: 1.65rem;
}
.scene-context {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  margin: 0 0 0.45rem;
  color: var(--accent);
}
.scene-header h1 {
  margin: 0;
  font: 400 clamp(3.35rem, 6vw, 6.35rem)/0.97 var(--font-title);
  letter-spacing: -0.066em;
}
.scene-header::after {
  content: '';
  display: block;
  width: 3.75rem;
  border-top: var(--chapter-rule);
  margin-block-start: 1.1rem;
}
.scene-actions {
  margin-top: 1.55rem;
}
.scene-actions h2 {
  margin: 0 0 0.6rem;
  font-weight: 500;
}
.choice-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.42rem;
}
.choice {
  color: var(--text-primary);
  background: var(--surface-inset);
  min-height: 2.55rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  border: 1px solid var(--border);
  border-radius: 2px;
  padding: 0.38rem 0.7rem;
  font-size: 0.88rem;
}
.choice:hover {
  border-color: var(--accent);
}
.choice svg {
  color: var(--accent);
  flex-shrink: 0;
}
.action-form {
  margin-top: 0.75rem;
  display: flex;
  align-items: center;
  gap: 0.65rem;
  padding: 0.45rem;
  border: 1px solid var(--border);
  background: var(--surface-inset);
}
.action-form:focus-within {
  border-color: var(--accent);
}
.action-form textarea {
  width: 100%;
  min-width: 0;
  color: var(--text-primary);
  padding: 0.58rem 0.55rem;
  border: 0;
  background: transparent;
  resize: vertical;
  font-size: 0.94rem;
}
.action-form textarea::placeholder {
  color: var(--text-muted);
}
.action-form textarea:focus-visible {
  outline-offset: -2px;
}
.submit-action {
  min-width: max-content;
}
.submit-action:disabled {
  opacity: 0.73;
}
.action-feedback {
  margin: 0.4rem 0 0;
  color: var(--text-muted);
  min-height: 1.25rem;
  font-size: 0.84rem;
}
.adventure-context {
  align-self: start;
  min-width: 0;
  padding-block-start: 0.34rem;
}
.assignment-context summary {
  color: var(--text-primary);
  margin: 0 0 0.65rem;
  display: flex;
  gap: 0.53rem;
  align-items: center;
  font-weight: 500;
  cursor: pointer;
  list-style: none;
}
.assignment-context summary::-webkit-details-marker {
  display: none;
}
.assignment-context summary svg {
  color: var(--accent);
}
.assignment-toggle {
  margin-inline-start: auto;
}
.assignment-context[open] .assignment-toggle {
  transform: rotate(180deg);
}
.assignment-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--border);
}
.assignment-list li {
  border-bottom: 1px solid var(--border);
  padding-block: 0.8rem;
  display: grid;
  gap: 0.25rem;
}
.assignment-list strong {
  font-size: 0.92rem;
  font-weight: 500;
}
.assignment-name {
  color: var(--text-muted);
  font-size: 0.79rem;
}
.assignment-list small {
  font: 0.77rem var(--font-meta);
  color: var(--accent);
}
.presentation-context {
  margin-top: 1.8rem;
  padding-top: 0.85rem;
  border-top: 1px solid var(--border);
}
.theme-label {
  color: var(--text-muted);
  font-size: 0.8rem;
  margin: 0 0 0.42rem;
}
.presentation-button {
  display: inline-flex;
  gap: 0.4rem;
  align-items: center;
  padding: 0.35rem 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 0.82rem;
  text-align: left;
}
.presentation-button:disabled {
  color: var(--text-muted);
  opacity: 0.7;
}
.adventure-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  border-top: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 0.8rem;
  min-height: 3.75rem;
}
.reference-list {
  margin: 0;
  padding-inline-start: 1.3rem;
  line-height: 2;
}

[data-theme='sci-fi'] .scene-header h1 {
  font-weight: 500;
}
[data-theme='sci-fi'] .scene-header::after {
  width: 7rem;
}
[data-theme='sci-fi'] .assignment-context {
  padding-inline-start: 0.9rem;
  border-inline-start: 1px solid var(--border);
}
[data-theme='psychological-horror'] .scene-header h1 {
  font-size: clamp(3.6rem, 6.4vw, 6.7rem);
  letter-spacing: -0.075em;
}
[data-theme='psychological-horror'] .scene-header::after {
  margin-left: 0.3rem;
  width: 2.1rem;
}
[data-theme='psychological-horror'] .adventure-context {
  padding-block-start: 2.4rem;
}
[data-theme='psychological-horror'] .choice {
  background: transparent;
  border-inline-width: 0;
  border-block-start: 0;
  border-radius: 0;
}
[data-theme='neutral'] .scene-header::after {
  width: 100%;
}
[data-theme='neutral'] .assignment-context {
  padding-inline: 0.8rem;
  padding-block: 0.75rem 0.07rem;
  background: var(--surface-panel);
}

@media (max-width: 75rem) {
  .adventure-layout {
    grid-template-columns: minmax(0, 43rem) minmax(11rem, 1fr);
    justify-content: center;
    gap: 1.65rem;
    padding-block-start: 1.5rem;
  }
  .adventure-nav {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.25rem 0.75rem;
    border-bottom: 1px solid var(--border);
    padding-bottom: 0.65rem;
  }
  .rail-links {
    display: flex;
    flex-wrap: wrap;
    margin-top: 0;
  }
  .adventure-current {
    grid-column: 1;
  }
}
@media (max-width: 56rem) {
  .adventure-layout {
    grid-template-columns: minmax(0, 44rem);
  }
  .adventure-context,
  [data-theme='psychological-horror'] .adventure-context {
    padding-block-start: 0;
  }
  .assignment-list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
    gap: 0.85rem;
  }
  .presentation-context {
    margin-top: 0.75rem;
  }
}
@media (max-width: 39rem) {
  .adventure-header {
    grid-template-columns: 1fr 1fr;
    min-height: 4.65rem;
  }
  .campaign-name {
    display: none;
  }
  .action-form {
    align-items: stretch;
    flex-direction: column;
  }
  .submit-action {
    align-self: end;
    min-width: 0;
  }
  .adventure-footer {
    flex-wrap: wrap;
    padding-block: 0.6rem;
  }
}
[data-scale='200'] .adventure-layout {
  grid-template-columns: minmax(0, 43rem);
  justify-content: center;
}
[data-scale='200'] .adventure-nav {
  grid-column: 1;
}
[data-scale='200'] .rail-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}
[data-scale='200'] .adventure-header {
  grid-template-columns: 1fr 1fr;
}
[data-scale='200'] .campaign-name {
  display: none;
}
[data-scale='200'] .action-form {
  flex-wrap: wrap;
}
[data-scale='200'] .submit-action {
  min-width: 0;
}
</style>
