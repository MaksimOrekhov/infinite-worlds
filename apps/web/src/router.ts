import { createRouter, createWebHashHistory } from 'vue-router'
import MainMenu from './pages/MainMenu.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  scrollBehavior: () => ({ top: 0 }),
  routes: [
    { path: '/', name: 'menu', component: MainMenu },
    {
      path: '/new',
      name: 'new-campaign',
      component: () => import('./pages/NewCampaign.vue'),
    },
    {
      path: '/demos',
      name: 'demo-campaigns',
      component: () => import('./pages/DemoCampaigns.vue'),
    },
    {
      path: '/worlds',
      name: 'library',
      component: () => import('./pages/WorldLibrary.vue'),
    },
    {
      path: '/adventure/:campaignId',
      name: 'adventure',
      component: () => import('./pages/AdventureScreen.vue'),
    },
    {
      path: '/adventure-preview',
      name: 'adventure-preview',
      component: () => import('./pages/AdventurePreview.vue'),
    },
  ],
})
