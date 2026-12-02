<script setup lang="ts">
import { ArrowDownRight, Archive, Plus, SlidersHorizontal } from '@lucide/vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { type CampaignCard } from '@infinite-worlds/contracts'
import { campaignApi } from '../api/campaigns'
import { lastCampaignId } from '../stores/adventure'
import PresentationSettings from '../components/ui/PresentationSettings.vue'
import WorldAtlas from '../components/WorldAtlas.vue'
import WorldMark from '../components/WorldMark.vue'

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
      /* The library can still supply an active campaign. */
    }
  }
  try {
    const { campaigns } = await campaignApi.list(0, connection.signal)
    recentCampaign.value = campaigns.find(({ status }) => status === 'active')
  } catch {
    /* Create and library remain available when the server recovers. */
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
  <div class="main-menu">
    <div class="menu-art">
      <WorldAtlas />
    </div>
    <header class="menu-header">
      <WorldMark class="menu-mark" />
      <PresentationSettings>
        <button
          type="button"
          class="menu-settings"
        >
          <SlidersHorizontal
            :size="17"
            aria-hidden="true"
          />
          Настройки
        </button>
      </PresentationSettings>
    </header>

    <main class="menu-main">
      <div class="menu-content">
        <p class="menu-kicker">
          <span />
          Нарративная ролевая игра
        </p>
        <h1 aria-label="Infinite Worlds">
          <span>Infinite</span>
          <span>Worlds</span>
        </h1>
        <nav
          class="menu-actions"
          aria-label="Главное меню"
        >
          <RouterLink
            class="menu-continue"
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
              :size="25"
              :stroke-width="1.4"
              aria-hidden="true"
            />
          </RouterLink>
          <RouterLink
            v-if="recentCampaign"
            :to="{ name: 'new-campaign' }"
            class="menu-entry"
          >
            <Plus
              :size="19"
              :stroke-width="1.5"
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
              :stroke-width="1.5"
              aria-hidden="true"
            />
            Библиотека миров
          </RouterLink>
        </nav>
      </div>
    </main>

    <footer class="menu-footer">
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
  position: relative;
  isolation: isolate;
  min-height: 100svh;
  display: grid;
  grid-template-rows: auto 1fr auto;
  overflow: clip;
  background:
    radial-gradient(ellipse at 87% 90%, #30232980, transparent 53%),
    radial-gradient(ellipse at 70% 22%, #282435, transparent 48%),
    var(--surface-base);
  padding-inline: clamp(1.5rem, 5.2vw, 8rem);
}
.menu-art {
  position: absolute;
  z-index: -1;
  width: min(74vw, 77rem);
  right: max(-8vw, -2.5rem);
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
}
.menu-art svg {
  width: 100%;
  height: auto;
  display: block;
  opacity: 0.97;
  mask-image: linear-gradient(90deg, transparent, #000 26%);
}
.menu-header,
.menu-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  font-size: 0.83rem;
}
.menu-header {
  min-height: 5.75rem;
  border-bottom: 1px solid #e8c5a327;
}
.menu-mark {
  width: 2.5rem;
  height: 2.5rem;
  color: var(--accent);
}
.menu-settings {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  padding: 0.65rem 0.15rem;
  border: 0;
  background: transparent;
  color: var(--text-muted);
}
.menu-settings:hover {
  color: var(--text-primary);
}
.menu-main {
  align-self: center;
  padding-block: clamp(2.6rem, 6vh, 5.25rem);
}
.menu-content {
  width: min(100%, 41rem);
}
.menu-kicker {
  display: flex;
  align-items: center;
  gap: 0.85rem;
  margin: 0 0 1.4rem;
  color: var(--accent);
  font-size: 0.75rem;
  font-weight: 500;
  letter-spacing: 0.22em;
  text-transform: uppercase;
}
.menu-kicker span {
  width: 1.75rem;
  height: 1px;
  background: var(--accent);
}
h1 {
  margin: 0 0 clamp(2.25rem, 7vh, 4.4rem) -0.065em;
  font-family: var(--font-title);
  font-weight: 400;
  font-size: clamp(4.3rem, 10.1vw, 11rem);
  line-height: 0.78;
  letter-spacing: -0.077em;
}
h1 span {
  display: block;
}
h1 span + span {
  margin-top: 0.135em;
  color: #e7c7a6;
}
.menu-actions {
  display: grid;
  width: min(100%, 25.25rem);
}
.menu-continue {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.9rem 1rem 0.9rem 1.15rem;
  min-height: 4.6rem;
  background: #d7b78a;
  color: #241a16;
  font-size: 1.05rem;
  font-weight: 600;
  transition: background var(--duration-ui) var(--ease-ui);
}
.menu-continue:hover {
  background: #ebcb9e;
}
.continue-caption {
  display: grid;
  gap: 0.26rem;
}
.continue-caption small {
  color: #4c3b34;
  font-size: 0.8rem;
  font-weight: 500;
}
.menu-entry {
  display: flex;
  align-items: center;
  gap: 0.85rem;
  text-align: left;
  min-height: 3.2rem;
  padding: 0.65rem 1.15rem;
  background: #14131a55;
  color: var(--text-muted);
  border: 0;
  border-bottom: 1px solid #e8c5a338;
  font-size: 0.95rem;
}
.menu-entry svg {
  color: var(--accent);
}
.menu-entry {
  transition:
    background var(--duration-ui) var(--ease-ui),
    color var(--duration-ui) var(--ease-ui);
}
.menu-entry:hover {
  background: var(--surface-panel);
  color: var(--text-primary);
}
.menu-footer {
  min-height: 4.4rem;
  border-top: 1px solid #e8c5a327;
  color: var(--text-muted);
  flex-wrap: wrap;
}
.menu-health {
  margin-inline-start: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.52rem;
}
.menu-health span {
  width: 0.43rem;
  height: 0.43rem;
  background: currentColor;
  border-radius: 50%;
}
.menu-health[data-ready='true'] span {
  color: var(--status-positive);
}
[data-contrast='high'] .menu-art {
  opacity: 0.5;
}
[data-contrast='high'] h1 span + span {
  color: var(--text-primary);
}
@media (max-width: 62rem) {
  .menu-art {
    width: 90vw;
    right: -24vw;
    opacity: 0.75;
  }
}
@media (max-width: 40rem) {
  .menu-art {
    width: 112vw;
    right: -40vw;
    top: 41%;
    opacity: 0.5;
  }
  .menu-header {
    min-height: 4.5rem;
  }
  .menu-footer {
    padding-block: 0.8rem;
    min-height: 3.3rem;
  }
}
[data-scale='200'] h1 {
  font-size: clamp(3rem, 10vw, 8rem);
}
</style>
