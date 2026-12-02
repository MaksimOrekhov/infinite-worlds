import { type CampaignDefinition } from './campaign-definition.ts'
import { stableId, type GameWorld, type Scenario } from './model.ts'

export function campaignEntity(
  campaignId: string,
  kind:
    | 'location'
    | 'fact'
    | 'npc'
    | 'conversation'
    | 'opportunity'
    | 'task'
    | 'lead'
    | 'topic'
    | 'argument',
  key: string,
) {
  return stableId(campaignId, kind + '/' + key)
}

export function compileCampaign(
  id: string,
  definition: CampaignDefinition,
  language: string,
): Scenario {
  const place = (key: string) => campaignEntity(id, 'location', key)
  const fact = (key: string) => campaignEntity(id, 'fact', key)
  const npc = (key: string) => campaignEntity(id, 'npc', key)
  return {
    generated: definition,
    introduction: definition.premise,
    seed: {
      settings: {
        title: definition.title,
        setting: definition.setting,
        language,
      },
      visualPassport: definition.visualPassport,
      startingGameTick: 0,
      playerLocationId: place(definition.startingLocation),
      locations: definition.locations.map((location) => ({
        id: place(location.key),
        name: location.name,
        description: location.publicDescription,
        knownToPlayer: location.visible,
      })),
      npcs: definition.npcs.map((person) => ({
        id: npc(person.key),
        name: person.name,
        locationId: place(person.location),
        status: 'active',
        knownToPlayer: person.visible,
        profile: { biography: person.biography, motivation: person.motive },
      })),
      facts: definition.facts.map(({ key, statement }) => ({
        id: fact(key),
        statement,
      })),
      playerKnowledge: definition.facts.flatMap(
        ({ key, disclosure, initiallyKnown }) =>
          initiallyKnown
            ? [{ factId: fact(key), disclosedText: disclosure }]
            : [],
      ),
      npcKnowledge: definition.npcs.flatMap(({ key, knowledge }) =>
        knowledge.map((known) => ({ npcId: npc(key), factId: fact(known) })),
      ),
      relationships: definition.relationships.map(({ from, to, trust }) => ({
        sourceNpcId: npc(from),
        targetNpcId: to === null ? null : npc(to),
        trust,
      })),
    },
    routes: definition.routes.map(({ from, to, requires }) => ({
      from: place(from),
      to: place(to),
      conditions: requires,
    })),
    inspections: definition.observations.map(({ location, fact: key }) => ({
      locationId: place(location),
      factId: fact(key),
    })),
    disclosures: Object.fromEntries(
      definition.facts.map(({ key, disclosure }) => [fact(key), disclosure]),
    ),
    tasks: (definition.mechanics?.tasks ?? []).map((item) => ({
      id: campaignEntity(id, 'task', item.key),
      npcId: npc(item.npc),
      label: item.label,
      minutes: item.minutes,
      origin: place(item.location),
      factId: fact(item.fact),
      conditions: item.requires,
    })),
    leads: (definition.mechanics?.leads ?? []).map((item) => ({
      id: campaignEntity(id, 'lead', item.key),
      label: item.label,
      locationId: place(item.location),
      factId: fact(item.fact),
      requires: [],
      conditions: item.requires,
    })),
    topics: (definition.mechanics?.topics ?? []).map((item) => ({
      id: campaignEntity(id, 'topic', item.key),
      npcId: npc(item.npc),
      label: item.label,
      factId: fact(item.fact),
      reply: item.reply,
      conditions: item.requires,
    })),
    effects: (definition.mechanics?.effects ?? []).map((item) => ({
      key: item.key,
      delay: item.delay,
      npcId: npc(item.npc),
      from: place(item.from),
      to: place(item.to),
      type: 'relocate',
    })),
  }
}

export function meetsConditions(
  world: GameWorld,
  conditions: CampaignDefinition['routes'][number]['requires'],
) {
  return conditions.every((condition) => {
    switch (condition.kind) {
      case 'tick':
        return (
          condition.tick !== null && world.campaign.gameTick >= condition.tick
        )
      case 'at':
        return (
          condition.key !== null &&
          world.campaign.playerLocationId ===
            campaignEntity(world.campaign.id, 'location', condition.key)
        )
      case 'knows':
        return (
          condition.key !== null &&
          world.playerKnowledge.some(
            ({ factId }) =>
              factId ===
              campaignEntity(world.campaign.id, 'fact', condition.key!),
          )
        )
      case 'marked':
        return (
          condition.key !== null &&
          Object.hasOwn(world.narrative?.markers ?? {}, condition.key)
        )
    }
  })
}
