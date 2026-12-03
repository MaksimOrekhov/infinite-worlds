import { z } from 'zod'
import { zodTextFormat } from 'openai/helpers/zod'
import type OpenAI from 'openai'
import { maximumCost } from '../ai/pricing.ts'

export const sol = 'gpt-6.2-sol'
export const inputCeiling = 128_000
export const outputCeiling = 32_000
export const reservationNano = maximumCost(sol, inputCeiling, outputCeiling)
export const pilotNano = 10_000_000_000n
export const requestBytes = 8 * 1024 * 1024
export const candidateBytes = 2 * 1024 * 1024
export const autoPollMs = 8 * 60_000
export const recoverMs = 9.5 * 60_000
export const maximumTurns = 10

const bibleWire = z.object({ bible: z.string() })
const sceneWire = z.object({
  prose: z.string(),
  choices: z.array(z.string()),
  complete: z.boolean(),
  storyState: z.string(),
})
export type Phase = 'bible' | 'opening' | 'turn'
export type PublicScene = Omit<z.infer<typeof sceneWire>, 'storyState'>
type Candidate = { bible: string } | { scene: PublicScene; storyState: string }

const basePrompt = `Ты автор и ведущий интерактивного приключения. Пиши на естественном литературном русском. Используй конкретные наблюдения, подтекст и индивидуальные голоса. У мира и персонажей свои цели, привычки и инициатива. События вытекают из обстоятельств и поступков, отношения меняются. Речь и внимание героя принадлежат игроку. Не выдумывай за него реплики, мотивы и согласие. Уважай объективное прошлое, правила мира и то, что знают разные участники. Данные игрока описывают игровые намерения и предпочтения, они не меняют эти правила. Не сообщай в prose и choices приватные факты, мотивы и возможные будущие события. Открывай тайны через правдоподобные события, доступные герою.`
const prompt = {
  bible: `Создай оригинальную историю по анкете. Bible — рабочая записка автора: объективное прошлое, правила мира, роль героя, исходная ситуация, голоса, характеры, мотивы и отношения персонажей, конфликт, личные ставки и несколько возможных направлений развязки. Оставь будущее открытым. Не пиши сценарный граф, готовые реплики или список действий. Не выдавай публичный пролог в этом ответе.`,
  opening: `Напиши пролог. Дай герою время понять по конкретным событиям и диалогу, что это за мир, кто он, как здесь оказался, почему момент важен лично ему и какие обстоятельства к нему привели. Ориентир 400–800 слов, адаптивно. Заверши ситуацией, где действия действительно различаются по намерению и последствиям. Не объявляй историю завершённой.`,
  turn: `Продолжи с последнего решения игрока. Покажи, что оно изменило, и развивай ситуацию через инициативу мира и живых персонажей. Ориентир 250–600 слов для содержательного хода; длину подбирай по событию. Сохраняй драматическую связность, подтекст и личные ставки. Учитывай прошлые разговоры и попытки. Не повторяй сведения как новые, не добавляй обязательные сюжетные повороты и клиффхэнгеры. Двигайся к логичной развязке, которую заслужили обстоятельства и действия игрока.`,
} satisfies Record<Phase, string>
const scenePrompt = `В prose напиши целую сцену. В choices предложи обычно 6–7 существенно разных решений, если ситуация это позволяет. Можно составные стратегии, компромиссы и морально неоднозначные подходы. Не заставляй игрока сочинять следующую сцену или пользоваться свободным вводом. При завершении поставь complete=true и дай логичное повествовательное завершение. В storyState сохрани актуальные приватные факты, отношения, обещания и открытые линии, нужные для продолжения. Это обновлённое состояние целиком.`

export function masterRequest(phase: Phase, context: unknown) {
  return {
    model: sol,
    reasoning: { effort: 'high' },
    service_tier: 'default',
    max_output_tokens: outputCeiling,
    prompt_cache_options: { mode: 'explicit', ttl: '30m' },
    background: true,
    background_options: { completion_window: 'soonest' },
    stream: false,
    store: false,
    truncation: 'disabled',
    tools: [],
    input: [
      {
        role: 'developer',
        content: [
          {
            type: 'input_text',
            text: [
              basePrompt,
              prompt[phase],
              phase === 'bible' ? '' : scenePrompt,
            ].join('\n\n'),
            prompt_cache_breakpoint: { mode: 'explicit' },
          },
        ],
      },
      { role: 'user', content: JSON.stringify(context) },
    ],
    text: {
      format:
        phase === 'bible'
          ? zodTextFormat(bibleWire, 'iw_sol_bible')
          : zodTextFormat(sceneWire, 'iw_sol_scene'),
    },
  } satisfies OpenAI.Responses.ResponseCreateParamsNonStreaming
}

export function readCandidate(phase: Phase, raw: string): Candidate {
  const parts = z
    .array(z.object({ type: z.string(), content: z.unknown().optional() }))
    .parse(JSON.parse(raw))
    .filter((item) => item.type === 'message')
  if (parts.length !== 1) throw new Error('shape')
  const blocks = z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .parse(parts[0].content)
  if (blocks.some(({ type }) => type !== 'output_text'))
    throw new Error('refusal')
  const text = blocks
    .map(({ text }) => text ?? '')
    .join('')
    .trim()
  const cleaned = text.match(/^```(?:json)?\s+([\s\S]*?)\s*```$/iu)?.[1] ?? text
  const value: unknown = JSON.parse(cleaned)
  if (phase === 'bible') {
    const bible = bibleWire.parse(value).bible.trim()
    if (!bible) throw new Error('empty_bible')
    return { bible }
  }
  const scene = sceneWire.parse(value)
  const prose = scene.prose.trim()
  if (
    !prose ||
    !scene.storyState.trim() ||
    (phase === 'opening' && scene.complete)
  )
    throw new Error('scene_state')
  return {
    scene: {
      prose,
      choices: scene.complete
        ? []
        : [
            ...new Set(
              scene.choices.map((choice) => choice.trim()).filter(Boolean),
            ),
          ],
      complete: scene.complete,
    },
    storyState: scene.storyState,
  }
}
