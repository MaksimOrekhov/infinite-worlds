import { type CampaignDefinition } from '../src/game/campaign-definition.ts'

export const knows = (key: string) => ({
  kind: 'knows' as const,
  key,
  tick: null,
})
export const marked = (key: string) => ({
  kind: 'marked' as const,
  key,
  tick: null,
})
export const clockAt = (tick: number) => ({
  kind: 'tick' as const,
  key: null,
  tick,
})

type WitnessStep = CampaignDefinition['witnesses'][number]['steps'][number]
const step = (
  action: WitnessStep['action'],
  target: string,
  argument: WitnessStep['argument'] = null,
): WitnessStep => ({ action, target, argument, minutes: null })
const location = (key: string, name: string, publicDescription: string) => ({
  key,
  name,
  publicDescription,
  visible: true,
})
const fact = (key: string, disclosure: string, initiallyKnown = false) => ({
  key,
  statement: disclosure,
  disclosure,
  initiallyKnown,
})
const npc = (
  key: string,
  name: string,
  location: string,
  motive: string,
  knowledge: string[] = [],
) => ({
  key,
  name,
  location,
  visible: true,
  motive,
  knowledge,
  biography: 'Работает на берегу канала.',
  belief: 'Действовать нужно сообща.',
  fear: 'Подвести соседей.',
  voice: 'Говорит спокойно и точно.',
  demeanor: 'Внимательно прислушивается.',
})

const groundwork = [
  step('inspect', 'office'),
  step('ask', 'evacuation'),
  step('move', 'depot'),
  step('assign', 'bolts'),
  step('assign', 'capacity'),
  step('move', 'pier'),
  step('inspect', 'pier'),
  step('discoverClue', 'service-path'),
  step('talk', 'dry-stairs'),
  step('move', 'square'),
  step('inspect', 'square'),
]
const recovery = [
  step('move', 'station'),
  step('inspect', 'station'),
  step('talk', 'relay'),
]

