<script setup lang="ts">
import { ArrowDownRight, Archive, Plus } from '@lucide/vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { type CampaignCard } from '@infinite-worlds/contracts'
import { campaignApi } from '../api/campaigns'
import { lastCampaignId } from '../stores/adventure'
import CinematicHeader from '../components/ui/CinematicHeader.vue'
import WorldAtlas from '../components/WorldAtlas.vue'

const health = ref('Проверяем соединение с сервером…')
const connection = new AbortController()
const recentCampaign = ref<Pick<CampaignCard, 'id' | 'title'>>()
const continueRoute = computed(() =>
  recentCampaign.value
    ? { name: 'adventure', params: { campaignId: recentCampaign.value.id } }
    : { name: 'new-campaign' },
)

onMounted(async () => {
  const saved = lastCampaignId()
  if (saved) {
    try {
      const campaign = await campaignApi.load(saved, connection.signal)
      if (campaign.status === 'active') {
        recentCampaign.value = campaign
        return
      }
    } catch {
      // The library can still supply an active campaign.
    }
  }
  try {
    let offset: number | null = 0
    while (offset !== null && !connection.signal.aborted) {
      const page = await campaignApi.list(offset, connection.signal)
      recentCampaign.value = page.campaigns.find(
        ({ status }) => status === 'active',
      )
      if (recentCampaign.value) break
      offset = page.nextOffset
    }
  } catch {
    // Creating a campaign and opening the library remain available.
  }
})

onMounted(async () => {
  try {
    const response = await fetch('/api/health', { signal: connection.signal })
    const result = await response.json()
    health.value =
      response.ok && result?.status === 'ok'
        ? 'Сервер доступен'
        : 'Сервер недоступен'
  } catch {
    if (!connection.signal.aborted) health.value = 'Сервер недоступен'
  }
})
onUnmounted(() => connection.abort())
</script>

<template>
  <div class="main-menu cinematic-surface">
    <CinematicHeader home />
    <main class="menu-main cinematic-frame">
      <div class="menu-art">
        <WorldAtlas />
      </div>
      <div class="menu-content">
        <p class="cinematic-kicker cinematic-enter">Нарративная ролевая игра</p>
        <h1
          class="cinematic-enter"
          aria-label="Infinite Worlds"
        >
          <span>Infinite</span>
          <span>Worlds</span>
        </h1>
        <p class="menu-lede cinematic-enter">
          Войдите в мир, который меняется с каждым вашим решением.
        </p>
        <nav
          class="menu-actions cinematic-enter"
          aria-label="Главное меню"
        >
          <RouterLink
            class="cinematic-action menu-continue"
            data-kind="primary"
            :to="continueRoute"
          >
            <span class="continue-caption">
              <span>
                {{
                  recentCampaign
                    ? 'Продолжить приключение'
                    : 'Начать новое приключение'
                }}
              </span>
              <small v-if="recentCampaign">{{ recentCampaign.title }}</small>
            </span>
            <ArrowDownRight
              :size="22"
              :stroke-width="1.45"
              aria-hidden="true"
            />
          </RouterLink>
          <RouterLink
            v-if="recentCampaign"
            :to="{ name: 'new-campaign' }"
            class="menu-entry"
          >
            <Plus
              :size="17"
              aria-hidden="true"
            />
            Начать новое приключение
          </RouterLink>
          <RouterLink
            :to="{ name: 'library' }"
            class="menu-entry"
          >
            <Archive
              :size="17"
              aria-hidden="true"
            />
            Библиотека миров
          </RouterLink>
        </nav>
      </div>
    </main>
    <footer class="menu-footer cinematic-frame">
      <span
        role="status"
        class="menu-health"
        :data-ready="health === 'Сервер доступен'"
      >
        <span aria-hidden="true" />
        {{ health }}
      </span>
    </footer>
  </div>
</template>

