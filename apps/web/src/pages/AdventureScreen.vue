<script setup lang="ts">
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronDown,
  Clock3,
  Compass,
  Feather,
  MapPin,
  SlidersHorizontal,
  UsersRound,
} from '@lucide/vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import ArchiveDocument from '../components/ArchiveDocument.vue'
import AiDiagnostics from '../components/game/AiDiagnostics.vue'
import CampaignJournal from '../components/game/CampaignJournal.vue'
import MockCommandHelp from '../components/game/MockCommandHelp.vue'
import TurnFeedback from '../components/game/TurnFeedback.vue'
import SceneAtmosphere from '../components/game/SceneAtmosphere.vue'
import SceneCue from '../components/narrative/SceneCue.vue'
import SceneRenderer from '../components/narrative/SceneRenderer.vue'
import GameDialog from '../components/ui/GameDialog.vue'
import PresentationSettings from '../components/ui/PresentationSettings.vue'
import WorldMark from '../components/WorldMark.vue'
import { useScenePresentation } from '../presentation/useScenePresentation'
import { useAdventure } from '../stores/adventure'
import { themes, usePreferences } from '../stores/preferences'

const route = useRoute()
const adventure = useAdventure()
const preferences = usePreferences()
const { playing, sequence, timing, activeCues, present, showAll } =
  useScenePresentation()
const campaignId = computed(() => String(route.params.campaignId))
const scene = computed(() => adventure.view?.scene)
const status = computed(() => adventure.view?.status)
const hasKnownContext = computed(() =>
  Boolean(
    adventure.view?.knownNpcs.length || adventure.view?.knownLocations.length,
  ),
)
const theme = computed(
  () =>
    preferences.overrides[campaignId.value] ??
    adventure.view?.visualPassport.presetId ??
    'neutral',
)
const location = computed(
  () => adventure.view?.location?.name ?? scene.value?.title,
)
const narrative = computed(
  () => scene.value?.blocks.filter((block) => block.type !== 'location') ?? [],
)
const canAct = computed(
  () =>
    adventure.view?.status === 'active' &&
    !adventure.busy &&
    !adventure.recoveryState,
)
const showMockHelp = computed(
  () =>
    adventure.view?.status === 'active' && adventure.settings?.mode === 'mock',
)
const draftInput = ref<HTMLTextAreaElement>()
const epilogueTitle = ref<HTMLHeadingElement>()
const compactViewport = window.matchMedia('(max-width: 56rem)')
const compact = ref(compactViewport.matches)
function updateLayout(event: MediaQueryListEvent) {
  compact.value = event.matches
}

watch(
  campaignId,
  (id) => {
    showAll()
    void adventure.open(id)
  },
  { immediate: true },
)
watch([() => scene.value?.worldVersion, theme], showAll)
watch(
  () => adventure.recent,
  async (result) => {
    if (
      result &&
      result.campaignId === campaignId.value &&
      result.worldVersion === scene.value?.worldVersion
    ) {
      present(result)
      if (result.cues.has('completed')) {
        await nextTick()
        epilogueTitle.value?.focus()
      }
    }
  },
)
onMounted(() => {
  compactViewport.addEventListener('change', updateLayout)
  window.addEventListener('storage', adventure.storageChanged)
})
onUnmounted(() => {
  compactViewport.removeEventListener('change', updateLayout)
  window.removeEventListener('storage', adventure.storageChanged)
  adventure.close()
})

function freeText() {
  showAll()
  void adventure.submit({ type: 'freeText', text: adventure.draft })
}
async function editFailed() {
  if (await adventure.editFailed()) {
    await nextTick()
    draftInput.value?.focus()
  }
}
function choose(choiceId: string) {
  showAll()
  void adventure.submit({ type: 'choose', choiceId })
}
</script>

