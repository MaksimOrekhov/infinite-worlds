import {
  MAX_SCENE_BLOCKS,
  MAX_SCENE_TEXT_LENGTH,
} from '@infinite-worlds/contracts'
import { z } from 'zod'
import { actionPlanSchema, type Command } from './action-plan.ts'
import { GameError } from './game-error.ts'
import { stableId } from './model.ts'
import { type Outcome } from './resolve-turn.ts'
import { type VisibleTargets } from './rules.ts'
import { type SceneDraft } from '../storage/contracts.ts'

const intentResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('plan'), plan: actionPlanSchema }),
  z.strictObject({ kind: z.literal('unsupported') }),
])
const narrationDraft = z.strictObject({
  lines: z
    .array(z.strictObject({ outcomeId: z.uuid(), templateId: z.uuid() }))
    .max(12),
})

export type NarrationInput = {
  outcomes: {
    id: string
    required: boolean
    templates: { id: string; text: string }[]
  }[]
}
type BlockReference =
  { type: 'dialogue'; npcId: string } | { type: 'clue'; factId: string }
export type NarrationPlan = {
  outcomes: (NarrationInput['outcomes'][number] & {
    kind: Exclude<Outcome, { visibility: 'private' }>['kind']
    detail?: string
    reaction?: 'answer' | 'accept' | 'refuse' | 'counter'
    reference?: BlockReference
  })[]
}

export interface NarrativeProvider {
  interpret(
    input: { text: string; targets: VisibleTargets },
    signal: AbortSignal,
  ): Promise<unknown>
  narrate(input: NarrationInput, signal: AbortSignal): Promise<unknown>
}

export function parseIntent(result: unknown) {
  const validated = intentResult.safeParse(result)
  if (!validated.success) throw new GameError('invalid_provider_response')
  if (validated.data.kind === 'unsupported')
    throw new GameError('action_rejected')
  return validated.data.plan
}

export function narrationInput(outcomes: readonly Outcome[]): NarrationPlan {
  return {
    outcomes: outcomes.flatMap((outcome) => {
      if (outcome.visibility === 'private') return []
      const detail = outcome.detail ?? ''
      const wording = {
        blocked: 'Действие сейчас недоступно.',
        inspected: 'Вы осмотрели место.',
        moved: `Вы прибыли в локацию «${detail}».`,
        dialogue: detail,
        clue: `Улика: ${detail}`,
        resolved: 'Главная загадка расследования раскрыта.',
        waited: 'Прошло время.',
        assigned: `Поручение принято: ${detail}.`,
        completed: `Поручение завершено: ${detail}.`,
        assignmentFailed: `Поручение не выполнено: ${detail}.`,
        observed: `Вы замечаете персонажа «${detail}».`,
        departed: `Персонаж «${detail}» покидает локацию.`,
        arrived: `Персонаж «${detail}» прибывает в локацию.`,
        npcDied: `Вы наблюдаете гибель персонажа «${detail}».`,
        description: detail,
        epilogue: detail,
        closingImage: detail,
        skipped: 'Зависимое действие пропущено.',
      }[outcome.kind]
      let reference: BlockReference | undefined
      if (outcome.kind === 'dialogue')
        reference = { type: 'dialogue', npcId: outcome.npcId }
      if (outcome.kind === 'clue')
        reference = { type: 'clue', factId: outcome.factId }
      return [
        {
          id: outcome.id,
          kind: outcome.kind,
          detail: outcome.detail,
          required: outcome.visibility === 'required',
          templates: [{ id: stableId(outcome.id, 'standard'), text: wording }],
          reference,
          ...('reaction' in outcome && { reaction: outcome.reaction }),
        },
      ]
    }),
  }
}

export function providerNarrationInput(plan: NarrationPlan): NarrationInput {
  return {
    outcomes: plan.outcomes
      .filter(({ kind }) => kind !== 'closingImage')
      .map(({ id, required, templates }) => ({
        id,
        required,
        templates: structuredClone(templates),
      })),
  }
}

