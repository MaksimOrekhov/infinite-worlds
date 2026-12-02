import {
  checkDefinitionReferences,
  type CampaignDefinition,
} from './campaign-definition.ts'
import { compileCampaign, meetsConditions } from './compiled-campaign.ts'
import { witnessCommand } from './campaign-witness.ts'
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
      const { action, target } = move
      const command = witnessCommand(id, definition, index, step)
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
