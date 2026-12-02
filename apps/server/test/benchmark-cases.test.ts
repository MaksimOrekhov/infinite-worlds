import { expect, it } from 'vitest'
import { benchmarkSamples } from '../src/ai/benchmark-cases.ts'
import { narrationInput, creativeNarration } from '../src/game/narrative.ts'
import { stableId } from '../src/game/model.ts'

const s = (key: string) => stableId('southern-range', key)
function narrate(id: string) {
  const sample = benchmarkSamples.find(
    (candidate) => candidate.phase === 'narrate' && candidate.id === id,
  )
  if (!sample || sample.phase !== 'narrate')
    throw new Error('Missing narration fixture')
  return sample
}
function interpret(id: string) {
  const sample = benchmarkSamples.find(
    (candidate) => candidate.phase === 'interpret' && candidate.id === id,
  )
  if (!sample || sample.phase !== 'interpret')
    throw new Error('Missing interpretation fixture')
  return sample
}

it.each([
  [
    'move',
    'moved',
    'Наконец удалось добраться до мостика. Свет скользнул по стеклу.',
  ],
  [
    'delayed',
    'completed',
    'Сверка журнала завершилась. Марк откинулся на спинку кресла.',
  ],
  [
    'resolution',
    'resolved',
    'Ответ стал ясен. Разгадка больше не давала покоя.',
  ],
] as const)(
  'keeps original prose for %s and projects it through the production path',
  (id, kind, text) => {
    const sample = narrate(id)
    const outcome = sample.input.outcomes.find(
      (entry) =>
        entry.kind === kind &&
        (id !== 'delayed' || entry.wording.includes('журнал')),
    )!
    const result = sample.evaluate({ lines: [{ outcomeId: outcome.id, text }] })
    expect(
      result.blocks.some(
        (block) => 'text' in block && block.text.includes(text),
      ),
    ).toBe(true)
    expect(result.stats.accepted).toBe(1)
    expect(result.stats.replaced).toBe(0)
    expect(
      result.blocks.filter((block) => 'text' in block).map(({ text }) => text),
    ).not.toContain(outcome.wording)
    if (id === 'resolution')
      expect(result.blocks).toContainEqual({
        type: 'clue',
        text: 'Искомая опись подшита к делу о передаче фонда.',
      })
  },
)

it('lets the observer describe the NPC actually revealed by the engine', () => {
  const sample = narrate('atmosphere')
  const outcome = sample.input.outcomes.find(({ kind }) => kind === 'observed')!
  const text =
    'У померкшего монитора вы замечаете Веру. Она доброжелательно кивает.'
  const result = sample.evaluate({ lines: [{ outcomeId: outcome.id, text }] })
  expect(
    result.blocks.some((block) => 'text' in block && block.text.includes(text)),
  ).toBe(true)
  expect(result.stats.accepted).toBe(1)
})

it('keeps a failure, projects only disclosed clues and replaces an unsuitable mandatory line', () => {
  const blocked = narrate('blocked')
  const outcome = blocked.input.outcomes.find(({ kind }) => kind === 'blocked')!
  const invalid = blocked.evaluate({
    lines: [
      {
        outcomeId: outcome.id,
        text: 'Вам удалось открыть архив. Вы вошли внутрь.',
      },
    ],
  })
  expect(invalid.blocks).toContainEqual({
    type: 'description',
    text: 'Действие сейчас недоступно.',
  })
  expect(invalid.stats).toMatchObject({ accepted: 0, replaced: 1, fallback: 1 })

  const dialogue = narrate('dialogue')
  const reply = dialogue.input.outcomes.find(({ kind }) => kind === 'dialogue')!
  const replaced = dialogue.evaluate({
    lines: [
      { outcomeId: reply.id, text: 'Внутренний маркер закрытого отсека.' },
    ],
  })
  expect(replaced.blocks).toContainEqual({
    type: 'dialogue',
    speaker: 'Лада',
    text: reply.wording,
  })
  expect(replaced.blocks).toContainEqual({
    type: 'clue',
    text: 'Лада разрешила войти в архив.',
  })
  expect(JSON.stringify(replaced.blocks)).not.toContain('Внутренний маркер')
  expect(replaced.stats).toMatchObject({
    accepted: 0,
    replaced: 1,
    fallback: 2,
  })

  const privateId = stableId('benchmark-test', 'hidden')
  const privatePlan = narrationInput([{ visibility: 'private', id: privateId }])
  expect(() =>
    creativeNarration(
      privatePlan,
      { lines: [{ outcomeId: privateId, text: 'Приватная улика' }] },
      0,
    ),
  ).toThrow('invalid_provider_response')
})

it('runs the existing domain validator and recognizes equivalent parallel orders', () => {
  const sample = interpret('parallel')
  const orders = sample.input.targets.tasks.map(({ id, npcId }) => ({
    type: 'assign' as const,
    npcId,
    taskId: id,
  }))
  function plan(command: unknown) {
    return { kind: 'plan', plan: { steps: [{ command, requires: [] }] } }
  }
  expect(sample.input.context.location).toBe('лаборатория')
  expect(
    sample.evaluate(plan({ type: 'parallelAssign', orders })),
  ).toMatchObject({
    valid: true,
    matchesExpected: true,
    elapsedMinutes: 1,
  })
  expect(
    sample.evaluate(
      plan({ type: 'parallelAssign', orders: orders.toReversed() }),
    ),
  ).toMatchObject({
    valid: true,
    matchesExpected: true,
    elapsedMinutes: 1,
  })
  expect(
    sample.evaluate(plan({ type: 'move', destinationId: s('hidden') })),
  ).toMatchObject({
    valid: false,
    matchesExpected: false,
    error: 'invalid_provider_response',
  })
})

it('checks dependency intent even when the unconditional example reaches the same destination', () => {
  const conditional = interpret('conditional')
  const [topic] = conditional.input.targets.topics
  const proposed = (requires: number[]) =>
    conditional.evaluate({
      kind: 'plan',
      plan: {
        steps: [
          {
            command: { type: 'talk', npcId: topic.npcId, topicId: topic.id },
            requires: [],
          },
          { command: { type: 'move', destinationId: s('archive') }, requires },
        ],
      },
    })
  expect(proposed([0])).toMatchObject({
    valid: true,
    matchesExpected: true,
    steps: ['success', 'success'],
  })
  expect(proposed([])).toMatchObject({
    valid: true,
    matchesExpected: false,
    steps: ['success', 'success'],
  })
  expect(proposed([1])).toMatchObject({
    valid: false,
    matchesExpected: false,
    error: 'invalid_provider_response',
  })
  expect(benchmarkSamples).toHaveLength(32)
})