export function narrationBlocks(
  input: NarrationPlan,
  result: unknown,
  reservedBlocks = 0,
): SceneDraft['blocks'] {
  const parsed = narrationDraft.safeParse(result)
  if (!parsed.success) throw new GameError('invalid_provider_response')
  const selections = new Map<string, string>()
  let lastIndex = -1
  for (const line of parsed.data.lines) {
    const index = input.outcomes.findIndex(({ id }) => id === line.outcomeId)
    if (index <= lastIndex) throw new GameError('invalid_provider_response')
    const template = input.outcomes[index].templates.find(
      ({ id }) => id === line.templateId,
    )
    if (!template) throw new GameError('invalid_provider_response')
    selections.set(line.outcomeId, template.text)
    lastIndex = index
  }

  return assembleNarration(input, selections, reservedBlocks).blocks
}

function assembleNarration(
  input: NarrationPlan,
  selections: ReadonlyMap<string, string>,
  reservedBlocks: number,
) {
  function assemble(includeOptional: boolean) {
    const blocks: SceneDraft['blocks'] = []
    const rendered = new Set<string>()
    const fallback = new Set<string>()
    for (const { id, required, templates, reference } of input.outcomes) {
      if (!required && !includeOptional) continue
      const selected = selections.get(id)
      const line = selected ?? (required ? templates[0].text : undefined)
      if (!line) continue
      rendered.add(id)
      if (!selected) fallback.add(id)
      if (reference?.type === 'clue') {
        blocks.push(reference)
        continue
      }
      if (line.length > MAX_SCENE_TEXT_LENGTH) throw new GameError('turn_limit')
      if (reference?.type === 'dialogue') {
        blocks.push({ ...reference, text: line })
        continue
      }
      const previous = blocks.at(-1)
      if (
        previous?.type === 'description' &&
        previous.text.length + line.length + 1 <= MAX_SCENE_TEXT_LENGTH
      ) {
        previous.text += '\n' + line
      } else {
        blocks.push({ type: 'description', text: line })
      }
    }
    return { blocks, rendered, fallback }
  }

  const capacity = MAX_SCENE_BLOCKS - reservedBlocks
  const chosen = assemble(true)
  if (chosen.blocks.length <= capacity) return chosen
  const required = assemble(false)
  if (required.blocks.length > capacity) throw new GameError('turn_limit')
  return required
}

type NarrationOutcome = NarrationPlan['outcomes'][number]
export type CreativeDraft = { lines: { outcomeId: string; text: string }[] }

const failureKinds = new Set(['blocked', 'skipped', 'assignmentFailed'])
const entityKinds = new Set([
  'moved',
  'observed',
  'departed',
  'arrived',
  'npcDied',
])
const negativeOutcome =
  /не (?:удал|смог|получ|поддал|стал|откр|выполн|заверш|принял|пош[её]л|продвин)|нельзя|безуспеш|отказ|неудач|невозмож|недоступ|пропущ|пропуст|преград|заперт|провал/iu
const successClaim =
  /удал(?:ось|ся|ась)|успешн|получил|добыл|выдал|откры[лт]|заверш[ие]|выполнил|вош[её]л|добрал|разгад|обнаружил/giu
const sensoryImage =
  /(?:слыш|тиши|звук|шорох|запах|пах|свет|блеск|тень|стекл|дожд|ветер|сумер|темнот|капл|холод|тепл)|\b(?:sound|hush|quiet|silence|rustle|scent|smell|light|shadow|glass|rain|wind|dusk|dark|drops|cold|warmth)\b/iu

function bearsAnchor(text: string, detail?: string) {
  const anchors = normalize(detail ?? '').match(/\p{L}{4,}/gu) ?? []
  if (!anchors.length) {
    const short = normalize(detail ?? '').match(/\p{L}{3}/u)?.[0]
    return Boolean(short && text.includes(short))
  }
  return anchors.some((word) =>
    text.includes(word.slice(0, Math.max(3, word.length - 2))),
  )
}

