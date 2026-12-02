import { type Command } from './action-plan.ts'
import { type CampaignDefinition } from './campaign-definition.ts'
import { campaignEntity } from './compiled-campaign.ts'

export function witnessCommand(
  id: string,
  definition: CampaignDefinition,
  index: number,
  step: number,
): Command {
  const move = definition.witnesses[index].steps[step]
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
      const topic = definition.conversations.find(({ key }) => key === target)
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
  return command
}
