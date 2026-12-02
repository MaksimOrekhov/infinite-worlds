import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import './styles/fonts.css'
import './styles/interface.css'
import './styles/cinematic.css'

createApp(App).use(createPinia()).use(router).mount('#app')