function assertsSuccess(text: string) {
  return [...text.matchAll(successClaim)].some(({ index }) => {
    const before = text.slice(0, index)
    return !/(?:^|[^\p{L}])не\s+(?:\p{L}+\s+)?$/u.test(before)
  })
}

function usableLine(
  outcome: NarrationOutcome,
  text: string,
  hiddenPhrases: readonly string[],
) {
  // The actual clue is projected from the player's knowledge by the server.
  if (
    outcome.kind === 'epilogue' ||
    outcome.reference?.type === 'clue' ||
    /[<>]|(?:https?:\/\/|www\.|javascript:|data:)|[\p{Cc}&&[^\n\t]]/iv.test(
      text,
    )
  )
    return false
  const normalized = normalize(text)
  if (hiddenPhrases.some((phrase) => normalized.includes(phrase))) return false

  const { kind, detail } = outcome
  if (kind === 'closingImage')
    return (
      normalized !== normalize(detail ?? '') &&
      text.length <= 420 &&
      !negativeOutcome.test(text) &&
      !assertsSuccess(normalized) &&
      !/\b(?:success|failed|died|killed|escaped|promised|returned|saved|arrived|won|lost|because|therefore)\b|(?:затоп|разруш|взорва|погиб|умер|сбеж|обещ|спас|побед|поэтому|в итоге)/iu.test(
        text,
      ) &&
      sensoryImage.test(text) &&
      text
        .split(/[.!?…]+/u)
        .filter((part) => part.trim())
        .every((part) => sensoryImage.test(part))
    )
  if (
    (outcome.reaction === 'refuse' || outcome.reaction === 'counter') &&
    assertsSuccess(normalized)
  )
    return false
  // Check visible contradictions for the specific outcome. These are conservative
  // checks for obvious claims, not a proof of the truth of arbitrary prose.
  if (
    kind !== 'npcDied' &&
    /(?:убил|убит|погиб|воскрес|был м[её]ртв)/iu.test(text)
  )
    return false
  if (
    /(?<!\p{L})(?:получил[аи]?|добыл[аи]?|подобрал[аи]?)(?!\p{L})[^.!?]{0,40}(?:предмет|оружи|артефакт|ключ|пропуск)/iu.test(
      text,
    )
  )
    return false
  if (
    kind !== 'resolved' &&
    /(?:тайна|загадка)\s+(?:наконец\s+|уже\s+)?раскрыта|раскрыл[аи]?\s+(?:тайну|загадку)|разгадал[аи]?\s+(?:тайну|загадку)/iu.test(
      text,
    )
  )
    return false
  if (failureKinds.has(kind))
    return (
      negativeOutcome.test(text) &&
      !assertsSuccess(normalized) &&
      (kind !== 'assignmentFailed' ||
        !detail ||
        bearsAnchor(normalized, detail))
    )
  if (entityKinds.has(kind))
    return bearsAnchor(normalized, detail) && !negativeOutcome.test(text)
  if (kind === 'assigned')
    return (
      bearsAnchor(normalized, detail) &&
      /принял|соглас|взял|приступ|отправил|поручи/iu.test(text) &&
      !negativeOutcome.test(text)
    )
  if (kind === 'completed')
    return (
      bearsAnchor(normalized, detail) &&
      /заверш|закончи|выполн|готов|удал|результат|сверил|проверил/iu.test(
        text,
      ) &&
      !negativeOutcome.test(text)
    )
  if (kind === 'resolved')
    return (
      /разгад|ответ|тайн|загад|кусоч|ясн|встал[оиа]? на (?:свои )?места/iu.test(
        text,
      ) && !negativeOutcome.test(text)
    )
  return true
}

