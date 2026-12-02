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
          required: outcome.visibility === 'required',
          templates: [{ id: stableId(outcome.id, 'standard'), text: wording }],
          reference,
        },
      ]
    }),
  }
}

export function providerNarrationInput(plan: NarrationPlan): NarrationInput {
  return {
    outcomes: plan.outcomes.map(({ id, required, templates }) => ({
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

  function assemble(includeOptional: boolean) {
    const blocks: SceneDraft['blocks'] = []
    for (const { id, required, templates, reference } of input.outcomes) {
      if (!required && !includeOptional) continue
      const line =
        selections.get(id) ?? (required ? templates[0].text : undefined)
      if (!line) continue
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
    return blocks
  }

  const capacity = MAX_SCENE_BLOCKS - reservedBlocks
  const chosenBlocks = assemble(true)
  if (chosenBlocks.length <= capacity) return chosenBlocks
  const requiredBlocks = assemble(false)
  if (requiredBlocks.length > capacity) throw new GameError('turn_limit')
  return requiredBlocks
}

// Mechanically decisive lines keep the deterministic wording. Other
// descriptions and dialogue can use original text anchored to a public outcome.
const canonicalKinds = new Set([
  'blocked',
  'skipped',
  'assigned',
  'completed',
  'assignmentFailed',
  'clue',
  'resolved',
  'moved',
  'observed',
  'departed',
  'arrived',
  'npcDied',
])

export function creativeNarrationBlocks(
  plan: NarrationPlan,
  draft: { lines: { outcomeId: string; text: string }[] },
  reservedBlocks: number,
  hiddenPhrases: readonly string[] = [],
) {
  let index = -1
  const lines = draft.lines.flatMap(({ outcomeId, text }) => {
    const next = plan.outcomes.findIndex(({ id }) => id === outcomeId)
    if (next <= index) throw new GameError('invalid_provider_response')
    index = next
    const outcome = plan.outcomes[next]
    const reference = outcome.templates[0]
    const normalized = normalize(text)
    const unsafe =
      hiddenPhrases.some((phrase) => normalized.includes(normalize(phrase))) ||
      /[<>]|(?:https?:\/\/|www\.|javascript:|data:)|[\p{Cc}&&[^\n\t]]/iv.test(
        text,
      ) ||
      /(?:секретн(?:ая|ый|ое)|тайн(?:ая|ый|ое)|разгадк|убил|убит|погиб|воскрес|наш[её]л|обнаружил|получил|добыл|выдал|удалось|успешн|откры[лт]|заверш[ие]|провал|не выполн)/iu.test(
        text,
      )
    if (!canonicalKinds.has(outcome.kind) && !unsafe)
      outcome.templates = [{ ...reference, text }]
    if (unsafe && !outcome.required) return []
    return [{ outcomeId, templateId: reference.id }]
  })
  return narrationBlocks(plan, { lines }, reservedBlocks)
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
