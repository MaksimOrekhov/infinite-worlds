import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue()],
  optimizeDeps: {
    // Warm the lazy preview route with the menu to avoid a dev reload on entry.
    include: ['motion-v'],
  },
  resolve: {
    // Use Vue's browser runtime for both dependency optimization and production builds.
    alias: [
      { find: /^vue$/, replacement: 'vue/dist/vue.runtime.esm-bundler.js' },
    ],
  },
})
