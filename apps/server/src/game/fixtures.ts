import { type ScenarioKey } from '@infinite-worlds/contracts'
import { type CampaignSeed } from '../storage/contracts.ts'
import { type LegacyScenario, stableId } from './model.ts'

function definitions(
  key: ScenarioKey,
  places: readonly (readonly [string, string])[],
  actors: readonly (readonly [string, string, string, boolean])[],
  truths: Readonly<Record<string, string>>,
) {
  const id = (name: string) => stableId(key, name)
  const locations: CampaignSeed['locations'] = places.map(([name, label]) => ({
    id: id(name),
    name: label,
    description: label,
    knownToPlayer: name !== 'hidden',
  }))
  const npcs: CampaignSeed['npcs'] = actors.map(
    ([name, label, place, knownToPlayer]) => ({
      id: id(name),
      name: label,
      locationId: id(place),
      knownToPlayer,
      status: 'active',
      profile: {
        biography: 'Сотрудник экспедиции или учреждения',
        motivation: 'Установить, что произошло',
      },
    }),
  )
  const facts = Object.entries(truths).map(([name, statement]) => ({
    id: id(name),
    statement,
  }))
  return { id, locations, npcs, facts }
}

const shipFacts = {
  access: 'Лада разрешила войти в архив.',
  archiveLead: 'На полке архива видна отмеченная запись.',
  labLead: 'В лаборатории найден след переноса телеметрии.',
  buffer: 'Сана подтвердила, что передача завершилась до сбоя.',
  log: 'Марк обнаружил отметку штатного переноса в диагностическом журнале.',
  truth:
    'Телеметрия перенесена в закрытый архив по аварийному регламенту. Запись сохранилась.',
  secret: 'Внутренний маркер закрытого отсека',
}
const ship = definitions(
  'southern-range',
  [
    ['hall', 'кают-компания'],
    ['bridge', 'мостик'],
    ['lab', 'лаборатория'],
    ['relay', 'отсек связи'],
    ['archive', 'архив'],
    ['hidden', 'закрытый отсек'],
  ],
  [
    ['captain', 'Лада', 'bridge', true],
    ['engineer', 'Марк', 'lab', true],
    ['tech', 'Сана', 'lab', true],
    ['researcher', 'Вера', 'lab', false],
    ['archivist', 'Мирон', 'archive', false],
  ],
  shipFacts,
)
const s = ship.id

export const southernRange: LegacyScenario = {
  introduction:
    'Вы дежурный следователь на исследовательском корабле «Южный створ». После сбоя в отчёте экспедиции пропала телеметрия. До передачи вахты нужно выяснить, что случилось с записью.',
  seed: {
    settings: {
      title: 'Южный створ',
      setting: 'Исследовательский корабль',
      language: 'ru',
      scenario: { key: 'southern-range', version: 1 },
    },
    visualPassport: { schemaVersion: 1, presetId: 'sci-fi' },
    playerLocationId: s('hall'),
    startingGameTick: 0,
    locations: ship.locations,
    npcs: ship.npcs,
    facts: ship.facts,
    storyBible: {
      schemaVersion: 1,
      mysteryFactId: s('truth'),
      backdropFactIds: [s('secret')],
      planningNotes:
        'Закрытый протокол. Раскрывать результат только после проверки улики.',
    },
    npcKnowledge: [{ npcId: s('captain'), factId: s('access') }],
    playerKnowledge: [],
    relationships: [],
  },
  routes: [
    { from: s('hall'), to: s('bridge') },
    { from: s('hall'), to: s('lab') },
    { from: s('lab'), to: s('relay') },
    { from: s('bridge'), to: s('archive'), requires: s('access') },
  ],
  inspections: [
    { locationId: s('archive'), factId: s('archiveLead') },
    {
      locationId: s('lab'),
      factId: s('labLead'),
      deferred: 'technician-relocation',
    },
  ],
  topics: [
    {
      id: s('permission-topic'),
      npcId: s('captain'),
      label: 'допуск',
      factId: s('access'),
      reply: 'Я разрешаю осмотреть архив. Начните с отмеченной записи.',
    },
  ],
  leads: [
    {
      id: s('archive-proof'),
      locationId: s('archive'),
      label: 'архивная запись',
      requires: [s('archiveLead')],
      factId: s('truth'),
    },
    {
      id: s('lab-proof'),
      locationId: s('lab'),
      label: 'сводка проверок',
      requires: [s('buffer'), s('log')],
      factId: s('truth'),
    },
  ],
  tasks: [
    {
      id: s('buffer-task'),
      npcId: s('tech'),
      label: 'проверить буфер',
      minutes: 3,
      origin: s('lab'),
      factId: s('buffer'),
    },
    {
      id: s('log-task'),
      npcId: s('engineer'),
      label: 'сверить журнал',
      minutes: 6,
      origin: s('lab'),
      factId: s('log'),
    },
  ],
  effects: [
    {
      key: 'technician-relocation',
      delay: 5,
      type: 'relocate',
      npcId: s('tech'),
      from: s('lab'),
      to: s('relay'),
    },
  ],
  disclosures: Object.fromEntries(
    Object.entries(shipFacts)
      .filter(([key]) => key !== 'secret')
      .map(([key, text]) => [s(key), text]),
  ),
}

