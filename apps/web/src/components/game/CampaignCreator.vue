<script setup lang="ts">
import { ArrowDownRight, Archive, Shuffle } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { useCampaignCreation } from '../../composables/useCampaignCreation'
import { creationArt, featuredPresets } from '../../presentation/creation-art'
import CinematicHeader from '../ui/CinematicHeader.vue'
import CampaignBriefFields from './CampaignBriefFields.vue'
import CreationSigil from './CreationSigil.vue'
import WorldFormation from './WorldFormation.vue'

const router = useRouter()
const {
  active,
  brief,
  status,
  busy,
  error,
  canEdit,
  retryLabel,
  submit,
  edit,
  surprise,
  run,
} = useCampaignCreation(async (campaignId) => {
  await router.push({ name: 'adventure', params: { campaignId } })
})
const art = computed(() => creationArt(active.value?.brief ?? brief.value))
const creating = computed(() => Boolean(active.value))
const main = ref<HTMLElement>()

function selected(fields: (typeof featuredPresets)[number]['fields']) {
  return (
    brief.value.setting === fields.setting && brief.value.genre === fields.genre
  )
}

watch(
  creating,
  () => {
    main.value?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  },
  { flush: 'post' },
)
</script>

<template>
  <div
    class="creation cinematic-surface"
    :data-art="creating ? art : undefined"
    :data-creating="creating"
  >
    <CinematicHeader />
    <main
      ref="main"
      class="cinematic-frame creation-frame"
      tabindex="-1"
      aria-labelledby="creation-heading"
    >
      <WorldFormation
        v-if="creating"
        v-model="brief"
        :art="art"
        :status="status"
        :busy="busy"
        :error="error"
        :can-edit="canEdit"
        :retry-label="retryLabel"
        @edit="edit"
        @retry="run(true)"
        @refresh="run(false)"
      />
      <div
        v-else
        class="constructor"
      >
        <header class="constructor-intro cinematic-enter">
          <h1 id="creation-heading">Новое приключение</h1>
          <p>
            Выберите отправную точку или опишите свою. История начнётся с вашей
            роли в этом мире.
          </p>
        </header>
        <form
          class="constructor-layout"
          @submit.prevent="submit"
        >
          <div class="editor cinematic-enter">
            <fieldset class="presets">
              <legend>Отправная точка</legend>
              <div class="preset-options">
                <button
                  v-for="{ fields, art: presetArt } in featuredPresets"
                  :key="fields.setting"
                  type="button"
                  class="preset"
                  :data-art="presetArt"
                  :aria-pressed="selected(fields)"
                  @click="Object.assign(brief, fields)"
                >
                  <CreationSigil :art="presetArt" />
                  <span>{{ fields.setting }}</span>
                  <small>{{ fields.genre }}</small>
                </button>
              </div>
            </fieldset>

            <CampaignBriefFields v-model="brief" />

            <p
              v-if="error"
              class="constructor-error"
              role="alert"
            >
              {{ error }}
            </p>
          </div>
          <div class="brief-rail cinematic-enter">
            <aside
              class="brief-preview"
              :data-art="art"
              aria-labelledby="preview-title"
            >
              <div class="brief-illustration">
                <Transition name="sigil">
                  <CreationSigil
                    :key="art"
                    :art="art"
                  />
                </Transition>
              </div>
              <div class="brief-summary">
                <p class="cinematic-kicker">Ваш замысел</p>
                <h2 id="preview-title">{{ brief.setting || 'Ваш мир' }}</h2>
                <p>
                  {{ brief.genre || 'Жанр' }} ·
                  {{ brief.atmosphere || 'Атмосфера' }}
                </p>
                <p>{{ brief.role || 'Роль игрока' }}</p>
              </div>
            </aside>
            <div class="form-actions">
              <button
                type="submit"
                class="cinematic-action"
                data-kind="primary"
              >
                Создать приключение
                <ArrowDownRight
                  :size="18"
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                class="cinematic-action"
                @click="surprise"
              >
                <Shuffle
                  :size="16"
                  aria-hidden="true"
                />
                Удиви меня
              </button>
            </div>
          </div>
        </form>

        <div class="demos-link">
          <RouterLink
            class="cinematic-action"
            :to="{ name: 'demo-campaigns' }"
          >
            <Archive
              :size="16"
              aria-hidden="true"
            />
            Демонстрационные кампании
            <ArrowDownRight
              :size="17"
              aria-hidden="true"
            />
          </RouterLink>
        </div>
      </div>
    </main>
  </div>