export const sluice: CampaignDefinition = {
  version: 1,
  title: 'Вода под площадью',
  setting: 'Речной город',
  role: 'Вы координируете работу районной водной службы.',
  premise:
    'Канал поднялся за ночь. Район нужно защитить, прежде чем под мостом скроется последняя ступень.',
  rules: [
    'При закрытии шлюза бригада проверяет нагрузку и предупреждает соседей.',
  ],
  conflict: 'Закрыть шлюз проще, но тогда соседний сад останется без воды.',
  stakes:
    'Рабочие боятся за дома у площади. Садовники потеряют рассаду, если канал перекроют.',
  visualPassport: { schemaVersion: 1, presetId: 'neutral' },
  startingLocation: 'office',
  locations: [
    location('office', 'управа', 'По подоконнику стучит дождь.'),
    location('depot', 'депо', 'Инструменты сушатся на решётке.'),
    location('pier', 'пристань', 'Вода мутная, и доски под ногами дрожат.'),
    location('square', 'площадь', 'Над крошечными домами висят провода.'),
    location('station', 'станция', 'У пульта горит один сигнальный огонь.'),
  ],
  facts: [
    fact('ledger', 'В журнале отмечена старая ветвь водовода.'),
    fact('nuts', 'Дима проверил крепёж обходной трубы.'),
    fact('flow', 'Илья сверил максимальную нагрузку башни.'),
    fact('waterline', 'Вода пока ниже сервисной площадки.'),
    fact('path', 'Трубу можно открыть со стороны сухой лестницы.'),
    fact('stairs', 'На лестнице с востока целы все ступени.'),
    fact('volunteers', 'Соседи берут дежурство по двое.'),
    fact('map', 'На схеме питания отмечена отдельная цепь.'),
    fact('relay-ready', 'Диспетчер готов включить резервное питание.'),
    fact('rain', 'Дождь идёт уже вторые сутки.', true),
    fact('private-valve', 'Старинный клапан тайно забит монетами.'),
  ],
  mystery: null,
  npcs: [
    npc('mira', 'Мира', 'office', 'Успеть собрать бригаду.'),
    npc('dima', 'Дима', 'depot', 'Сохранить крепления в рабочем состоянии.'),
    npc('ilya', 'Илья', 'depot', 'Не превысить допустимую нагрузку.'),
    npc('lada', 'Лада', 'pier', 'Оставить сухой путь домой.', ['stairs']),
    npc('nika', 'Ника', 'square', 'Чтобы соседи делили нагрузку.'),
    npc('yan', 'Ян', 'station', 'Избежать отключения всего района.', [
      'relay-ready',
    ]),
  ],
  relationships: [
    {
      from: 'mira',
      to: 'nika',
      trust: -12,
      reason: 'Спорили об ответственности за прошлый ремонт.',
    },
    {
      from: 'nika',
      to: null,
      trust: 13,
      reason: 'Вместе сверяли инструкции в прошлом сезоне.',
    },
  ],
  markers: ['crew', 'crew-refused', 'warned', 'diverted', 'closed', 'listened'],
  routes: [
    { from: 'office', to: 'depot', requires: [knows('ledger')] },
    { from: 'depot', to: 'pier', requires: [] },
    { from: 'pier', to: 'square', requires: [knows('stairs')] },
    { from: 'square', to: 'station', requires: [knows('path')] },
  ],
  observations: [
    { location: 'office', fact: 'ledger' },
    { location: 'pier', fact: 'waterline' },
    { location: 'square', fact: 'volunteers' },
    { location: 'station', fact: 'map' },
  ],
  conversations: [
    {
      key: 'evacuation',
      npc: 'mira',
      label: 'Дома под мостом',
      situation:
        'Поговорите с Ладой у причала. Она знает подъём, по которому можно пройти пешком.',
      preferredArguments: ['request'],
      evidence: null,
      asks: null,
      counter: 'Сперва проверьте путь у воды.',
      terms: 'Сверить маршрут с бригадой.',
      accepts: 'Поговорите с Ладой до переключения.',
      refuses: 'Мне нужно предупредить бригаду.',
      successMark: 'listened',
      refusedMark: null,
      breachMark: null,
      promiseMinutes: null,
      followThrough: null,
      availableWhen: [],
    },
    {
      key: 'brigade',
      npc: 'nika',
      label: 'Дежурство на площади',
      situation: 'Ника согласна помочь, если никто не останется один на посту.',
      preferredArguments: ['sharedInterest', 'evidence'],
      evidence: 'volunteers',
      asks: null,
      counter: 'Вывесите инструкцию, тогда мы увидим, кто за что отвечает.',
      terms: 'Разместить инструкцию на площади.',
      accepts: 'Добро. Соседи разделят дежурства.',
      refuses:
        'Готовность важнее красивых слов. Мне нужны напарники на каждой смене.',
      successMark: 'crew',
      refusedMark: 'crew-refused',
      breachMark: null,
      promiseMinutes: null,
      followThrough: null,
      availableWhen: [],
    },
  ],
  opportunities: [
    {
      key: 'warn',
      location: 'square',
      label: 'Разместить инструкцию',
      settles: 'warned',
      requires: [marked('crew')],
    },
    {
      key: 'divert',
      location: 'station',
      label: 'Запустить обходной водовод',
      settles: 'diverted',
      requires: [marked('warned'), knows('map'), knows('relay-ready')],
    },
    {
      key: 'close',
      location: 'station',
      label: 'Закрыть шлюз',
      settles: 'closed',
      requires: [knows('map'), knows('relay-ready')],
    },
  ],
  threads: [
    {
      key: 'homes',
      title: 'Дома у воды',
      resolvesWith: 'warned',
      consequences: 'Ника с соседями предупредила жителей у моста.',
    },
    {
      key: 'garden',
      title: 'Снабжение сада',
      resolvesWith: 'diverted',
      consequences: 'Сад получил воду. Дима и Илья остались следить за трубой.',
    },
  ],
  endings: [
    {
      key: 'diverted',
      kind: 'success',
      title: 'Вода пошла в обход',
      consequence: 'Район защищён, а рассаду удалось сохранить.',
      conditions: [marked('diverted')],
    },
    {
      key: 'closed',
      kind: 'partial',
      title: 'Ворота закрыты',
      consequence: 'Район защищён. Садовники готовят посадки заново.',
      conditions: [marked('closed')],
    },
  ],
  witnesses: [
    {
      ending: 'diverted',
      steps: [
        ...groundwork,
        step('persuade', 'brigade', 'sharedInterest'),
        step('decide', 'warn'),
        ...recovery,
        step('decide', 'divert'),
      ],
    },
    {
      ending: 'closed',
      steps: [...groundwork, ...recovery, step('decide', 'close')],
    },
  ],
  mechanics: {
    tasks: [
      {
        key: 'bolts',
        npc: 'dima',
        location: 'depot',
        label: 'Проверить крепёж',
        fact: 'nuts',
        minutes: 3,
        requires: [knows('ledger')],
      },
      {
        key: 'capacity',
        npc: 'ilya',
        location: 'depot',
        label: 'Сверить нагрузку',
        fact: 'flow',
        minutes: 5,
        requires: [knows('ledger')],
      },
    ],
    leads: [
      {
        key: 'service-path',
        location: 'pier',
        label: 'Сервисный ход',
        fact: 'path',
        requires: [knows('nuts'), knows('flow'), knows('waterline')],
      },
    ],
    topics: [
      {
        key: 'dry-stairs',
        npc: 'lada',
        label: 'Восточная лестница',
        fact: 'stairs',
        reply: 'Справа можно подняться пешком.',
        requires: [],
      },
      {
        key: 'relay',
        npc: 'yan',
        label: 'Резервное питание',
        fact: 'relay-ready',
        reply: 'Я у пульта. Как решите, сразу включу.',
        requires: [knows('map')],
      },
    ],
    effects: [
      {
        key: 'mira-moves',
        npc: 'mira',
        from: 'office',
        to: 'pier',
        label: 'Выход Миры к причалу',
        afterInspection: 'ledger',
        delay: 12,
        shift: 5,
        director: true,
        requires: [],
      },
    ],
    arguments: [
      {
        key: 'shared-roster',
        conversation: 'brigade',
        kind: 'sharedInterest',
        label: 'Парные дежурства по списку соседей',
        requires: [knows('volunteers')],
      },
      {
        key: 'dry-homes',
        conversation: 'brigade',
        kind: 'sharedInterest',
        label: 'Район уже предупреждён',
        requires: [marked('warned')],
      },
      {
        key: 'roster-proof',
        conversation: 'brigade',
        kind: 'evidence',
        label: 'Записи о напарниках',
        requires: [knows('volunteers')],
      },
    ],
    fulfillment: [],
    witnessTargets: [
      { witness: 0, step: groundwork.length, basis: 'shared-roster' },
    ],
  },
}