export function creativeNarration(
  plan: NarrationPlan,
  draft: CreativeDraft,
  reservedBlocks: number,
  hiddenPhrases: readonly string[] = [],
) {
  const hidden = hiddenPhrases.map(normalize).filter(Boolean)
  const selections = new Map<string, string>()
  let index = -1
  for (const { outcomeId, text } of draft.lines) {
    const next = plan.outcomes.findIndex(({ id }) => id === outcomeId)
    if (next <= index) throw new GameError('invalid_provider_response')
    index = next
    if (usableLine(plan.outcomes[next], text, hidden))
      selections.set(outcomeId, text)
  }

  const { blocks, rendered, fallback } = assembleNarration(
    plan,
    selections,
    reservedBlocks,
  )
  let accepted = 0
  let replaced = 0
  for (const { outcomeId } of draft.lines) {
    if (fallback.has(outcomeId)) replaced++
    else if (rendered.has(outcomeId)) accepted++
  }
  const required = plan.outcomes.filter(({ required }) => required).length
  return {
    blocks,
    stats: {
      accepted,
      rejected: draft.lines.length - accepted - replaced,
      replaced,
      fallback: fallback.size,
      required,
      fallbackRate: required ? fallback.size / required : 0,
    },
  }
}

export function creativeNarrationBlocks(
  plan: NarrationPlan,
  draft: CreativeDraft,
  reservedBlocks: number,
  hiddenPhrases?: readonly string[],
) {
  return creativeNarration(plan, draft, reservedBlocks, hiddenPhrases).blocks
}

function normalize(text: string) {
  return text.normalize('NFC').trim().toLowerCase()
}

function parseCommand(
  text: string,
  targets: VisibleTargets,
): Command | undefined {
  const [verb, ...tail] = text.trim().split(/\s+/u)
  const argument = tail.join(' ')
  switch (verb) {
    case 'осмотри':
    case 'перейди': {
      const place = targets.locations.find(
        ({ name }) => normalize(name) === argument,
      )
      if (!place) return
      return verb === 'осмотри'
        ? { type: 'inspect', locationId: place.id }
        : { type: 'move', destinationId: place.id }
    }
    case 'поговори': {
      const [person, subject] = argument.split(/\s+о\s+/u)
      const npc = targets.npcs.find(({ name }) => normalize(name) === person)
      const topic = targets.topics.find(
        ({ npcId, label }) => npcId === npc?.id && normalize(label) === subject,
      )
      if (npc && topic)
        return { type: 'talk', npcId: npc.id, topicId: topic.id }
      break
    }
    case 'поручи': {
      const [person, job] = argument.split(/\s*:\s*/u)
      const npc = targets.npcs.find(({ name }) => normalize(name) === person)
      const task = targets.tasks.find(
        ({ npcId, label }) => npcId === npc?.id && normalize(label) === job,
      )
      if (npc && task) return { type: 'assign', npcId: npc.id, taskId: task.id }
      break
    }
    case 'параллельно': {
      const orders = argument
        .split(/\s+и\s+/u)
        .map((part) => parseCommand(part, targets))
      if (orders.every((item) => item?.type === 'assign'))
        return { type: 'parallelAssign', orders }
      break
    }
    case 'проверь': {
      const lead = targets.leads.find(
        ({ label }) => normalize(label) === argument,
      )
      if (lead) return { type: 'discoverClue', leadId: lead.id }
      break
    }
    case 'подожди':
      if (/^[1-9][0-9]?$/u.test(argument))
        return { type: 'wait', minutes: Number(argument) }
      break
  }
}

export const mockNarrative: NarrativeProvider = {
  async interpret({ text, targets }, signal) {
    signal.throwIfAborted()
    const steps = normalize(text)
      .split(/\s+затем\s+/u)
      .map((part, index) => {
        const conditional = part.startsWith('если получилось ')
        const command = parseCommand(
          conditional ? part.slice('если получилось '.length) : part,
          targets,
        )
        return { command, requires: conditional ? [index - 1] : [] }
      })
    const plan = actionPlanSchema.safeParse({ steps })
    return plan.success
      ? { kind: 'plan', plan: plan.data }
      : { kind: 'unsupported' }
  },
  async narrate({ outcomes }, signal) {
    signal.throwIfAborted()
    return {
      lines: outcomes.slice(0, 12).map(({ id, templates }) => ({
        outcomeId: id,
        templateId: templates[0].id,
      })),
    }
  },
}
