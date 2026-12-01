import { createRouter, createWebHashHistory } from 'vue-router'
import MainMenu from './pages/MainMenu.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  scrollBehavior: () => ({ top: 0 }),
  routes: [
    { path: '/', name: 'menu', component: MainMenu },
    {
      path: '/adventure-preview',
      name: 'adventure-preview',
      component: () => import('./pages/AdventurePreview.vue'),
    },
  ],
})
