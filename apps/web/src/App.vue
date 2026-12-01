<script setup lang="ts">
import { onMounted, ref } from 'vue'

const serverStatus = ref('Проверяем соединение с сервером…')

onMounted(async () => {
  try {
    const response = await fetch('/api/health')

    if (!response.ok) {
      throw new Error(`Health request returned ${response.status}`)
    }

    const health = await response.json()
    serverStatus.value =
      health?.status === 'ok' ? 'Сервер доступен' : 'Сервер недоступен'
  } catch {
    serverStatus.value = 'Сервер недоступен'
  }
})
</script>

<template>
  <main>
    <h1>Infinite Worlds</h1>
    <p role="status">{{ serverStatus }}</p>
  </main>
</template>

<style>
body {
  margin: 0;
  font-family: system-ui, sans-serif;
}

main {
  max-width: 40rem;
  margin-inline: auto;
  padding: clamp(1.5rem, 5vw, 3rem);
}
</style>
