import { z } from 'zod'
import { visualPassportSchema } from '@infinite-worlds/contracts'

const key = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u)
const label = z.string().trim().min(1).max(100)
const text = z.string().trim().min(1).max(600)
const condition = z.strictObject({
  kind: z.enum(['knows', 'at', 'marked', 'tick']),
  key: key.nullable(),
  tick: z.int().min(0).max(240).nullable(),
})

export const argumentKinds = [
  'evidence',
  'sharedInterest',
  'assurance',
  'threat',
  'request',
] as const
const argument = z.enum(argumentKinds)

export const campaignDefinitionSchema = z.strictObject({
  version: z.literal(1),
  title: label,
  setting: label,
  role: label,
  premise: text,
  rules: z.array(text).min(1).max(4),
  conflict: text,
  stakes: text,
  visualPassport: visualPassportSchema,
  startingLocation: key,
  locations: z
    .array(
      z.strictObject({
        key,
        name: label,
        publicDescription: text,
        visible: z.boolean(),
      }),
    )
    .min(2)
    .max(8),
  facts: z
    .array(
      z.strictObject({
        key,
        statement: text,
        disclosure: text,
        initiallyKnown: z.boolean(),
      }),
    )
    .max(16),
  mystery: key.nullable(),
  npcs: z
    .array(
      z.strictObject({
        key,
        name: label,
        location: key,
        visible: z.boolean(),
        biography: text,
        motive: text,
        belief: text,
        fear: text,
        voice: label,
        demeanor: label,
        knowledge: z.array(key).max(10),
      }),
    )
    .min(1)
    .max(6),
  relationships: z
    .array(
      z.strictObject({
        from: key,
        to: key,
        trust: z.int().min(-100).max(100),
        reason: text,
      }),
    )
    .max(12),
  markers: z.array(key).max(16),
  routes: z
    .array(
      z.strictObject({
        from: key,
        to: key,
        requires: z.array(condition).max(3),
      }),
    )
    .min(1)
    .max(14),
  observations: z.array(z.strictObject({ location: key, fact: key })).max(8),
  conversations: z
    .array(
      z.strictObject({
        key,
        npc: key,
        label,
        situation: text,
        preferredArguments: z.array(argument).min(1).max(3),
        evidence: key.nullable(),
        asks: key.nullable(),
        counter: text,
        terms: text,
        accepts: text,
        refuses: text,
        successMark: key,
        refusedMark: key.nullable(),
        breachMark: key.nullable(),
        promiseMinutes: z.int().min(2).max(60).nullable(),
        followThrough: key.nullable(),
        availableWhen: z.array(condition).max(3),
      }),
    )
    .min(1)
    .max(8),
  threads: z
    .array(
      z.strictObject({
        key,
        title: label,
        resolvesWith: key,
        consequences: text,
      }),
    )
    .min(1)
    .max(5),
  opportunities: z
    .array(
      z.strictObject({
        key,
        location: key,
        label,
        settles: key,
        requires: z.array(condition).max(3),
      }),
    )
    .max(8),
  endings: z
    .array(
      z.strictObject({
        key,
        kind: z.enum(['success', 'partial', 'failure']),
        title: label,
        consequence: text,
        conditions: z.array(condition).min(1).max(4),
      }),
    )
    .min(2)
    .max(4),
  witnesses: z
    .array(
      z.strictObject({
        ending: key,
        steps: z
          .array(
            z.strictObject({
              action: z.enum([
                'move',
                'inspect',
                'ask',
                'persuade',
                'offer',
                'accept',
                'decline',
                'decide',
                'wait',
              ]),
              target: key.nullable(),
              argument: argument.nullable(),
              minutes: z.int().min(1).max(60).nullable(),
            }),
          )
          .min(1)
          .max(30),
      }),
    )
    .min(2)
    .max(5),
})

export type CampaignDefinition = z.infer<typeof campaignDefinitionSchema>
export type ArgumentKind = (typeof argumentKinds)[number]

export type NarrativeState = {
  markers: Record<string, number>
  offers: Record<string, { eventSeq: number }>
  promises: Record<string, { eventSeq: number; dueTick: number }>
  ending: string | null
}

export function emptyNarrativeState(): NarrativeState {
  return { markers: {}, offers: {}, promises: {}, ending: null }
}

export const narrativeStateSchema = z.strictObject({
  markers: z.record(key, z.int().positive()),
  offers: z.record(key, z.strictObject({ eventSeq: z.int().positive() })),
  promises: z.record(
    key,
    z.strictObject({
      eventSeq: z.int().positive(),
      dueTick: z.int().nonnegative(),
    }),
  ),
  ending: key.nullable(),
})