<template>
  <div
    class="adventure"
    :data-world-version="scene?.worldVersion"
    :data-campaign-status="status"
    :style="{ '--scene-cue-duration': timing.duration + 's' }"
  >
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
        {{ adventure.view?.title ?? 'Приключение' }}
      </span>
      <span
        v-if="adventure.view"
        class="game-time"
      >
        <Clock3
          :size="17"
          aria-hidden="true"
        />
        Минута {{ adventure.view.gameTick }}
      </span>
    </header>
    <div
      v-if="adventure.view && scene"
      class="adventure-layout"
    >
      <nav
        class="adventure-nav"
        aria-label="Навигация приключения"
      >
        <RouterLink
          :to="{ name: 'library' }"
          class="rail-button return-link"
        >
          <ArrowLeft
            :size="18"
            aria-hidden="true"
          />
          Библиотека миров
        </RouterLink>
        <div class="rail-links">
          <CampaignJournal
            v-if="status !== 'completed'"
            :key="campaignId"
            :campaign="adventure.view"
          />
          <GameDialog
            title="Персонажи"
            description="Известные персонажи этого мира."
            placement="side"
          >
            <template #trigger>
              <button
                type="button"
                class="rail-button"
              >
                <UsersRound
                  :size="18"
                  aria-hidden="true"
                />
                Персонажи
              </button>
            </template>
            <p v-if="!adventure.view.knownNpcs.length">
              Пока никого не встретили.
            </p>
            <ul
              v-else
              class="reference-list"
            >
              <li
                v-for="person in adventure.view.knownNpcs"
                :key="person.id"
              >
                {{ person.name }}
              </li>
            </ul>
          </GameDialog>
          <GameDialog
            title="Локации"
            description="Места, о которых известно игроку."
            placement="side"
          >
            <template #trigger>
              <button
                type="button"
                class="rail-button"
              >
                <Compass
                  :size="18"
                  aria-hidden="true"
                />
                Локации
              </button>
            </template>
            <p v-if="!adventure.view.knownLocations.length">
              Известных локаций пока нет.
            </p>
            <ul
              v-else
              class="reference-list"
            >
              <li
                v-for="place in adventure.view.knownLocations"
                :key="place.id"
              >
                {{ place.name }}
              </li>
            </ul>
          </GameDialog>
          <PresentationSettings
            show-theme
            :campaign-id="campaignId"
          >
            <button
              type="button"
              class="rail-button"
            >
              <SlidersHorizontal
                :size="18"
                aria-hidden="true"
              />
              Настройки
            </button>
            <template #diagnostics>
              <AiDiagnostics
                v-if="adventure.settings"
                :settings="adventure.settings"
                :campaign-id="campaignId"
              />
            </template>
          </PresentationSettings>
        </div>
      </nav>
      <main class="adventure-current">
        <header
          v-if="status === 'completed'"
          class="epilogue-header"
          :data-presentation-cue="
            activeCues.has('completed') ? 'completed' : undefined
          "
        >
          <div
            class="epilogue-mark"
            aria-hidden="true"
          >
            <WorldMark />
          </div>
          <h1
            ref="epilogueTitle"
            tabindex="-1"
          >
            Эпилог
          </h1>
          <p class="meta">{{ location }}</p>
        </header>
        <header
          v-else
          class="scene-header"
          :data-presentation-cue="
            activeCues.has('location') ? 'location' : undefined
          "
        >
          <p class="scene-context meta">
            <MapPin
              :size="15"
              aria-hidden="true"
            />
            Локация
          </p>
          <h1>{{ location }}</h1>
        </header>
        <section
          class="scene-story"
          aria-label="Повествование"
        >
          <SceneCue
            v-if="scene.cue?.effect === 'transmission'"
            :playing="activeCues.has('transmission')"
            :glitch="preferences.glitch && theme === 'psychological-horror'"
          />
          <SceneRenderer
            :blocks="narrative"
            :playing="playing"
            :sequence="sequence"
            :duration="timing.duration"
            :interval="timing.interval"
            :shift="theme === 'psychological-horror' ? 3 : 7"
            :cues="activeCues"
          />
        </section>
        <div
          v-if="adventure.view.artifacts?.length"
          class="scene-objects"
        >
          <ArchiveDocument
            v-for="artifact in adventure.view.artifacts"
            :key="artifact.id"
            :artifact="artifact"
          />
        </div>
        <section
          v-if="status === 'active'"
          class="scene-actions"
          aria-label="Действия игрока"
        >
          <h2
            v-if="scene.choices.length"
            class="meta"
          >
            Возможные действия
          </h2>
          <div
            v-if="scene.choices.length"
            class="choice-list"
          >
            <button
              v-for="choice in scene.choices"
              :key="choice.id"
              type="button"
              class="choice"
              :disabled="!canAct"
              @click="choose(choice.id)"
            >
              <ArrowRight
                :size="17"
                aria-hidden="true"
              />
              <span>{{ choice.label }}</span>
            </button>
          </div>
          <form
            class="action-form"
            :data-pending="adventure.busy ? 'true' : undefined"
            @submit.prevent="freeText"
          >
            <label
              for="draft-action"
              class="meta action-label"
            >
              <Feather
                :size="15"
                aria-hidden="true"
              />
              Ваше действие
            </label>
            <textarea
              id="draft-action"
              ref="draftInput"
              :value="adventure.draft"
              maxlength="4000"
              rows="2"
              placeholder="Что вы делаете?"
              @input="
                adventure.setDraft(($event.target as HTMLTextAreaElement).value)
              "
            />
            <button
              type="submit"
              class="ui-button submit-action"
              data-kind="primary"
              :disabled="!canAct || !adventure.draft.trim()"
            >
              Совершить ход
              <ArrowRight
                :size="16"
                aria-hidden="true"
              />
            </button>
          </form>
        </section>
        <div
          v-else-if="status === 'completed'"
          class="epilogue-actions"
        >
          <CampaignJournal
            :key="campaignId"
            :campaign="adventure.view"
            epilogue
          />
          <RouterLink
            :to="{ name: 'library' }"
            class="ui-button"
          >
            Вернуться в библиотеку
          </RouterLink>
        </div>
        <section
          v-else
          class="campaign-ending"
          data-status="unsupported"
        >
          <WorldMark />
          <h2>Кампания доступна для чтения</h2>
          <p>
            Сохранение использует неподдерживаемую версию сценария.
            Подтверждённые сцены доступны в журнале.
          </p>
          <RouterLink
            :to="{ name: 'library' }"
            class="ui-button"
          >
            Вернуться в библиотеку
          </RouterLink>
        </section>
        <TurnFeedback
          :phase="adventure.phase"
          :recovery="adventure.recoveryState"
          :error="adventure.error"
          :progress="adventure.progress"
          @retry="adventure.retry"
          @edit="editFailed"
        />
        <MockCommandHelp v-if="showMockHelp" />
        <p
          v-if="!adventure.persistent"
          class="action-feedback"
        >
          Восстановление хода после перезагрузки недоступно в этом браузере.
        </p>
      </main>
      <aside
        class="adventure-context"
        aria-label="Контекст приключения"
      >
        <details
          class="assignment-context"
          :open="!compact && preferences.scale < 175"
        >
          <summary class="meta">
            <Bookmark
              :size="16"
              aria-hidden="true"
            />
            Поручения
            <ChevronDown
              class="assignment-toggle"
              :size="15"
              aria-hidden="true"
            />
          </summary>
          <p
            v-if="!adventure.view.assignments.length"
            class="theme-label"
          >
            Поручений пока нет.
          </p>
          <ul
            v-else
            class="assignment-list"
          >
            <li
              v-for="assignment in adventure.view.assignments"
              :key="assignment.id"
            >
              <span class="assignment-name">{{ assignment.npcName }}</span>
              <strong>{{ assignment.summary }}</strong>
              <small>
                {{
                  assignment.status === 'active'
                    ? 'Осталось ' +
                      Math.max(
                        0,
                        assignment.dueTick - adventure.view.gameTick,
                      ) +
                      ' мин'
                    : assignment.status === 'completed'
                      ? 'Выполнено'
                      : 'Не выполнено'
                }}
              </small>
            </li>
          </ul>
        </details>
        <section
          v-if="hasKnownContext"
          class="known-context"
          aria-label="Известные места и персонажи"
        >
          <template v-if="adventure.view.knownNpcs.length">
            <h2 class="meta">
              <UsersRound
                :size="16"
                aria-hidden="true"
              />
              Персонажи
            </h2>
            <ul>
              <li
                v-for="person in adventure.view.knownNpcs.slice(0, 3)"
                :key="person.id"
              >
                {{ person.name }}
              </li>
            </ul>
          </template>
          <template v-if="adventure.view.knownLocations.length">
            <h2 class="meta">
              <Compass
                :size="16"
                aria-hidden="true"
              />
              Локации
            </h2>
            <ul>
              <li
                v-for="place in adventure.view.knownLocations.slice(0, 3)"
                :key="place.id"
              >
                <span
                  :aria-current="
                    place.id === adventure.view.location?.id
                      ? 'location'
                      : undefined
                  "
                >
                  {{ place.name }}
                </span>
              </li>
            </ul>
          </template>
        </section>
        <div class="presentation-context">
          <p class="theme-label">{{ themes[theme] }}</p>
          <button
            v-if="playing"
            type="button"
            class="presentation-button"
            @click="showAll"
          >
            Показать всё
          </button>
        </div>
      </aside>
    </div>
    <main
      v-else
      class="folio-page adventure-load"
    >
      <p
        v-if="adventure.busy"
        role="status"
      >
        Загружаем приключение…
      </p>
      <template v-else>
        <h1>Приключение</h1>
        <p
          v-if="adventure.error"
          class="ui-error"
          role="alert"
        >
          {{ adventure.error }}
        </p>
        <button
          type="button"
          class="ui-button"
          @click="adventure.retry"
        >
          Повторить загрузку
        </button>
        <RouterLink
          :to="{ name: 'library' }"
          class="ui-button"
        >
          Библиотека миров
        </RouterLink>
      </template>
    </main>
  </div>
</template>

<style scoped src="./adventure.css"></style>
<style scoped>
.scene-objects {
  margin-block: 1.15rem;
}
.campaign-ending {
  margin-block: 2rem;
  padding: clamp(1.2rem, 3vw, 2rem);
  border-block: 1px solid var(--border);
  background: linear-gradient(110deg, var(--surface-panel), transparent);
}
.campaign-ending svg {
  width: 2.3rem;
  color: var(--accent);
}
.campaign-ending h2 {
  font: 400 clamp(1.6rem, 4vw, 2.75rem)/1.13 var(--font-title);
  margin: 0.55rem 0;
}
.campaign-ending p {
  color: var(--text-muted);
  line-height: 1.55;
}
.adventure-load {
  width: min(100%, 55rem);
  margin-inline: auto;
  padding-block-start: 4rem;
}
.adventure-load .ui-button + .ui-button {
  margin-inline-start: 0.5rem;
}
</style>
