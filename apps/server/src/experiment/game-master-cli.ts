import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { parseArgs, parseEnv } from 'node:util'
import { claimLocalSpending } from '../ai/local-spending.ts'
import { resolveDatabasePath } from '../storage/database.ts'
import { createGameMaster } from './game-master.ts'
import {
  lockInherited,
  openMasterLedger,
  readInherited,
} from './game-master-ledger.ts'
import {
  maximumTurns,
  pilotNano,
  reservationNano,
  type PublicScene,
} from './game-master-wire.ts'

const sources = [
  resolveDatabasePath(),
  resolveDatabasePath('.local/data/openai-benchmark.sqlite'),
]
const experimentPath = resolveDatabasePath('.local/data/sol-game-master.sqlite')

function usd(nano: bigint) {
  const whole = nano / 1_000_000_000n
  const fraction = String(nano % 1_000_000_000n)
    .padStart(9, '0')
    .replace(/0+$/u, '')
    .padEnd(2, '0')
  return '$' + whole + '.' + fraction
}

function show(scene: PublicScene) {
  const printable = (text: string) =>
    text.replace(/\p{Cc}/gu, (character) =>
      '\n\t'.includes(character) ? character : '',
    )
  console.log('\n' + printable(scene.prose) + '\n')
  scene.choices.forEach((choice, i) =>
    console.log(`${i + 1}. ${printable(choice)}`),
  )
  if (scene.complete) console.log('Приключение завершено.')
}

// A process started from main before the shared spending lock existed can still
// own the work Mac's normal backend port. Refuse to start alongside it.
async function assertLegacyServerStopped() {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', () =>
      reject(new Error('Остановите приложение на локальном порту 3001.')),
    )
    probe.listen(3001, '127.0.0.1', () => probe.close(() => resolve()))
  })
}