<style scoped>
.main-menu {
  min-height: 100svh;
  display: grid;
  grid-template-rows: auto 1fr auto;
  isolation: isolate;
  overflow: clip;
  background:
    radial-gradient(
      ellipse at 82% 29%,
      color-mix(in srgb, var(--film-aura) 21%, transparent),
      transparent 49%
    ),
    radial-gradient(
      ellipse at 18% 83%,
      color-mix(in srgb, var(--film-trail) 21%, transparent),
      transparent 56%
    ),
    var(--film-base);
}
.menu-main {
  position: relative;
  min-height: min(46rem, calc(100svh - 8.5rem));
  display: grid;
  grid-template-columns: minmax(0, 0.86fr) minmax(0, 1.14fr);
  align-items: center;
  gap: 1.2rem;
  padding-block: 1.6rem;
}
.menu-art {
  position: relative;
  grid-row: 1;
  grid-column: 2;
  width: min(100% + 4rem, 45rem, max(32rem, calc(100svh - 11.6rem)));
  justify-self: center;
}
.menu-content {
  z-index: 1;
  grid-row: 1;
  grid-column: 1;
  min-width: 0;
  padding-inline-start: clamp(0rem, 2.4vw, 2.25rem);
}
h1 {
  margin: 0.7rem 0 1.05rem -0.035em;
  font: 400 clamp(2.55rem, 10.1vw, 9.5rem)/0.88 var(--font-title);
  letter-spacing: -0.081em;
}
h1 span {
  display: block;
}
h1 span + span {
  margin-top: 0.12em;
  color: var(--film-accent);
}
.menu-lede {
  max-width: 31ch;
  margin: 0 0 1.4rem;
  color: var(--film-muted);
  font-size: clamp(1.02rem, 1.43vw, 1.22rem);
  line-height: 1.55;
}
[data-motion='on'] .menu-lede {
  animation-delay: 80ms;
}
[data-motion='on'] .menu-actions {
  animation-delay: 145ms;
}
.menu-actions {
  display: grid;
  width: min(100%, 24rem);
}
.menu-continue {
  min-height: 3.8rem;
  padding-inline: 1.1rem;
}
.continue-caption {
  display: grid;
  gap: 0.25rem;
  overflow-wrap: anywhere;
}
.continue-caption small {
  font-size: 0.83em;
  font-weight: 500;
}
.menu-entry {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-height: 3rem;
  padding: 0.6rem 0.65rem 0.6rem 1rem;
  border-bottom: 1px solid var(--film-line);
  color: var(--film-muted);
  transition:
    background var(--duration-ui) var(--film-ease),
    color var(--duration-ui) var(--film-ease),
    padding var(--duration-ui) var(--film-ease);
}
.menu-entry svg {
  color: var(--film-accent);
  flex: none;
}
.menu-entry:hover {
  padding-inline-start: 1.24rem;
  background: var(--film-panel);
  color: var(--film-text);
}
.menu-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-height: 3.8rem;
  padding-block: 0.6rem;
  border-top: 1px solid var(--film-line);
  color: var(--film-muted);
  font-size: 0.82rem;
}
.menu-health {
  display: inline-flex;
  gap: 0.5rem;
  align-items: center;
}
.menu-health span {
  width: 0.43rem;
  height: 0.43rem;
  background: currentColor;
  border-radius: 50%;
  flex: none;
}
.menu-health[data-ready='true'] span {
  color: var(--status-positive);
}
[data-contrast='high'] .menu-art {
  opacity: 0.58;
}
@media (min-width: 1800px) {
  .menu-main {
    grid-template-columns: minmax(0, 0.76fr) minmax(0, 1.24fr);
    gap: clamp(1.5rem, 3.2vw, 5rem);
    padding-block: 0;
  }
  .menu-main::before {
    position: absolute;
    z-index: -1;
    inset: 3% -5%;
    content: '';
    pointer-events: none;
    background:
      radial-gradient(
        ellipse at 74% 48%,
        transparent 52%,
        color-mix(in srgb, var(--film-accent) 15%, transparent) 52.15%,
        transparent 52.27%
      ),
      radial-gradient(
        ellipse at 74% 48%,
        transparent 64%,
        color-mix(in srgb, var(--film-accent) 9%, transparent) 64.12%,
        transparent 64.23%
      ),
      linear-gradient(
          90deg,
          transparent,
          color-mix(in srgb, var(--film-accent) 15%, transparent) 58%,
          transparent
        )
        center / 100% 1px no-repeat;
    mask-image: linear-gradient(
      90deg,
      transparent 20%,
      #000 56%,
      #000 83%,
      transparent
    );
  }
  .menu-content {
    padding-inline-start: clamp(2.6rem, 5vw, 8rem);
  }
  .menu-art {
    width: min(100% + 5rem, 74rem, calc(100svh - 11.4rem));
  }
  h1 {
    font-size: clamp(8.7rem, min(9.4vw, 16.3vh), 14.7rem);
    margin-block: 1.15rem 1.8rem;
  }
  .menu-lede {
    font-size: clamp(1.18rem, 1vw, 1.56rem);
    margin-bottom: 2rem;
  }
  .menu-actions {
    width: min(100%, 30rem);
  }
  .menu-continue {
    min-height: 4.25rem;
    font-size: 1.11rem;
  }
}
@media (max-width: 760px) {
  .menu-main {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.25rem;
    min-height: 0;
    padding-block: 0.45rem 1.7rem;
  }
  .menu-content {
    grid-column: 1;
    grid-row: 2;
    padding-inline-start: 0;
  }
  .menu-art {
    grid-column: 1;
    width: min(85%, 22rem);
    margin-block: -0.4rem -0.7rem;
  }
  h1 {
    font-size: clamp(2.65rem, 14vw, 5.2rem);
  }
  .menu-lede {
    margin-bottom: 0.95rem;
  }
}
[data-scale='200'] .menu-main {
  grid-template-columns: minmax(0, 1fr);
}
[data-scale='200'] .menu-art {
  grid-column: 1;
  width: min(78%, 34rem);
  justify-self: end;
  opacity: 0.3;
}
[data-scale='200'] .menu-content {
  grid-row: 1;
  padding-inline-start: 0;
}
</style>
