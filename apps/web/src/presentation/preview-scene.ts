import { publicSceneSchema } from '@infinite-worlds/contracts'

export const previewScene = publicSceneSchema.parse({
  schemaVersion: 1,
  worldVersion: 4,
  title: 'Южный створ',
  blocks: [
    { type: 'location', name: 'Мостик' },
    {
      type: 'description',
      text: 'За стеклом мостика медленно уходит свет. На панели навигации по-прежнему горят метки маршрута, но строка последней передачи пуста.',
    },
    {
      type: 'dialogue',
      speaker: 'Лада',
      text: 'Я разрешаю осмотреть архив. Начните с отмеченной записи.',
    },
    { type: 'clue', text: 'Лада разрешила войти в архив.' },
  ],
  choices: [
    { id: '6597df11-5f2d-4c54-9c73-4c9426bf54bd', label: 'Перейти в архив' },
    { id: '2dca17e7-718e-4efb-81e4-fd657b09f6f7', label: 'Осмотреть мостик' },
    { id: '639480ec-35de-4666-bd36-bdfcaa3bebce', label: 'Подождать 5 минут' },
  ],
})

export const previewHistory = [
  {
    title: 'Начало расследования',
    time: 'Минута 00',
    text: 'После сбоя в отчёте экспедиции пропала телеметрия. До передачи вахты нужно выяснить, что случилось с записью.',
  },
  {
    title: 'Проверка лаборатории',
    time: 'Минута 03',
    text: 'Сана проверяет буфер передачи. Марк сверяет диагностический журнал.',
  },
  {
    title: 'Допуск в архив',
    time: 'Минута 06',
    text: 'Лада разрешила войти в архив.',
  },
]

export const previewTick = 6
export const previewAssignments = [
  { person: 'Сана', task: 'Проверить буфер', dueTick: 8 },
  { person: 'Марк', task: 'Сверить журнал', dueTick: 11 },
]
