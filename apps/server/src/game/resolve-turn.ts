import {
  actionPlanSchema,
  type ActionPlan,
  type Assign,
  type Command,
} from './action-plan.ts'
import { GameError } from './game-error.ts'
import {
  type Assignment,
  type GameWorld,
  type Scenario,
  type ScheduledEvent,
  stableId,
} from './model.ts'
import {
  campaignConversation,
  canMakePromise,
  conflictResolved,
  fulfillsPromise,
  mayExecute,
  validateTargets,
} from './rules.ts'
import { campaignEntity, meetsConditions } from './compiled-campaign.ts'
import { emptyNarrativeState } from './campaign-definition.ts'
import {
  hasEndingAfterEvent,
  permitsFutureEvent,
  type FutureEventProposal,
} from './future-events.ts'
import { type TurnCommit, type WorldChange } from '../storage/contracts.ts'

type StepResult = 'success' | 'failure' | 'partial' | 'skipped'
type OutcomeKind =
  | 'blocked'
  | 'inspected'
  | 'moved'
  | 'resolved'
  | 'waited'
  | 'assigned'
  | 'completed'
  | 'assignmentFailed'
  | 'observed'
  | 'departed'
  | 'arrived'
  | 'npcDied'
  | 'description'
  | 'epilogue'
  | 'closingImage'
  | 'skipped'
type Presented = { visibility: 'required' | 'optional' } & (
  | { kind: OutcomeKind; detail?: string }
  | {
      kind: 'dialogue'
      detail: string
      npcId: string
      reaction?: 'answer' | 'accept' | 'refuse' | 'counter'
    }
  | { kind: 'clue'; detail: string; factId: string }
)
export type Outcome =
  (Presented & { id: string }) | { id: string; visibility: 'private' }

const duration = {
  inspect: 3,
  talk: 2,
  move: 2,
  assign: 1,
  discoverClue: 1,
  ask: 2,
  persuade: 2,
  offer: 2,
  accept: 1,
  decline: 1,
  decide: 1,
}
const maxTurnMinutes = 120
const maxTurnEvents = 64