</template>

<style scoped>
.creation {
  min-height: 100svh;
  isolation: isolate;
  overflow: clip;
  background:
    radial-gradient(
      ellipse at 87% 20%,
      color-mix(in srgb, var(--film-aura) 21%, transparent),
      transparent 49%
    ),
    radial-gradient(
      ellipse at 21% 85%,
      color-mix(in srgb, var(--film-trail) 21%, transparent),
      transparent 53%
    ),
    var(--film-base);
}
.creation[data-creating='true'] {
  background:
    radial-gradient(
      ellipse at 73% 47%,
      color-mix(in srgb, var(--film-aura) 29%, transparent),
      transparent 61%
    ),
    radial-gradient(
      ellipse at 26% 96%,
      color-mix(in srgb, var(--film-trail) 24%, transparent),
      transparent 62%
    ),
    var(--film-base);
}
.creation-frame:focus {
  outline: none;
}
.constructor {
  max-width: 71.5rem;
  margin-inline: auto;
  padding: clamp(1.7rem, 3.8vw, 3.35rem) 0 2.45rem;
}
.constructor-intro h1 {
  margin: 0;
  font: 400 clamp(2.4rem, 6vw, 5.15rem)/1.01 var(--font-title);
  letter-spacing: -0.055em;
  overflow-wrap: anywhere;
}
.constructor-intro p {
  margin: 0.65rem 0 0;
  color: var(--film-muted);
  font-size: clamp(1rem, 1.4vw, 1.16rem);
  line-height: 1.55;
  max-width: 59ch;
}
.constructor-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 0.9fr);
  gap: clamp(1.15rem, 4vw, 3.8rem);
  align-items: start;
  margin-top: 1.45rem;
}
.editor {
  display: grid;
  min-width: 0;
  gap: 1rem;
}
.presets {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.presets legend {
  font-weight: 600;
  margin-bottom: 0.6rem;
}
.preset-options {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.45rem;
}
.preset {
  min-width: 0;
  position: relative;
  display: grid;
  justify-items: start;
  align-content: start;
  gap: 0.25rem;
  padding: 0.62rem 0.5rem;
  text-align: start;
  color: var(--film-text);
  border: 1px solid var(--film-line);
  background:
    linear-gradient(
      133deg,
      color-mix(in srgb, var(--film-aura) 16%, transparent),
      transparent 70%
    ),
    var(--film-panel);
  transition:
    background var(--duration-ui) var(--film-ease),
    border-color var(--duration-ui) var(--film-ease);
  overflow-wrap: anywhere;
}
.preset svg {
  width: 1.65rem;
  color: var(--film-accent);
  transition: transform var(--duration-ui) var(--film-ease);
}
.preset:hover svg {
  transform: translate(0.12rem, -0.14rem);
}
.preset[aria-pressed='true'],
.preset:hover {
  border-color: var(--film-accent);
}
.preset[aria-pressed='true']::after {
  content: '';
  position: absolute;
  top: 0.55rem;
  right: 0.6rem;
  width: 0.32rem;
  aspect-ratio: 1;
  background: var(--film-accent);
  transform: rotate(45deg);
}
.preset span {
  font-size: 0.88rem;
  font-weight: 600;
}
.preset small {
  color: var(--film-muted);
  font-size: 0.76rem;
}
.brief-preview {
  min-width: 0;
  color: var(--film-text);
  border: 1px solid var(--film-line);
  background: var(--film-panel);
}
.brief-rail {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
}
.brief-illustration {
  min-height: clamp(8rem, 18vw, 16rem);
  display: grid;
  place-items: center;
  background:
    repeating-linear-gradient(
      15deg,
      transparent 0 18px,
      color-mix(in srgb, var(--film-line) 21%, transparent) 19px,
      transparent 20px
    ),
    radial-gradient(
      ellipse at 50% 45%,
      color-mix(in srgb, var(--film-aura) 44%, transparent),
      transparent 68%
    ),
    var(--film-base);
}
.brief-illustration svg {
  grid-area: 1 / 1;
  width: min(57%, 9.5rem);
  max-height: 8.3rem;
  color: var(--film-accent);
}
[data-motion='on'] .sigil-enter-active,
[data-motion='on'] .sigil-leave-active {
  transition:
    transform 380ms var(--film-ease),
    opacity 380ms var(--film-ease);
}
[data-motion='on'] .sigil-enter-from,
[data-motion='on'] .sigil-leave-to {
  opacity: 0;
  transform: scale(0.85) rotate(-8deg);
}
.brief-summary {
  border-top: 1px solid var(--film-line);
  padding: 0.95rem 1.1rem;
  display: grid;
  gap: 0.35rem;
  overflow-wrap: anywhere;
}
.brief-summary h2 {
  margin: 0;
  font: 400 clamp(1.45rem, 2.4vw, 2.3rem)/1.1 var(--font-title);
  letter-spacing: -0.04em;
}
.brief-summary p {
  margin: 0;
  font-size: 0.9rem;
  line-height: 1.55;
}
.brief-summary p:not(.cinematic-kicker) {
  color: var(--film-muted);
}
.brief-summary .cinematic-kicker {
  font-size: 0.71rem;
}
.form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
}
.form-actions button {
  min-width: 0;
}
.form-actions [data-kind='primary'] {
  flex: 1;
}
.constructor-error {
  border-inline-start: 2px solid var(--film-accent);
  padding-inline-start: 0.65rem;
  margin: 0;
}
.demos-link {
  margin-top: 1.4rem;
  border-top: 1px solid var(--film-line);
  padding-top: 0.85rem;
}
.demos-link a {
  border: 0;
  padding-inline: 0;
  justify-content: flex-start;
  color: var(--film-muted);
}
.demos-link a:hover {
  background: transparent;
  color: var(--film-text);
}
@media (min-width: 1800px) {
  .constructor {
    max-width: 117rem;
    padding-top: clamp(2.8rem, 5.9vh, 5.4rem);
  }
  .constructor-intro h1 {
    font-size: clamp(5.1rem, 4.88vw, 8.15rem);
  }
  .constructor-intro p {
    font-size: 1.24rem;
    max-width: 54ch;
    margin-top: 1rem;
  }
  .constructor-layout {
    grid-template-columns: minmax(0, 57rem) minmax(0, 41rem);
    justify-content: space-between;
    gap: clamp(3rem, 5.5vw, 9rem);
    margin-top: 2.45rem;
  }
  .editor {
    gap: 1.35rem;
  }
  .preset-options {
    gap: 0.72rem;
  }
  .preset {
    padding: 1rem 0.85rem;
    gap: 0.36rem;
  }
  .preset svg {
    width: 2.1rem;
  }
  .preset span {
    font-size: 1rem;
  }
  .brief-illustration {
    min-height: clamp(16rem, 26vh, 24rem);
  }
  .brief-illustration svg {
    width: min(54%, 14.5rem);
    max-height: 14.5rem;
  }
  .brief-summary {
    padding: 1.3rem 1.55rem;
  }
  .brief-summary h2 {
    font-size: clamp(2.3rem, 2.1vw, 3.35rem);
  }
  .form-actions .cinematic-action {
    min-height: 3.45rem;
  }
}
@media (max-width: 930px) {
  .preset-options {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 680px) {
  .constructor-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .brief-preview {
    display: grid;
    grid-template-columns: minmax(5rem, 0.68fr) minmax(0, 1fr);
  }
  .brief-rail {
    flex-direction: column-reverse;
  }
  .brief-illustration {
    min-height: 6rem;
  }
  .brief-summary {
    border-top: 0;
    border-inline-start: 1px solid var(--film-line);
    padding: 0.75rem;
  }
}
[data-scale='200'] .constructor-layout,
[data-scale='200'] .brief-preview {
  grid-template-columns: minmax(0, 1fr);
}
[data-scale='200'] .constructor-intro h1 {
  font-size: clamp(1.6rem, 7.2vw, 3.5rem);
}
@media (max-width: 440px) {
  [data-scale='200'] .preset-options {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (prefers-reduced-motion: reduce) {
  [data-motion='on'] :is(.sigil-enter-active, .sigil-leave-active) {
    transition: none;
  }
}
</style>
