import { type CampaignDefinition } from '../src/game/campaign-definition.ts'

export const workshop: CampaignDefinition = {
  version: 1,
  title: 'Вторая смена',
  setting: 'Ремонтная мастерская в жилом районе',
  role: 'Вы отвечаете за расписание мастерской.',
  premise:
    'На двери мастерской висит пустой график. К вечеру Вера должна отдать его жильцам.',
  rules: ['Вечерняя смена возможна с согласия владельца.'],
  conflict:
    'Вера хочет сохранить мастерскую, но не может одна вести две смены.',
  stakes:
    'Без вечерних часов несколько жильцов потеряют доступ к инструментам.',
  visualPassport: { schemaVersion: 1, presetId: 'neutral' },
  startingLocation: 'yard',
  locations: [
    {
      key: 'yard',
      name: 'двор',
      publicDescription: 'Во дворе пахнет мокрым деревом.',
      visible: true,
    },
    {
      key: 'shop',
      name: 'мастерская',
      publicDescription: 'У окна лежит новый график.',
      visible: true,
    },
  ],
  facts: [
    {
      key: 'schedule',
      statement: 'Жильцы готовы самостоятельно вести вечерние смены.',
      disclosure: 'В графике жильцы записались на вечерние смены.',
      initiallyKnown: true,
    },
    {
      key: 'letter',
      statement: 'Вера собирается отказаться от соседнего помещения.',
      disclosure: 'Вера решила оставить только основную мастерскую.',
      initiallyKnown: false,
    },
  ],
  mystery: null,
  npcs: [
    {
      key: 'vera',
      name: 'Вера',
      location: 'yard',
      visible: true,
      biography: 'Вера ремонтирует мебель и ведёт мастерскую.',
      motive: 'Сохранить пространство без перегрузки.',
      belief:
        'Договорённость работает, когда у каждой смены есть ответственный.',
      fear: 'Остаться одной на вечерних сменах.',
      voice: 'Говорит коротко и по делу.',
      demeanor: 'Устала, но готова выслушать.',
      knowledge: ['schedule', 'letter'],
    },
  ],
  markers: ['accord', 'tension', 'kept', 'broken', 'withdrawn'],
  routes: [{ from: 'yard', to: 'shop', requires: [] }],
  observations: [],
  conversations: [
    {
      key: 'hours',
      npc: 'vera',
      label: 'Вечерние смены',
      situation: 'Вера сомневается, что сможет вести мастерскую и вечером.',
      preferredArguments: ['evidence', 'sharedInterest'],
      evidence: 'schedule',
      asks: null,
      counter:
        'Если вы возьмёте на себя публикацию графика, я согласна попробовать.',
      terms: 'Опубликовать график в мастерской.',
      accepts: 'Давайте оставим вечерние смены.',
      refuses: 'Мне нужно понять, кто отвечает за смены.',
      successMark: 'accord',
      refusedMark: 'tension',
      breachMark: 'broken',
      promiseMinutes: 12,
      followThrough: 'kept',
      availableWhen: [],
    },
  ],
  threads: [
    {
      key: 'hours',
      title: 'График мастерской',
      resolvesWith: 'kept',
      consequences: 'Смена закреплена за жильцами.',
    },
  ],
  opportunities: [
    {
      key: 'publish',
      location: 'shop',
      label: 'Опубликовать график',
      settles: 'kept',
      requires: [{ kind: 'marked', key: 'accord', tick: null }],
    },
    {
      key: 'withdraw',
      location: 'yard',
      label: 'Отказаться от вечерних смен',
      settles: 'withdrawn',
      requires: [],
    },
  ],
  endings: [
    {
      key: 'share',
      kind: 'success',
      title: 'Мастерская открыта',
      consequence: 'Жильцы получили вечерние часы.',
      conditions: [{ kind: 'marked', key: 'kept', tick: null }],
    },
    {
      key: 'daytime',
      kind: 'partial',
      title: 'Дневной график',
      consequence: 'Мастерская осталась открыта только днём.',
      conditions: [{ kind: 'marked', key: 'withdrawn', tick: null }],
    },
    {
      key: 'break',
      kind: 'failure',
      title: 'Договор сорван',
      consequence: 'График не опубликован. Вера отменила вечерние смены.',
      conditions: [{ kind: 'marked', key: 'broken', tick: null }],
    },
  ],
  witnesses: [
    {
      ending: 'share',
      steps: [
        {
          action: 'persuade',
          target: 'hours',
          argument: 'evidence',
          minutes: null,
        },
        { action: 'move', target: 'shop', argument: null, minutes: null },
        { action: 'decide', target: 'publish', argument: null, minutes: null },
      ],
    },
    {
      ending: 'daytime',
      steps: [
        { action: 'decide', target: 'withdraw', argument: null, minutes: null },
      ],
    },
    {
      ending: 'break',
      steps: [
        {
          action: 'offer',
          target: 'hours',
          argument: 'assurance',
          minutes: null,
        },
        { action: 'accept', target: 'hours', argument: null, minutes: null },
        { action: 'wait', target: null, argument: null, minutes: 15 },
      ],
    },
  ],
}