export function resolveTurn(
  snapshot: GameWorld,
  scenario: Scenario,
  input: ActionPlan,
  turnId: string,
  advice?: { proposal: FutureEventProposal; cause: number },
) {
  const validated = actionPlanSchema.safeParse(input)
  if (!validated.success) throw new GameError('invalid_provider_response')
  const plan = validated.data
  validateTargets(plan, snapshot, scenario)
  if (conflictResolved(snapshot, scenario))
    throw new GameError('action_rejected')

  const world = structuredClone(snapshot)
  if (scenario.generated) world.narrative ??= emptyNarrativeState()
  const startTick = world.campaign.gameTick
  const events: TurnCommit['events'] = []
  const changes: WorldChange[] = []
  const outcomes: Outcome[] = []
  const steps: StepResult[] = []

  function record(
    type: string,
    payload: TurnCommit['events'][number]['payload'],
    causeEventSeq: number | null,
    outcome?: Presented,
  ) {
    if (events.length >= maxTurnEvents) throw new GameError('turn_limit')
    const seq = world.lastEventSeq + 1
    world.lastEventSeq = seq
    events.push({
      type,
      payload,
      causeEventSeq,
      gameTick: world.campaign.gameTick,
    })
    const id = stableId(turnId, seq)
    outcomes.push(outcome ? { id, ...outcome } : { id, visibility: 'private' })
    return seq
  }

  function disclose(factId: string, cause: number) {
    if (world.playerKnowledge.some((fact) => fact.factId === factId)) return
    const text = scenario.disclosures[factId]
    if (!text || !world.facts.some(({ id }) => id === factId))
      throw new GameError('unsupported_campaign')
    const seq = record('fact.disclosed', { factId }, cause, {
      visibility: 'required',
      kind: 'clue',
      detail: text,
      factId,
    })
    world.playerKnowledge.push({
      factId,
      disclosedText: text,
      learnedEventSeq: seq,
    })
    changes.push({
      type: 'player.learnFact',
      factId,
      disclosedText: text,
      eventSeq: seq,
    })
    if (factId === scenario.seed.storyBible?.mysteryFactId) {
      record('conflict.resolved', { factId }, seq, {
        visibility: 'required',
        kind: 'resolved',
      })
    }
  }

  function observeHere(cause: number) {
    const here = world.campaign.playerLocationId
    const candidates = world.npcs
      .filter(
        (npc) =>
          npc.locationId === here &&
          npc.status === 'active' &&
          !npc.knownToPlayer,
      )
      .sort((a, b) => compareIds(a.id, b.id))
    for (const npc of candidates) {
      npc.knownToPlayer = true
      changes.push({ type: 'npc.reveal', npcId: npc.id })
      record('npc.observed', { npcId: npc.id }, cause, {
        visibility: 'optional',
        kind: 'observed',
        detail: npc.name,
      })
    }
  }

  function settleAssignment(
    assignment: Assignment,
    forcedFailureCause?: number,
  ) {
    const task = scenario.tasks.find(
      (candidate) =>
        candidate.id === assignment.taskKey &&
        candidate.npcId === assignment.npcId,
    )
    const npc = world.npcs.find(({ id }) => id === assignment.npcId)
    const succeeded =
      forcedFailureCause === undefined &&
      !!task &&
      npc?.status === 'active' &&
      npc.locationId === task.origin
    assignment.status = succeeded ? 'completed' : 'failed'
    const result = record(
      `assignment.${assignment.status}`,
      { assignmentId: assignment.id },
      forcedFailureCause ?? assignment.originEventSeq,
      assignment.taskKey
        ? {
            visibility: 'required',
            kind: succeeded ? 'completed' : 'assignmentFailed',
            detail: assignment.summary,
          }
        : undefined,
    )
    assignment.resolvedEventSeq = result
    changes.push({
      type: 'assignment.resolve',
      id: assignment.id,
      status: assignment.status,
      resolvedEventSeq: result,
    })
    if (succeeded) {
      if (
        !world.npcKnowledge.some(
          ({ npcId, factId }) =>
            npcId === assignment.npcId && factId === task.factId,
        )
      ) {
        world.npcKnowledge.push({
          npcId: assignment.npcId,
          factId: task.factId,
          learnedEventSeq: result,
        })
        changes.push({
          type: 'npc.learnFact',
          npcId: assignment.npcId,
          factId: task.factId,
          eventSeq: result,
        })
      }
      disclose(task.factId, result)
    }
  }

  function resolveScheduled(item: ScheduledEvent) {
    const effect = scenario.effects.find(({ key }) => key === item.effectKey)
    if (!effect) throw new GameError('unsupported_campaign')
    const npc = world.npcs.find(({ id }) => id === effect.npcId)
    const applies = npc?.status === 'active' && npc.locationId === effect.from
    const here = world.campaign.playerLocationId
    const arrival = effect.type === 'relocate' && here === effect.to
    const observed =
      applies && npc.knownToPlayer && (here === npc.locationId || arrival)
    const seq = record(
      applies ? `scheduled.${effect.type}` : 'scheduled.skipped',
      { scheduledId: item.id, npcId: effect.npcId },
      item.originEventSeq,
      observed
        ? {
            visibility: 'required',
            kind:
              effect.type === 'death'
                ? 'npcDied'
                : arrival
                  ? 'arrived'
                  : 'departed',
            detail: npc.name,
          }
        : undefined,
    )
    item.resolvedEventSeq = seq
    changes.push({
      type: 'schedule.resolve',
      id: item.id,
      resolvedEventSeq: seq,
    })
    if (!applies) return
    if (effect.type === 'relocate') {
      npc.locationId = effect.to
      changes.push({ type: 'npc.move', npcId: npc.id, locationId: effect.to })
      observeHere(seq)
    } else {
      npc.status = 'dead'
      changes.push({ type: 'npc.setStatus', npcId: npc.id, status: 'dead' })
      for (const active of world.assignments
        .filter(({ npcId, status }) => npcId === npc.id && status === 'active')
        .sort((a, b) => compareIds(a.id, b.id))) {
        settleAssignment(active, seq)
      }
    }
  }

  function plannedSchedule(
    effectKey: string,
    delay: number,
    originEventSeq: number,
  ): ScheduledEvent {
    return {
      id: stableId(turnId, `schedule:${originEventSeq}`),
      effectKey,
      dueTick: world.campaign.gameTick + delay,
      originEventSeq,
      resolvedEventSeq: null,
    }
  }

  function createSchedule(item: ScheduledEvent, cause: number) {
    const { id, effectKey, dueTick, originEventSeq } = item
    record('scheduled.created', { scheduledId: id, dueTick }, cause)
    world.scheduledEvents.push(item)
    changes.push({
      type: 'schedule.create',
      id,
      effectKey,
      dueTick,
      originEventSeq,
    })
  }

  function schedule(effectKey: string, delay: number, cause: number) {
    createSchedule(
      plannedSchedule(effectKey, delay, world.lastEventSeq + 1),
      cause,
    )
  }

  function applyAdvice() {
    if (
      !advice ||
      !world.narrative ||
      advice.cause > snapshot.lastEventSeq ||
      !permitsFutureEvent(world, scenario, advice.proposal)
    )
      return false
    const { proposal, cause } = advice
    const seq = world.lastEventSeq + 1
    const previous = world.scheduledEvents.find(
      ({ effectKey }) => effectKey === proposal.effect,
    )
    const effect = scenario.effects.find(({ key }) => key === proposal.effect)!
    let planned: ScheduledEvent
    if (proposal.action === 'reschedule') {
      if (!previous) return false
      planned = { ...previous, dueTick: previous.dueTick + proposal.shift }
    } else {
      planned = plannedSchedule(effect.key, effect.delay, seq + 1)
    }
    const directed = { ...world.narrative.directed, [effect.key]: seq }
    const projected = {
      ...world,
      lastEventSeq: proposal.action === 'schedule' ? seq + 1 : seq,
      narrative: { ...world.narrative, directed },
      scheduledEvents: [
        ...world.scheduledEvents.filter(({ id }) => id !== planned.id),
        planned,
      ],
    }
    if (
      !hasEndingAfterEvent(
        projected,
        scenario,
        planned.dueTick,
        (state, input, key) =>
          resolveTurn(
            state,
            scenario,
            input,
            stableId(turnId, 'director-check/' + key),
          ).world,
      )
    )
      return false

    record('director.' + proposal.action, proposal, cause)
    world.narrative.directed = directed
    if (!previous) {
      createSchedule(planned, seq)
    } else {
      changes.push({
        type: 'schedule.reschedule',
        id: planned.id,
        previousTick: previous.dueTick,
        dueTick: planned.dueTick,
        eventSeq: seq,
      })
      previous.dueTick = planned.dueTick
    }
    return true
  }

  function mark(key: string | null, cause: number) {
    if (!key || !world.narrative || Object.hasOwn(world.narrative.markers, key))
      return
    world.narrative.markers[key] = cause
    for (const thread of scenario.generated?.threads ?? []) {
      if (thread.resolvesWith === key)
        record('thread.completed', { thread: thread.key }, cause)
    }
  }

  function adjustTrust(npcId: string, delta: number, cause: number) {
    const relationships = (world.relationships ??= [])
    const existing = relationships.find(
      ({ sourceNpcId, targetNpcId }) =>
        sourceNpcId === npcId && targetNpcId === null,
    )
    const trust = Math.min(100, Math.max(-100, (existing?.trust ?? 0) + delta))
    if (trust === (existing?.trust ?? 0)) return
    record('relationship.changed', { npcId, trust }, cause)
    if (existing) existing.trust = trust
    else relationships.push({ sourceNpcId: npcId, targetNpcId: null, trust })
    changes.push({
      type: 'relationship.setTrust',
      sourceNpcId: npcId,
      targetNpcId: null,
      trust,
    })
  }

  function expirePromises() {
    const state = world.narrative
    if (!state || !scenario.generated) return
    for (const [key, promise] of Object.entries(state.promises)) {
      if (promise.dueTick > world.campaign.gameTick) continue
      const topic = scenario.generated.conversations.find(
        (item) => item.key === key,
      )
      if (!topic) throw new GameError('unsupported_campaign')
      const seq = record(
        'promise.broken',
        { topic: topic.key },
        promise.eventSeq,
        {
          visibility: 'required',
          kind: 'description',
          detail: 'Срок договорённости истёк. ' + topic.terms,
        },
      )
      mark(topic.breachMark, seq)
      adjustTrust(campaignEntity(world.campaign.id, 'npc', topic.npc), -12, seq)
      delete state.promises[topic.key]
      const commitments = (state.commitments ??= {})
      commitments[topic.key] = {
        eventSeq: promise.eventSeq,
        status: 'broken',
        resolvedSeq: seq,
      }
    }
  }

  function advance(minutes: number) {
    const until = world.campaign.gameTick + minutes
    if (!Number.isSafeInteger(until) || until - startTick > maxTurnMinutes)
      throw new GameError('turn_limit')
    while (true) {
      const due = [
        ...world.scheduledEvents
          .filter(
            (item) => item.resolvedEventSeq === null && item.dueTick <= until,
          )
          .map((item) => ({ priority: 0 as const, item })),
        ...world.assignments
          .filter((item) => item.status === 'active' && item.dueTick <= until)
          .map((item) => ({ priority: 1 as const, item })),
      ].sort(
        (a, b) =>
          a.item.dueTick - b.item.dueTick ||
          a.priority - b.priority ||
          compareIds(a.item.id, b.item.id),
      )
      const promiseTick = Math.min(
        Infinity,
        ...Object.values(world.narrative?.promises ?? {}).map(
          ({ dueTick }) => dueTick,
        ),
      )
      const now = world.campaign.gameTick
      const endingTick = Math.min(
        Infinity,
        ...(scenario.generated?.endings.flatMap(({ conditions }) =>
          conditions.flatMap(({ tick }) =>
            tick !== null && tick > now ? [tick] : [],
          ),
        ) ?? []),
      )
      const boundary = Math.min(
        until,
        due[0]?.item.dueTick ?? Infinity,
        promiseTick,
        endingTick,
      )
      world.campaign.gameTick = Math.max(now, boundary)
      // Resolve the entire boundary before evaluating outcomes. An action
      // completes only if the boundary leaves the campaign active.
      for (const { priority, item } of due) {
        if (item.dueTick > world.campaign.gameTick) break
        if (priority === 0) resolveScheduled(item)
        else if (item.status === 'active') settleAssignment(item)
      }
      expirePromises()
      if (finish() || boundary === until) return
    }
  }

  function finish() {
    const definition = scenario.generated
    const state = world.narrative
    if (!definition || !state) return false
    if (state.ending) return true
    const ending = definition.endings.find(({ conditions }) =>
      meetsConditions(world, conditions),
    )
    if (!ending) return false
    state.ending = ending.key
    const cause = Math.max(
      0,
      ...ending.conditions.map(({ kind, key }) => {
        if (kind === 'marked' && key) return state.markers[key] ?? 0
        if (kind === 'knows' && key) {
          const factId = campaignEntity(world.campaign.id, 'fact', key)
          return (
            world.playerKnowledge.find((fact) => fact.factId === factId)
              ?.learnedEventSeq ?? 0
          )
        }
        return 0
      }),
    )
    for (const [topic, active] of Object.entries(state.promises)) {
      const closed = record('promise.closed', { topic }, active.eventSeq)
      const commitments = (state.commitments ??= {})
      commitments[topic] = {
        eventSeq: active.eventSeq,
        status: 'closed',
        resolvedSeq: closed,
      }
      delete state.promises[topic]
    }
    state.offers = {}
    const closedThreads = definition.threads.filter(({ resolvesWith }) =>
      Object.hasOwn(state.markers, resolvesWith),
    )
    for (const thread of definition.threads) {
      if (!Object.hasOwn(state.markers, thread.resolvesWith))
        record(
          'thread.closed',
          { thread: thread.key, ending: ending.kind },
          cause || null,
        )
    }
    const english = scenario.seed.settings.language === 'en'
    const wording = english
      ? {
          epilogue: 'Epilogue. ',
          decisions: 'Decisions: ',
          kept: 'promise kept',
          broken: 'promise broken',
          accepted: 'agreement reached',
          closed: 'remaining commitment closed',
          openThread: 'Unresolved at the ending: ',
        }
      : {
          epilogue: 'Эпилог. ',
          decisions: 'Решения: ',
          kept: 'обещание выполнено',
          broken: 'обещание нарушено',
          accepted: 'договорённость принята',
          closed: 'оставшееся обязательство закрыто',
          openThread: 'К финалу осталось открытым: ',
        }
    const settled = definition.conversations.flatMap((topic) => {
      const status = state.commitments?.[topic.key]?.status
      const stateOfPromise =
        status === 'agreed'
          ? wording.accepted
          : status && status !== 'pending'
            ? wording[status]
            : undefined
      if (!stateOfPromise) return []
      const id = campaignEntity(world.campaign.id, 'npc', topic.npc)
      const actor = world.npcs.find((npc) => npc.id === id && npc.knownToPlayer)
      return actor ? [`${actor.name} — ${topic.label}: ${stateOfPromise}.`] : []
    })
    const decisions = definition.opportunities
      .filter(({ key }) => Object.hasOwn(state.decisions ?? {}, key))
      .map(({ label }) => label)
    const closure = [
      wording.epilogue + ending.title + '. ' + ending.consequence,
      ...closedThreads.map(({ consequences }) => consequences),
      ...definition.threads
        .filter(
          ({ resolvesWith }) => !Object.hasOwn(state.markers, resolvesWith),
        )
        .map(({ title }) => wording.openThread + title + '.'),
      ...(decisions.length
        ? [wording.decisions + decisions.join(', ') + '.']
        : []),
      ...settled,
    ]
    record('epilogue.image', {}, cause || null, {
      visibility: 'optional',
      kind: 'closingImage',
      detail:
        'A final sensory impression of the present place. No new events or consequences.',
    })
    record(
      'campaign.ended',
      { ending: ending.key, kind: ending.kind },
      cause || null,
      {
        visibility: 'required',
        kind: 'epilogue',
        detail: closure.join(' '),
      },
    )
    return true
  }

  function blocked(command: Command) {
    record('action.blocked', { command: command.type }, null, {
      visibility: 'required',
      kind: 'blocked',
    })
    return 'failure' as const
  }

  function assign(order: Assign) {
    const task = scenario.tasks.find(({ id }) => id === order.taskId)
    if (!task) throw new GameError('unsupported_campaign')
    const id = stableId(turnId, `assignment:${world.lastEventSeq + 1}`)
    const originEventSeq = record(
      'assignment.issued',
      { assignmentId: id },
      null,
      {
        visibility: 'required',
        kind: 'assigned',
        detail: task.label,
      },
    )
    const assignment: Assignment = {
      id,
      npcId: order.npcId,
      summary: task.label,
      taskKey: task.id,
      status: 'active',
      dueTick: world.campaign.gameTick + task.minutes,
      originEventSeq,
      resolvedEventSeq: null,
    }
    world.assignments.push(assignment)
    changes.push({
      type: 'assignment.create',
      id,
      npcId: assignment.npcId,
      summary: assignment.summary,
      taskKey: task.id,
      dueTick: assignment.dueTick,
      originEventSeq,
    })
  }

  function execute(command: Command): StepResult {
    if (command.type === 'parallelAssign') {
      const eligible = new Set(
        command.orders.filter((order) => mayExecute(order, world, scenario)),
      )
      if (eligible.size > 0) advance(duration.assign)
      if (world.narrative?.ending) return 'skipped'
      let accepted = 0
      for (const order of command.orders) {
        if (eligible.has(order) && mayExecute(order, world, scenario)) {
          assign(order)
          accepted++
        } else blocked(order)
      }
      return accepted === 0
        ? 'failure'
        : accepted === command.orders.length
          ? 'success'
          : 'partial'
    }
    if (!mayExecute(command, world, scenario)) return blocked(command)
    advance(command.type === 'wait' ? command.minutes : duration[command.type])
    if (world.narrative?.ending) return 'skipped'
    if (!mayExecute(command, world, scenario)) return blocked(command)

    switch (command.type) {
      case 'move': {
        world.campaign.playerLocationId = command.destinationId
        changes.push({ type: 'player.move', locationId: command.destinationId })
        const place = world.locations.find(
          ({ id }) => id === command.destinationId,
        )!
        const seq = record('player.moved', { locationId: place.id }, null, {
          visibility: 'required',
          kind: 'moved',
          detail: place.name,
        })
        observeHere(seq)
        break
      }
      case 'inspect': {
        const seq = record(
          'location.inspected',
          { locationId: command.locationId },
          null,
          { visibility: 'required', kind: 'inspected' },
        )
        observeHere(seq)
        const entry = scenario.inspections.find(
          ({ locationId }) => locationId === command.locationId,
        )
        if (
          entry &&
          !world.playerKnowledge.some(({ factId }) => factId === entry.factId)
        ) {
          disclose(entry.factId, seq)
          if (entry.deferred) {
            const effect = scenario.effects.find(
              ({ key }) => key === entry.deferred,
            )
            if (!effect || effect.delay <= 0)
              throw new GameError('unsupported_campaign')
            schedule(effect.key, effect.delay, seq)
          }
          for (const effect of scenario.generated?.mechanics?.effects ?? []) {
            if (
              effect.afterInspection &&
              campaignEntity(
                world.campaign.id,
                'fact',
                effect.afterInspection,
              ) === entry.factId &&
              meetsConditions(world, effect.requires)
            ) {
              const actor = world.npcs.find(
                ({ id }) =>
                  id === campaignEntity(world.campaign.id, 'npc', effect.npc),
              )
              if (
                actor?.status === 'active' &&
                actor.locationId ===
                  campaignEntity(world.campaign.id, 'location', effect.from)
              )
                schedule(effect.key, effect.delay, seq)
            }
          }
        }
        break
      }
      case 'talk': {
        const topic = scenario.topics.find(({ id }) => id === command.topicId)!
        const seq = record(
          'dialogue.held',
          { npcId: command.npcId, topicId: topic.id },
          null,
          {
            visibility: 'required',
            kind: 'dialogue',
            detail: topic.reply,
            npcId: command.npcId,
          },
        )
        disclose(topic.factId, seq)
        break
      }
      case 'discoverClue': {
        const lead = scenario.leads.find(({ id }) => id === command.leadId)!
        const seq = record('lead.examined', { leadId: lead.id }, null, {
          visibility: 'required',
          kind: 'inspected',
        })
        disclose(lead.factId, seq)
        break
      }
      case 'assign':
        assign(command)
        break
      case 'wait':
        record('player.waited', { minutes: command.minutes }, null, {
          visibility: 'optional',
          kind: 'waited',
        })
        break
      case 'ask':
      case 'persuade':
      case 'offer':
      case 'accept':
      case 'decline': {
        const state = world.narrative!
        const topic = campaignConversation(world, scenario, command.topicId)!
        const npcId = command.npcId
        const speak = (
          reaction: 'answer' | 'accept' | 'refuse' | 'counter',
          detail: string,
          cause: number | null = null,
        ) =>
          record(
            'conversation.' + reaction,
            {
              topic: topic.key,
              npcId,
              action: command.type,
              ...('argument' in command
                ? {
                    argument: command.argument,
                    evidence: command.evidenceId,
                    basis: command.basisId ?? null,
                  }
                : {}),
            },
            cause,
            {
              visibility: 'required',
              kind: 'dialogue',
              detail,
              npcId,
              reaction,
            },
          )
        if (command.type === 'ask') {
          const seq = speak('answer', topic.situation)
          if (topic.asks) {
            const factId = campaignEntity(world.campaign.id, 'fact', topic.asks)
            if (
              world.npcKnowledge.some(
                (known) => known.npcId === npcId && known.factId === factId,
              )
            )
              disclose(factId, seq)
          }
          break
        }
        if (command.type === 'accept' || command.type === 'decline') {
          const offered = state.offers[topic.key]
          delete state.offers[topic.key]
          if (command.type === 'decline') {
            mark(
              topic.refusedMark,
              speak(
                'refuse',
                'Вы отклонили предложение. ' + topic.refuses,
                offered.eventSeq,
              ),
            )
            return 'failure'
          }
          if (!canMakePromise(world, scenario, topic)) {
            const seq = speak('refuse', topic.refuses, offered.eventSeq)
            mark(topic.refusedMark, seq)
            return 'failure'
          }
          const seq = speak(
            'accept',
            topic.accepts + ' ' + topic.terms,
            offered.eventSeq,
          )
          mark(topic.successMark, seq)
          const commitments = (state.commitments ??= {})
          commitments[topic.key] = {
            eventSeq: seq,
            status: topic.promiseMinutes === null ? 'agreed' : 'pending',
            resolvedSeq: null,
          }
          if (topic.promiseMinutes !== null)
            state.promises[topic.key] = {
              eventSeq: seq,
              dueTick: world.campaign.gameTick + topic.promiseMinutes,
            }
          adjustTrust(npcId, 5, seq)
          break
        }
        const trust =
          world.relationships?.find(
            ({ sourceNpcId, targetNpcId }) =>
              sourceNpcId === npcId && targetNpcId === null,
          )?.trust ?? 0
        const definition = scenario.generated!
        const basis = definition.mechanics?.arguments.find(
          ({ key, conversation, kind }) =>
            conversation === topic.key &&
            kind === command.argument &&
            campaignEntity(world.campaign.id, 'argument', key) ===
              command.basisId,
        )
        const validBasis = basis && meetsConditions(world, basis.requires)
        const validEvidence =
          command.argument !== 'evidence' ||
          (definition.mechanics
            ? validBasis &&
              basis.requires.some(
                ({ kind, key }) =>
                  kind === 'knows' &&
                  key !== null &&
                  campaignEntity(world.campaign.id, 'fact', key) ===
                    command.evidenceId,
              )
            : topic.evidence !== null &&
              command.evidenceId ===
                campaignEntity(world.campaign.id, 'fact', topic.evidence))
        const unsupported =
          !validEvidence ||
          (definition.mechanics &&
            ['sharedInterest', 'assurance'].includes(command.argument) &&
            !validBasis)
        if (
          command.argument === 'threat' ||
          trust < -20 ||
          unsupported ||
          (command.argument === 'assurance' &&
            !canMakePromise(world, scenario, topic))
        ) {
          const seq = speak('refuse', topic.refuses)
          mark(topic.refusedMark, seq)
          const threats = (state.threats ??= {})
          if (
            command.argument === 'threat' &&
            !Object.hasOwn(threats, topic.key)
          ) {
            threats[topic.key] = seq
            adjustTrust(npcId, -8, seq)
          }
          return 'failure'
        }
        if (
          command.type === 'persuade' &&
          command.argument !== 'assurance' &&
          (!definition.mechanics || validBasis) &&
          topic.preferredArguments.includes(command.argument)
        ) {
          const seq = speak('accept', topic.accepts)
          mark(topic.successMark, seq)
          const commitments = (state.commitments ??= {})
          commitments[topic.key] = {
            eventSeq: seq,
            status: 'agreed',
            resolvedSeq: null,
          }
          adjustTrust(npcId, 7, seq)
          break
        }
        const seq = speak('counter', topic.counter + ' ' + topic.terms)
        state.offers[topic.key] = { eventSeq: seq }
        return 'partial'
      }
      case 'decide': {
        const item = scenario.generated!.opportunities.find(
          ({ key }) =>
            campaignEntity(world.campaign.id, 'opportunity', key) ===
            command.opportunityId,
        )!
        const seq = record('player.decided', { opportunity: item.key }, null, {
          visibility: 'required',
          kind: 'description',
          detail: item.label + '.',
        })
        const state = world.narrative!
        const decisions = (state.decisions ??= {})
        decisions[item.key] = seq
        mark(item.settles, seq)
        for (const topic of scenario.generated!.conversations) {
          const promise = state.promises[topic.key]
          if (!promise || !fulfillsPromise(scenario.generated!, topic, item))
            continue
          const fulfilled = record(
            'promise.kept',
            { topic: topic.key, decision: item.key, decisionSeq: seq },
            promise.eventSeq,
            {
              visibility: 'required',
              kind: 'description',
              detail: 'Обещание выполнено. ' + topic.terms,
            },
          )
          delete state.promises[topic.key]
          const commitments = (state.commitments ??= {})
          commitments[topic.key] = {
            eventSeq: promise.eventSeq,
            status: 'kept',
            resolvedSeq: fulfilled,
          }
          adjustTrust(
            campaignEntity(world.campaign.id, 'npc', topic.npc),
            10,
            fulfilled,
          )
        }
        break
      }
    }
    return 'success'
  }

  advance(0)
  for (const step of plan.steps) {
    if (finish()) break
    if (step.requires.some((ref) => steps[ref] !== 'success')) {
      record('action.skipped', { command: step.command.type }, null, {
        visibility: 'required',
        kind: 'skipped',
      })
      steps.push('skipped')
    } else {
      steps.push(execute(step.command))
    }
  }
  finish()
  const appliedAdvice = applyAdvice()

  world.campaign.worldVersion++
  return { world, events, changes, outcomes, steps, appliedAdvice }
}

function compareIds(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}
