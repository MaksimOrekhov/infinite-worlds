import {
  checkDefinitionReferences,
  type CampaignDefinition,
} from './campaign-definition.ts'
import {
  campaignEntity,
  compileCampaign,
  meetsConditions,
} from './compiled-campaign.ts'
import { type Command } from './action-plan.ts'
import { initialWorld, stableId } from './model.ts'
import { resolveTurn } from './resolve-turn.ts'

export function validatePlayableCampaign(
  id: string,
  definition: CampaignDefinition,
  language: string,
) {
  checkDefinitionReferences(definition)
  const scenario = compileCampaign(id, definition, language)
  const seed = {
    ...scenario.seed,
    id,
    scene: { title: definition.title, blocks: [], choices: [] },
  }
  const initial = initialWorld(seed, true)
  if (
    definition.endings.some(({ conditions }) =>
      meetsConditions(initial, conditions),
    )
  )
    throw new Error('An ending already applies at creation')

  const reached = new Set<string>()
  const decided = new Set<string>()
  for (const [index, witness] of definition.witnesses.entries()) {
    let world = initial
    for (const [step, move] of witness.steps.entries()) {
      if (world.narrative?.ending)
        throw new Error('Witness continues after the ending')
      const { action, target, argument } = move
      let command: Command
      if (action === 'wait') {
        if (move.minutes === null) throw new Error('Missing wait duration')
        command = { type: 'wait', minutes: move.minutes }
      } else {
        if (target === null) throw new Error('Missing witness target')
        if (action === 'move')
          command = {
            type: 'move',
            destinationId: campaignEntity(id, 'location', target),
          }
        else if (action === 'inspect')
          command = {
            type: 'inspect',
            locationId: campaignEntity(id, 'location', target),
          }
        else if (action === 'decide')
          command = {
            type: 'decide',
            opportunityId: campaignEntity(id, 'opportunity', target),
          }
        else if (action === 'discoverClue') {
          command = { type: action, leadId: campaignEntity(id, 'lead', target) }
        } else if (action === 'assign' || action === 'talk') {
          const item = (
            action === 'assign'
              ? definition.mechanics?.tasks
              : definition.mechanics?.topics
          )?.find(({ key }) => key === target)
          if (!item) throw new Error('Unknown witness task or topic')
          const npcId = campaignEntity(id, 'npc', item.npc)
          command =
            action === 'assign'
              ? {
                  type: action,
                  npcId,
                  taskId: campaignEntity(id, 'task', target),
                }
              : {
                  type: action,
                  npcId,
                  topicId: campaignEntity(id, 'topic', target),
                }
        } else {
          const topic = definition.conversations.find(
            ({ key }) => key === target,
          )
          if (!topic) throw new Error('Unknown witness topic')
          const refs = {
            npcId: campaignEntity(id, 'npc', topic.npc),
            topicId: campaignEntity(id, 'conversation', target),
          }
          if (action === 'offer' || action === 'persuade') {
            if (!argument) throw new Error('Missing witness argument')
            const basisKey = definition.mechanics?.witnessTargets.find(
              ({ witness, step: selected }) =>
                witness === index && selected === step,
            )?.basis
            const basis = definition.mechanics?.arguments.find(
              ({ key }) => key === basisKey,
            )
            const evidence = definition.mechanics
              ? basis?.requires.find(({ kind }) => kind === 'knows')?.key
              : topic.evidence
            command = {
              type: action,
              ...refs,
              argument,
              evidenceId:
                argument === 'evidence' && evidence
                  ? campaignEntity(id, 'fact', evidence)
                  : null,
              ...(basisKey && {
                basisId: campaignEntity(id, 'argument', basisKey),
              }),
            }
          } else command = { type: action, ...refs }
        }
      }
      const result = resolveTurn(
        world,
        scenario,
        { steps: [{ command, requires: [] }] },
        stableId(id, `witness/${index}/${step}`),
      )
      if (action === 'decide' && result.steps[0] === 'success' && target)
        decided.add(target)
      world = result.world
    }
    if (world.narrative?.ending !== witness.ending)
      throw new Error('Witness did not reach its declared ending')
    reached.add(witness.ending)
  }
  if (reached.size !== definition.endings.length)
    throw new Error('Every ending needs a verified witness')
  if (definition.opportunities.some(({ key }) => !decided.has(key)))
    throw new Error(
      'Every irreversible choice needs a witness reaching an ending',
    )
  return scenario
}
