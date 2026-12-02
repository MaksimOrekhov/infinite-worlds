<script setup lang="ts">
const formats = [
  'перейди <локация>',
  'осмотри <локация>',
  'поговори <персонаж> о <тема>',
  'поручи <персонаж>: <задача>',
  'проверь <улика>',
  'подожди <минуты от 1 до 60>',
]
</script>

<template>
  <details class="command-help">
    <summary>Команды тестового режима</summary>
    <p>
      Тестовый рассказчик понимает только эти форматы. Подставляйте названия,
      которые уже известны в вашей кампании.
    </p>
    <ul class="command-formats">
      <li
        v-for="format in formats"
        :key="format"
      >
        <code>{{ format }}</code>
      </li>
    </ul>
    <p>
      Цепочка действий:
      <code>подожди 1 затем подожди 2</code>
      . Условный шаг:
      <code>&lt;действие&gt; затем если получилось &lt;действие&gt;</code>
      .
    </p>
    <p>
      Параллельные поручения:
      <code>
        параллельно поручи &lt;персонаж&gt;: &lt;задача&gt; и поручи
        &lt;персонаж&gt;: &lt;задача&gt;
      </code>
      .
    </p>
  </details>
</template>

<style scoped>
.command-help {
  margin-block-start: 0.55rem;
  color: var(--text-muted);
  font-size: 0.85rem;
  line-height: 1.5;
}
.command-help summary {
  width: fit-content;
  padding-block: 0.25rem;
  cursor: pointer;
}
.command-help summary:hover,
.command-help[open] summary {
  color: var(--text-primary);
}
.command-help p {
  margin-block: 0.5rem;
}
.command-help code {
  color: var(--text-primary);
  font-family: var(--font-meta);
  overflow-wrap: anywhere;
}
.command-formats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1rem;
  list-style: none;
  padding: 0;
}
</style>