// Definition references use scoped keys. The compiler allocates the public UUIDs.
export function checkDefinitionReferences(definition: CampaignDefinition) {
  function indexed(items: readonly string[]) {
    const set = new Set(items)
    if (set.size !== items.length) throw new Error('Duplicate definition key')
    return set
  }
  function has(keys: ReadonlySet<string>, value: string | null) {
    if (value !== null && !keys.has(value))
      throw new Error('Unknown definition reference')
  }
  const locations = indexed(definition.locations.map(({ key }) => key))
  const facts = indexed(definition.facts.map(({ key }) => key))
  const npcs = indexed(definition.npcs.map(({ key }) => key))
  const markers = indexed(definition.markers)
  indexed(definition.conversations.map(({ key }) => key))
  indexed(definition.threads.map(({ key }) => key))
  indexed(definition.opportunities.map(({ key }) => key))
  const endings = indexed(definition.endings.map(({ key }) => key))
  const conditions = [
    ...definition.routes.map(({ requires }) => requires),
    ...definition.opportunities.map(({ requires }) => requires),
    ...definition.conversations.map(({ availableWhen }) => availableWhen),
    ...definition.endings.map(({ conditions }) => conditions),
  ].flat()
  for (const predicate of conditions) {
    if (
      (predicate.kind === 'tick') !== (predicate.tick !== null) ||
      (predicate.kind === 'tick') !== (predicate.key === null)
    )
      throw new Error('Invalid condition fields')
    if (predicate.kind === 'knows') has(facts, predicate.key)
    if (predicate.kind === 'at') has(locations, predicate.key)
    if (predicate.kind === 'marked') has(markers, predicate.key)
  }
  has(locations, definition.startingLocation)
  if (
    !definition.locations.some(
      ({ key, visible }) => key === definition.startingLocation && visible,
    )
  )
    throw new Error('Starting location must be visible')
  has(facts, definition.mystery)
  if (
    definition.facts.some(
      ({ key, initiallyKnown }) => key === definition.mystery && initiallyKnown,
    )
  )
    throw new Error('Mystery cannot be known at start')
  for (const npc of definition.npcs) {
    has(locations, npc.location)
    for (const fact of indexed(npc.knowledge)) has(facts, fact)
  }
  indexed(definition.relationships.map(({ from, to }) => from + '/' + to))
  for (const { from, to } of definition.relationships) {
    has(npcs, from)
    has(npcs, to)
    if (from === to)
      throw new Error('NPC relationship must name two characters')
  }
  const routePairs = definition.routes.map(({ from, to }) =>
    [from, to].sort().join('/'),
  )
  indexed(routePairs)
  for (const route of definition.routes) {
    has(locations, route.from)
    has(locations, route.to)
    if (route.from === route.to)
      throw new Error('Route must connect different locations')
  }
  for (const observation of definition.observations) {
    has(locations, observation.location)
    has(facts, observation.fact)
  }
  for (const conversation of definition.conversations) {
    has(npcs, conversation.npc)
    has(facts, conversation.evidence)
    has(facts, conversation.asks)
    if (
      conversation.asks &&
      !definition.npcs
        .find(({ key }) => key === conversation.npc)
        ?.knowledge.includes(conversation.asks)
    )
      throw new Error('Speaker cannot disclose an unknown fact')
    for (const marker of [
      conversation.successMark,
      conversation.refusedMark,
      conversation.breachMark,
      conversation.followThrough,
    ])
      has(markers, marker)
    if (
      (conversation.promiseMinutes === null) !==
        (conversation.followThrough === null) ||
      (conversation.promiseMinutes === null) !==
        (conversation.breachMark === null)
    )
      throw new Error('Promise needs a deadline, fulfillment and breach')
  }
  for (const thread of definition.threads) has(markers, thread.resolvesWith)
  for (const opportunity of definition.opportunities) {
    has(locations, opportunity.location)
    has(markers, opportunity.settles)
  }
  for (const witness of definition.witnesses) has(endings, witness.ending)
  const normalize = (value: string) =>
    value.normalize('NFC').trim().toLowerCase()
  const hidden = [
    ...definition.facts
      .filter(({ initiallyKnown }) => !initiallyKnown)
      .flatMap(({ statement, disclosure }) => [statement, disclosure]),
    ...definition.npcs
      .filter(({ visible }) => !visible)
      .map(({ name }) => name),
    ...definition.locations
      .filter(({ visible }) => !visible)
      .map(({ name }) => name),
  ]
    .map(normalize)
    .filter((value) => value.length >= 3)
  const published = [
    definition.title,
    definition.role,
    definition.premise,
    ...definition.locations
      .filter(({ visible }) => visible)
      .flatMap(({ name, publicDescription }) => [name, publicDescription]),
    ...definition.npcs
      .filter(({ visible }) => visible)
      .flatMap(({ name, voice, demeanor }) => [name, voice, demeanor]),
    ...definition.conversations.flatMap(
      ({ label, situation, counter, terms, accepts, refuses }) => [
        label,
        situation,
        counter,
        terms,
        accepts,
        refuses,
      ],
    ),
    ...definition.opportunities.map(({ label }) => label),
    ...definition.threads.map(({ consequences }) => consequences),
    ...definition.endings.flatMap(({ title, consequence }) => [
      title,
      consequence,
    ]),
  ]
  if (
    published.some(
      (value) =>
        /[<>]|(?:https?:\/\/|javascript:|data:)/iu.test(value) ||
        hidden.some((secret) => normalize(value).includes(secret)),
    )
  )
    throw new Error('Public text contains a private phrase or markup')
}