async function main() {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean' },
      play: { type: 'boolean' },
      'application-nano': { type: 'string' },
      'confirmed-credit-nano': { type: 'string' },
      evidence: { type: 'string' },
    },
  })
  if (values.check && values.play) throw new Error('Выберите один режим.')
  if (!values.play) {
    const snapshot = readInherited(sources)
    console.log(
      JSON.stringify(
        {
          confirmedNano: snapshot.confirmed.toString(),
          inheritedUnknownNano: snapshot.unknown.toString(),
          acceptedUnknownCount: snapshot.accepted,
          applicationNano: snapshot.application.toString(),
          additionalNano: pilotNano.toString(),
          unavailableUntilApproved: true,
        },
        null,
        2,
      ),
    )
    return
  }
  const credit = values['confirmed-credit-nano'] ?? ''
  const application = values['application-nano'] ?? ''
  const evidence = values.evidence?.trim() ?? ''
  if (
    process.env.IW_SOL_EXPERIMENT_APPROVED !== '1' ||
    process.env.CI ||
    process.env.VITEST ||
    !stdin.isTTY ||
    !stdout.isTTY ||
    !/^[1-9][0-9]{0,15}$/u.test(credit) ||
    !/^[1-9][0-9]{0,15}$/u.test(application) ||
    evidence.length < 8 ||
    evidence.length > 500
  )
    throw new Error(
      'Для живой игры требуется отдельное подтверждение, сверенный кредит и интерактивный терминал.',
    )
  const credentials = resolveDatabasePath('.local/openai-pilot.env')
  const apiKey = existsSync(credentials)
    ? parseEnv(readFileSync(credentials, 'utf8')).OPENAI_API_KEY?.trim()
    : undefined
  if (!apiKey)
    throw new Error('В локальном .local/openai-pilot.env отсутствует API-ключ.')
  const spending = claimLocalSpending('experiment')
  const abort = new AbortController()
  const stop = () => abort.abort()
  process.once('SIGTERM', stop)
  let ledger: ReturnType<typeof openMasterLedger> | undefined
  let funding: ReturnType<typeof lockInherited> | undefined
  let terminal: ReturnType<typeof createInterface> | undefined
  try {
    await assertLegacyServerStopped()
    funding = lockInherited(sources)
    const snapshot = funding.read()
    if (
      snapshot.application !== BigInt(application) ||
      BigInt(credit) < pilotNano + snapshot.unknown
    )
      throw new Error(
        'Утверждённый лимит или остаток кредита не прошли сверку.',
      )
    if (spending.pinned && !existsSync(experimentPath))
      throw new Error('Требуется исходный журнал закреплённого эксперимента.')
    ledger = openMasterLedger(experimentPath)
    const session = ledger.session()
    if (spending.pinned && session?.id !== spending.pinned)
      throw new Error('Журнал не соответствует закреплённому эксперименту.')
    if (session) ledger.assertInherited(snapshot)
    terminal = createInterface({ input: stdin, output: stdout })
    terminal.on('SIGINT', stop)
    terminal.on('close', stop)
    const ask = (label: string) =>
      terminal!.question(label, { signal: abort.signal })
    if (!session) {
      console.log(
        `Дополнительный бюджет ${usd(pilotNano)}. Полный резерв запроса ${usd(reservationNano)}.`,
      )
      const brief = (
        await ask(
          'Жанр, мир, роль и пожелания (пустой ввод завершает запуск): ',
        )
      ).trim()
      if (!brief) return
      ledger.init(brief, snapshot, evidence)
    }
    const game = createGameMaster({
      ledger,
      apiKey,
      inherited: funding.read,
      pin: spending.pin,
      signal: abort.signal,
      warn: console.log,
    })
    const ready = () => {
      const step = ledger!.latest()!
      const { confirmed, held } = ledger!.exposures()
      if (step.state === 'published') return true
      console.log(
        `Попытка ${step.n}: ${step.state}. Подтверждено ${usd(confirmed)}, удержано ${usd(held)}.`,
      )
      if (step.diagnostic) console.log('Диагностика: ' + step.diagnostic)
      if (step.state === 'remote')
        console.log('ID сохранён. Повторный запуск проверяет тот же ответ.')
      return false
    }
    const last = ledger.latest()
    if (!last) {
      console.log('Подготавливается мир…')
      await game.play('bible')
      if (!ready()) return
    } else if (last.state !== 'published') {
      await game.resume()
      if (!ready()) return
    }
    if (ledger.latest()?.n === 1) {
      console.log('Готовится пролог…')
      await game.play('opening')
      if (!ready()) return
    }
    let current = game.publicHistory().at(-1)!
    show(current.scene)
    if (!ledger.session()!.opening_approved) {
      const verdict = (
        await ask(
          'Пролог понятен и хочется продолжить? Введите «да», чтобы начать игру: ',
        )
      )
        .trim()
        .toLowerCase()
      if (verdict !== 'да') return
      game.approveOpening()
    }
    while (!current.scene.complete && current.n < 2 + maximumTurns) {
      const input = (
        await ask('Номер решения или свободное действие («выход», «история»): ')
      ).trim()
      if (!input || input.toLowerCase() === 'выход') return
      if (input.toLowerCase() === 'история') {
        for (const { scene } of game.publicHistory()) show(scene)
        continue
      }
      const action = /^\d+$/u.test(input)
        ? current.scene.choices[Number(input) - 1]
        : input
      if (!action) {
        console.log(
          'Выберите доступный номер решения или введите собственное действие.',
        )
        continue
      }
      console.log('Готовится следующая сцена…')
      await game.play('turn', action)
      if (!ready()) return
      current = game.publicHistory().at(-1)!
      show(current.scene)
    }
    console.log(
      `Подтверждённые расходы эксперимента ${usd(ledger.exposures().confirmed)}.`,
    )
  } catch (error) {
    if (!abort.signal.aborted) throw error
  } finally {
    process.off('SIGTERM', stop)
    terminal?.close()
    ledger?.close()
    funding?.close()
    spending.close()
  }
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'Эксперимент остановлен.',
    )
    process.exitCode = 1
  }
}
