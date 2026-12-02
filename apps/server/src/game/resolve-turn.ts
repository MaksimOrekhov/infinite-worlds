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
  conflictResolved,
  mayExecute,
  validateTargets,
} from './rules.ts'
import { campaignEntity, meetsConditions } from './compiled-campaign.ts'
import { emptyNarrativeState } from './campaign-definition.ts'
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
      )[0]
      const promiseTick = Math.min(
        Infinity,
        ...Object.values(world.narrative?.promises ?? {}).map(
          ({ dueTick }) => dueTick,
        ),
      )
      if (promiseTick <= until && (!due || promiseTick <= due.item.dueTick)) {
        world.campaign.gameTick = Math.max(world.campaign.gameTick, promiseTick)
        expirePromises()
        if (finish()) return
        continue
      }
      if (!due) break
      world.campaign.gameTick = Math.max(
        world.campaign.gameTick,
        due.item.dueTick,
      )
      if (due.priority === 0) resolveScheduled(due.item)
      else settleAssignment(due.item)
    }
    world.campaign.gameTick = until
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
      ...ending.conditions.flatMap((condition) =>
        condition.kind === 'marked' && condition.key !== null
          ? [state.markers[condition.key] ?? 0]
          : [],
      ),
    )
    const promises = Object.keys(state.promises)
    for (const topic of promises) {
      const active = state.promises[topic]
      record('promise.closed', { topic }, active.eventSeq)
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
        }
      : {
          epilogue: 'Эпилог. ',
          decisions: 'Решения: ',
          kept: 'обещание выполнено',
          broken: 'обещание нарушено',
          accepted: 'договорённость принята',
          closed: 'оставшееся обязательство закрыто',
        }
    const settled = definition.conversations.flatMap((topic) => {
      const stateOfPromise =
        topic.followThrough && Object.hasOwn(state.markers, topic.followThrough)
          ? wording.kept
          : topic.breachMark && Object.hasOwn(state.markers, topic.breachMark)
            ? wording.broken
            : promises.includes(topic.key)
              ? wording.closed
              : Object.hasOwn(state.markers, topic.successMark)
                ? wording.accepted
                : undefined
      if (!stateOfPromise) return []
      const id = campaignEntity(world.campaign.id, 'npc', topic.npc)
      const actor = world.npcs.find((npc) => npc.id === id && npc.knownToPlayer)
      return actor ? [`${actor.name} — ${topic.label}: ${stateOfPromise}.`] : []
    })
    const decisions = definition.opportunities
      .filter(({ settles }) => Object.hasOwn(state.markers, settles))
      .map(({ label }) => label)
    const closure = [
      wording.epilogue + ending.title + '. ' + ending.consequence,
      ...closedThreads.map(({ consequences }) => consequences),
      ...(decisions.length
        ? [wording.decisions + decisions.join(', ') + '.']
        : []),
      ...settled,
    ].join(' ')
    record(
      'campaign.ended',
      { ending: ending.key, kind: ending.kind },
      cause || null,
      {
        visibility: 'required',
        kind: 'epilogue',
        detail: closure,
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
            const id = stableId(turnId, `schedule:${world.lastEventSeq + 1}`)
            const originEventSeq = record(
              'scheduled.created',
              { scheduledId: id },
              seq,
            )
            const dueTick = world.campaign.gameTick + effect.delay
            world.scheduledEvents.push({
              id,
              effectKey: effect.key,
              dueTick,
              originEventSeq,
              resolvedEventSeq: null,
            })
            changes.push({
              type: 'schedule.create',
              id,
              effectKey: effect.key,
              dueTick,
              originEventSeq,
            })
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
                ? { argument: command.argument, evidence: command.evidenceId }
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
          const seq = speak(
            'accept',
            topic.accepts + ' ' + topic.terms,
            offered.eventSeq,
          )
          mark(topic.successMark, seq)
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
        const supported =
          command.argument !== 'evidence' ||
          (topic.evidence !== null &&
            command.evidenceId ===
              campaignEntity(world.campaign.id, 'fact', topic.evidence))
        if (command.argument === 'threat' || trust < -20 || !supported) {
          const seq = speak('refuse', topic.refuses)
          mark(topic.refusedMark, seq)
          if (command.argument === 'threat') adjustTrust(npcId, -8, seq)
          return 'failure'
        }
        if (
          command.type === 'persuade' &&
          command.argument !== 'assurance' &&
          topic.preferredArguments.includes(command.argument)
        ) {
          const seq = speak('accept', topic.accepts)
          mark(topic.successMark, seq)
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
        mark(item.settles, seq)
        for (const topic of scenario.generated!.conversations) {
          const promise = world.narrative?.promises[topic.key]
          if (!promise || topic.followThrough !== item.settles) continue
          const fulfilled = record(
            'promise.kept',
            { topic: topic.key },
            promise.eventSeq,
            {
              visibility: 'required',
              kind: 'description',
              detail: 'Обещание выполнено. ' + topic.terms,
            },
          )
          delete world.narrative!.promises[topic.key]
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

  world.campaign.worldVersion++
  return { world, events, changes, outcomes, steps }
}

function compareIds(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}
