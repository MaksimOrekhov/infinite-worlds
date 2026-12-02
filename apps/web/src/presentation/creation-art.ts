import type { CampaignBrief } from '@infinite-worlds/contracts'

export type CreationArt =
  'neutral' | 'sci-fi' | 'psychological-horror' | 'runes'

type PresetFields = Pick<
  CampaignBrief,
  'setting' | 'genre' | 'theme' | 'atmosphere' | 'role'
>

export const creationPresets = [
  {
    art: 'neutral',
    fields: {
      setting: 'Ремонтная мастерская',
      genre: 'Бытовая драма',
      theme: 'Доверие и ответственность',
      atmosphere: 'Тепло и напряжённо',
      role: 'Координатор мастерской',
    },
  },
  {
    art: 'sci-fi',
    fields: {
      setting: 'Мобильная обсерватория',
      genre: 'Научная фантастика',
      theme: 'Полевое исследование',
      atmosphere: 'Открытие и тишина',
      role: 'Наблюдатель экспедиции',
    },
  },
  {
    art: 'neutral',
    fields: {
      setting: 'Артель в городе каналов',
      genre: 'Политическая драма',
      theme: 'Будущее общей пристани',
      atmosphere: 'Сдержанно и остро',
      role: 'Представитель артели',
    },
  },
  {
    art: 'neutral',
    fields: {
      setting: 'Станция на горном перевале',
      genre: 'Приключение',
      theme: 'Неожиданная договорённость',
      atmosphere: 'Светло и тревожно',
      role: 'Проводник группы',
    },
  },
  {
    art: 'psychological-horror',
    fields: {
      setting: 'Закрытый санаторий',
      genre: 'Психологический хоррор',
      theme: 'Память и сомнение',
      atmosphere: 'Медленная тревога',
      role: 'Ночная смотрительница',
    },
  },
  {
    art: 'runes',
    fields: {
      setting: 'Город у спящих ворот',
      genre: 'Фэнтези',
      theme: 'Цена обещания',
      atmosphere: 'Мистика и предвкушение',
      role: 'Хранитель ключей',
    },
  },
] as const satisfies readonly { art: CreationArt; fields: PresetFields }[]

export const featuredPresets = [
  creationPresets[0],
  creationPresets[1],
  creationPresets[4],
  creationPresets[5],
] as const

// Decoration follows the player's brief only. The server chooses the actual
// passport, and none of these identifiers are submitted with the brief.
export function creationArt(brief: CampaignBrief): CreationArt {
  for (const value of [
    brief.genre,
    brief.atmosphere,
    brief.setting,
    brief.theme,
  ]) {
    if (/хоррор|ужас|санаторий|horror|haunted/iu.test(value))
      return 'psychological-horror'
    if (
      /фантастик|обсерватор|космическ|звездол[её]т|sci[ -]?fi|science fiction|spacecraft/iu.test(
        value,
      )
    )
      return 'sci-fi'
    if (/фэнтези|мистик|магич|спящих ворот|fantasy|sorcery|runic/iu.test(value))
      return 'runes'
  }
  return 'neutral'
}
