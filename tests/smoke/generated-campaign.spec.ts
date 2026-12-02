import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

async function setup(page: Page, mode = 'run') {
  const directory = await mkdtemp(
    join(tmpdir(), 'infinite-worlds-creator-browser-'),
  )
  const path = join(directory, 'campaigns.sqlite')
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          '../../apps/server/test/creation-browser-host.ts',
          import.meta.url,
        ),
      ),
      path,
      mode,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const lines = createInterface({ input: child.stdout })
  const calls: { phase: string; count: boolean }[] = []
  const address = await new Promise<string>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', () => reject(new Error('Creation browser host exited')))
    lines.on('line', (line) => {
      const event = JSON.parse(line)
      if (event.address) resolve(event.address)
      else calls.push(event)
    })
  })
  await page.route(/^https?:\/\/[^/]+\/api\//u, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const result = await fetch(address + url.pathname + url.search, {
      method: request.method() === 'POST' ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: request.postData() ?? undefined,
    })
    const body = await result.text()
    const contentType = result.headers.get('content-type') ?? 'application/json'
    if (contentType.startsWith('text/event-stream')) {
      for (const line of body.split('\n')) {
        if (line.startsWith('data: ')) {
          const progress = JSON.parse(line.slice(6))
          expect(Object.keys(progress).sort()).toEqual([
            'attempt',
            'sequence',
            'stage',
          ])
          expect(typeof progress.stage).toBe('string')
        }
      }
    }
    await route.fulfill({
      status: result.status,
      contentType,
      body,
    })
  })
  return {
    calls,
    release: () => {
      if (!child.stdin.destroyed) child.stdin.write('resume\n')
    },
    async cleanup() {
      lines.close()
      if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, 'close')
        child.stdin.end('resume\n')
        child.kill('SIGTERM')
        await closed
      }
      await rm(directory, { recursive: true, force: true })
    },
  }
}

test('creates an unknown adventure from a brief and plays its social route to an epilogue', async ({
  page,
}) => {
  const mock = await setup(page)
  try {
    await page.goto('/#/new')
    await page
      .getByLabel('Пожелания')
      .fill('Личное приключение о совместной работе')
    await page
      .getByRole('button', { name: 'Создать приключение', exact: true })
      .click()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '0',
    )
    await expect(
      page.getByText('На двери мастерской висит пустой график.', {
        exact: false,
      }),
    ).toBeVisible()
    await page
      .getByRole('textbox', { name: 'Ваше действие' })
      .fill(
        'Скажу Вере, что жильцы уже записались в график и смогут дежурить сами.',
      )
    await page.getByRole('button', { name: 'Совершить ход' }).click()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '1',
    )
    await expect(
      page.getByText('Давайте оставим вечерние смены.', { exact: false }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Перейти: мастерская' }).click()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '2',
    )
    await page.getByRole('button', { name: 'Опубликовать график' }).click()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '3',
    )
    await expect(
      page.getByText('Эпилог. Мастерская открыта.', { exact: false }),
    ).toBeVisible()
    await expect(
      page.getByRole('textbox', { name: 'Ваше действие' }),
    ).toHaveCount(0)
    const count = mock.calls.length
    await page.reload()
    await expect(
      page.getByText('Эпилог. Мастерская открыта.', { exact: false }),
    ).toBeVisible()
    expect(mock.calls).toHaveLength(count)
  } finally {
    await mock.cleanup()
  }
})

test('recovers creation after reload without editing its brief or resending the generator', async ({
  page,
}) => {
  const mock = await setup(page, 'pause')
  try {
    await page.goto('/#/new')
    await page.getByLabel('Пожелания').fill('Сохранить эту анкету')
    await page
      .getByRole('button', { name: 'Создать приключение', exact: true })
      .click()
    await expect.poll(() => mock.calls.length).toBe(2)
    await page.reload()
    await expect(page.getByLabel('Пожелания')).toHaveValue(
      'Сохранить эту анкету',
    )
    await expect(page.getByLabel('Пожелания')).toBeDisabled()
    mock.release()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '0',
    )
    expect(
      mock.calls.filter(
        ({ phase, count }) => phase === 'iw_campaign_definition_v1' && !count,
      ),
    ).toHaveLength(1)
  } finally {
    await mock.cleanup()
  }
})

test('recovers the failed status without offering another paid attempt while the charge is unknown', async ({
  page,
}) => {
  const mock = await setup(page, 'generation-http-error')
  try {
    await page.goto('/#/new')
    await page.getByLabel('Пожелания').fill('Сохранить анкету при сбое')
    await page
      .getByRole('button', { name: 'Создать приключение', exact: true })
      .click()
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('OpenAI вернул ошибку HTTP')
    await expect(alert).toContainText('Начисление нужно сверить')
    await expect(alert).not.toContainText('private fixture error')
    await page.reload()
    await expect(alert).toContainText('Начисление нужно сверить')
    await expect(page.getByLabel('Пожелания')).toHaveValue(
      'Сохранить анкету при сбое',
    )
    await expect(
      page.getByRole('button', { name: 'Повторить подготовку' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Изменить анкету' }),
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'Проверить статус' }).click()
    await expect(alert).toContainText('Повтор пока заблокирован')
    expect(mock.calls).toHaveLength(2)
  } finally {
    await mock.cleanup()
  }
})

test('offers manual continuation from the saved world after an unsent scene fails', async ({
  page,
}) => {
  const mock = await setup(page, 'opening-count-error')
  try {
    await page.goto('/#/new')
    await page
      .getByRole('button', { name: 'Создать приключение', exact: true })
      .click()
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('Подсчёт входных токенов')
    await expect(alert).toContainText('Мир сохранён')
    await page.reload()
    await expect(alert).toContainText('Мир сохранён')
    expect(mock.calls).toHaveLength(3)
    await page
      .getByRole('button', { name: 'Продолжить со стартовой сцены' })
      .click()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '0',
    )
    expect(mock.calls).toEqual([
      { phase: 'iw_campaign_definition_v1', count: true },
      { phase: 'iw_campaign_definition_v1', count: false },
      { phase: 'iw_opening_v1', count: true },
      { phase: 'iw_opening_v1', count: true },
      { phase: 'iw_opening_v1', count: false },
    ])
  } finally {
    await mock.cleanup()
  }
})

test('shows provider background states and resumes status after reload with one generator POST', async ({
  page,
}) => {
  const mock = await setup(page, 'background')
  try {
    await page.goto('/#/new')
    await page.getByLabel('Пожелания').fill('Сохранить эту анкету')
    await page
      .getByRole('button', { name: 'Создать приключение', exact: true })
      .click()
    await expect(page.getByRole('status')).toContainText(
      'Генерация мира ожидает запуска',
    )
    await expect(page.getByRole('status')).toContainText(
      'OpenAI генерирует мир',
    )
    await page.reload()
    await expect(page.getByRole('status')).toContainText(
      'OpenAI генерирует мир',
    )
    await expect(page.getByLabel('Пожелания')).toHaveValue(
      'Сохранить эту анкету',
    )
    await expect(page.getByRole('status')).not.toContainText(/resp_|req_|%/u)
    mock.release()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '0',
    )
    expect(
      mock.calls.filter(
        ({ phase, count }) => phase === 'iw_campaign_definition_v1' && !count,
      ),
    ).toHaveLength(1)
    expect(mock.calls.filter(({ phase }) => phase === 'retrieve')).toHaveLength(
      2,
    )
  } finally {
    await mock.cleanup()
  }
})