const archiveFacts = {
  lead: 'На столе лежит копия описи.',
  verification: 'Сверка показала совпадающий номер дела.',
  truth: 'Искомая опись подшита к делу о передаче фонда.',
}
const archive = definitions(
  'municipal-archive',
  [
    ['office', 'приёмная'],
    ['reading', 'читальный зал'],
    ['store', 'хранилище'],
  ],
  [
    ['clerk', 'Ирина', 'reading', true],
    ['keeper', 'Павел', 'store', false],
  ],
  archiveFacts,
)
const a = archive.id

export const municipalArchive: LegacyScenario = {
  introduction:
    'Вы сотрудник муниципального архива. Посетитель запросил опись фонда, но в каталоге её нет на указанном месте. Найдите опись, чтобы выдать дело по запросу.',
  seed: {
    settings: {
      title: 'Муниципальный архив',
      setting: 'Городской архив',
      language: 'ru',
      scenario: { key: 'municipal-archive', version: 1 },
    },
    visualPassport: { schemaVersion: 1, presetId: 'neutral' },
    playerLocationId: a('office'),
    startingGameTick: 0,
    locations: archive.locations,
    npcs: archive.npcs,
    facts: archive.facts,
    storyBible: {
      schemaVersion: 1,
      mysteryFactId: a('truth'),
      backdropFactIds: [],
      planningNotes: 'Проверить копию с архивным номером.',
    },
    npcKnowledge: [],
    playerKnowledge: [],
    relationships: [],
  },
  routes: [
    { from: a('office'), to: a('reading') },
    { from: a('reading'), to: a('store') },
  ],
  inspections: [{ locationId: a('reading'), factId: a('lead') }],
  topics: [],
  leads: [
    {
      id: a('proof'),
      locationId: a('reading'),
      label: 'копия описи',
      requires: [a('lead')],
      factId: a('truth'),
    },
  ],
  tasks: [
    {
      id: a('verify'),
      npcId: a('clerk'),
      label: 'сверить номер',
      minutes: 2,
      origin: a('reading'),
      factId: a('verification'),
    },
  ],
  effects: [],
  disclosures: Object.fromEntries(
    Object.entries(archiveFacts).map(([key, text]) => [a(key), text]),
  ),
}

const scenarios = {
  'southern-range': southernRange,
  'municipal-archive': municipalArchive,
}

export function findScenario(
  key: string,
  version: number,
): LegacyScenario | undefined {
  if (
    version === 1 &&
    (key === 'southern-range' || key === 'municipal-archive')
  ) {
    return scenarios[key]
  }
}
