import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const review = process.env.IW_REVIEW_SCREENSHOTS === '1'
const sizes = [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 1024, height: 768 },
]
test.use({ viewport: sizes[0] })

async function capture(page: Page, name: string, fullPage = false) {
  if (!review) return
  for (const viewport of sizes) {
    await page.setViewportSize(viewport)
    const directory = join(
      '.local',
      'review',
      'issue-4',
      'functional',
      `${viewport.width}x${viewport.height}`,
    )
    await mkdir(directory, { recursive: true })
    await page.evaluate(async () => {
      await document.fonts.ready
    })
    await page.screenshot({
      path: join(directory, name + '.png'),
      animations: 'disabled',
      fullPage,
    })
    const width = await page.evaluate(
      () => document.documentElement.scrollWidth,
    )
    expect(width).toBeLessThanOrEqual(viewport.width)
  }
  await page.setViewportSize(sizes[0])
}

async function create(
  page: Page,
  title: 'Южный створ' | 'Муниципальный архив',
) {
  await page.goto('/#/demos')
  await page.getByRole('radio', { name: title, exact: true }).check()
  await page.getByRole('button', { name: 'Создать кампанию' }).click()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '0',
  )
  return idFrom(page)
}

function idFrom(page: Page) {
  return new URL(page.url()).hash.split('/').at(-1)!
}

async function version(page: Page) {
  return Number(
    await page.locator('.adventure').getAttribute('data-world-version'),
  )
}

async function turn(page: Page, text: string) {
  const expected = (await version(page)) + 1
  await page.getByRole('textbox', { name: 'Ваше действие' }).fill(text)
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    String(expected),
  )
}

async function world(page: Page, id = idFrom(page)) {
  const response = await page.request.get('/api/campaigns/' + id)
  expect(response.ok()).toBe(true)
  return response.json()
}

test('creates a world, continues it from the library, and solves Southern Range through the bridge', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Infinite Worlds' }),
  ).toBeVisible()
  await capture(page, '01-menu')
  await page.getByRole('link', { name: 'Библиотека миров' }).click()
  await expect(page.getByText('Пока нет сохранённых миров')).toBeVisible()
  await capture(page, '03-empty-library')
  await page.getByRole('link', { name: 'Начать новое приключение' }).click()
  await expect(
    page.getByRole('heading', { name: 'Новое приключение' }),
  ).toBeVisible()
  await capture(page, '02-create')
  await page.getByRole('link', { name: 'Демонстрационные кампании' }).click()
  await expect(
    page.getByRole('heading', { name: 'Демонстрационные кампании' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Создать кампанию' }).click()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '0',
  )
  const id = idFrom(page)
  const passport = (await world(page)).visualPassport
  expect(passport).toMatchObject({ schemaVersion: 2, presetId: 'sci-fi' })
  expect(['survey', 'relay']).toContain(passport.variantId)
  await page.getByRole('button', { name: 'Перейти: мостик' }).click()
  await expect(
    page.getByRole('heading', { name: 'мостик', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  await capture(page, '05-sci-fi')
  await page.reload()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  await expect(page.locator('.world-shell')).toHaveAttribute(
    'data-variant',
    passport.variantId,
  )
  await page
    .getByRole('link', { name: 'Infinite Worlds, главное меню' })
    .click()
  await page.getByRole('link', { name: /Продолжить приключение/ }).click()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  expect(idFrom(page)).toBe(id)
  await page.getByRole('link', { name: 'Библиотека миров' }).click()
  await expect(
    page.locator('.world-register').getByRole('link', { name: /Южный створ/ }),
  ).toBeVisible()
  await capture(page, '04-library')
  await page
    .locator('.world-register')
    .getByRole('link', { name: /Южный створ/ })
    .click()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  expect(idFrom(page)).toBe(id)
  await turn(page, 'поговори Лада о допуск затем если получилось перейди архив')
  await expect(
    page.getByText('Я разрешаю осмотреть архив. Начните с отмеченной записи.'),
  ).toBeVisible()
  await turn(page, 'осмотри архив')
  await turn(page, 'проверь архивная запись')
  await expect(
    page.getByRole('heading', { name: 'Эпилог', exact: true }),
  ).toBeVisible()
  await capture(page, '16-completed')
  await page.getByRole('button', { name: 'Журнал', exact: true }).click()
  const journal = page.getByRole('dialog', { name: 'Журнал кампании' })
  await journal.getByRole('button', { name: 'К началу' }).click()
  await journal.getByText('Версия 0', { exact: true }).click()
  await expect(journal.getByText(/Вы дежурный следователь/)).toBeVisible()
  await journal.getByRole('tab', { name: 'Улики' }).click()
  await expect(journal.getByText(/Телеметрия перенесена/)).toBeVisible()
  expect((await world(page, id)).status).toBe('completed')
})

test('completes parallel orders and presents a confirmed transmission in all themes', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await create(page, 'Южный створ')
  await turn(page, 'перейди лаборатория')
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.effect-transmission')) return
      document.documentElement.dataset.transmissionPlayed = 'true'
      observer.disconnect()
    })
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
      subtree: true,
    })
  })
  await turn(
    page,
    'параллельно поручи Сана: проверить буфер и поручи Марк: сверить журнал затем осмотри лаборатория',
  )
  await expect(page.getByText(/Осталось \d+ мин/)).toBeVisible()
  const before = await world(page)
  expect(before.assignments).toHaveLength(2)
  expect(before.scene.cue).toEqual({ schemaVersion: 1, effect: 'transmission' })
  await expect(
    page.getByRole('complementary', { name: 'Входящая передача' }),
  ).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute(
    'data-transmission-played',
    'true',
  )
  if (process.env.IW_REVIEW_VIDEO === '1')
    await expect(page.locator('.effect-transmission')).toHaveCount(0)
  await capture(page, '09-transmission')
  await capture(page, '08-assignments')
  expect((await world(page)).gameTick).toBe(before.gameTick)
  for (const [theme, file] of [
    ['psychological-horror', '06-horror'],
    ['neutral', '07-neutral'],
  ]) {
    await page.getByRole('button', { name: 'Настройки' }).click()
    const settings = page.getByRole('dialog', { name: 'Настройки' })
    await settings
      .getByRole('combobox', { name: /Оформление/ })
      .selectOption(theme)
    await expect(settings).toBeVisible()
    if (theme === 'psychological-horror') await capture(page, '13-settings')
    await page.keyboard.press('Escape')
    await expect(page.locator('.world-shell')).toHaveAttribute(
      'data-theme',
      theme,
    )
    await page.getByRole('heading', { name: 'лаборатория' }).click()
    await capture(page, file)
  }
  expect((await world(page)).visualPassport).toEqual(before.visualPassport)
  await page.reload()
  await expect(page.locator('.world-shell')).toHaveAttribute(
    'data-theme',
    'neutral',
  )
  await expect(
    page.getByRole('complementary', { name: 'Входящая передача' }),
  ).toBeVisible()
  await expect(page.locator('.effect-transmission')).toHaveCount(0)
  await turn(page, 'подожди 5')
  await turn(page, 'проверь сводка проверок')
  await expect(
    page.getByRole('heading', { name: 'Эпилог', exact: true }),
  ).toBeVisible()
  expect(
    (await world(page)).assignments.every(
      ({ status }: { status: string }) => status === 'completed',
    ),
  ).toBe(true)
})

test('completes the municipal archive and reads its document without any turn or write', async ({
  page,
}) => {
  const id = await create(page, 'Муниципальный архив')
  expect((await world(page)).artifacts).toBeUndefined()
  await turn(page, 'перейди читальный зал')
  await expect(
    page.getByRole('button', { name: 'Лист регистрации описи' }),
  ).toHaveCount(0)
  await turn(page, 'осмотри читальный зал')
  const before = await world(page)
  const postUrls: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST') postUrls.push(request.url())
  })
  const trigger = page.getByRole('button', { name: 'Лист регистрации описи' })
  await trigger.click()
  const document = page.getByRole('dialog', { name: 'Лист регистрации описи' })
  await expect(document.getByText('На столе лежит копия описи.')).toBeVisible()
  await expect(document.getByText(/Искомая опись подшита/)).toHaveCount(0)
  await capture(page, '12-artifact')
  await document.getByRole('tab', { name: 'Реквизиты' }).click()
  await expect(
    document.getByText('Место обнаружения — читальный зал.'),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(document).toBeVisible()
  await page.keyboard.press('Escape')
  expect(postUrls).toEqual([])
  expect(await world(page, id)).toEqual(before)
  await turn(page, 'проверь копия описи')
  await expect(
    page.getByRole('heading', { name: 'Эпилог', exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Журнал', exact: true }).click()
  await expect(page.getByText('Версия 0', { exact: true })).toBeVisible()
  await capture(page, '11-journal')
  await page.getByRole('tab', { name: 'Улики' }).click()
  await expect(
    page
      .getByRole('tabpanel', { name: 'Улики' })
      .getByText(/Искомая опись подшита/),
  ).toBeVisible()
})

test('recovers a lost reply and keeps the request until the confirmed view synchronizes', async ({
  page,
}) => {
  const id = await create(page, 'Южный створ')
  let submissions = 0
  let blockSynchronization = false
  await page.route('**/api/campaigns/*/turns', async (route) => {
    submissions++
    const upstream = await route.fetch()
    expect(upstream.ok()).toBe(true)
    blockSynchronization = true
    await route.abort()
  })
  await page.route('**/api/campaigns/' + id, async (route) => {
    if (blockSynchronization) await route.abort()
    else await route.continue()
  })
  await page
    .getByRole('textbox', { name: 'Ваше действие' })
    .fill('  подожди 5  ')
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Не удалось получить ответ',
  )
  await expect(
    page.getByRole('textbox', { name: 'Ваше действие' }),
  ).toHaveValue('  подожди 5  ')
  await capture(page, '15-error')
  const retained = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) =>
      key.startsWith('infinite-worlds.turn.v1:'),
    ),
  )
  expect(retained).toHaveLength(1)
  const original = JSON.parse(
    (await page.evaluate((key) => localStorage.getItem(key), retained[0]))!,
  )
  expect(original.action.text).toBe('подожди 5')
  blockSynchronization = false
  await page.reload()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), retained[0]))
    .toBeNull()
  expect(submissions).toBe(1)
  expect((await world(page)).gameTick).toBe(5)
})

test('retries the same key after a network failure and prevents duplicate submission while pending', async ({
  page,
}) => {
  const id = await create(page, 'Южный створ')
  const keys: string[] = []
  let finishSecond = () => {}
  const secondHeld = new Promise<void>((resolve) => {
    finishSecond = resolve
  })
  await page.route('**/api/campaigns/*/turns', async (route) => {
    keys.push(route.request().postDataJSON().idempotencyKey)
    if (keys.length === 1) {
      await route.abort()
      return
    }
    await secondHeld
    await route.continue()
  })
  await page.getByRole('textbox', { name: 'Ваше действие' }).fill('подожди 5')
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  const retry = page.getByRole('button', { name: 'Проверить и повторить' })
  await expect(retry).toBeVisible()
  try {
    await retry.click()
    await expect(page.getByRole('status')).toContainText('Ход обрабатывается')
    await expect(
      page.getByRole('button', { name: 'Совершить ход' }),
    ).toBeDisabled()
    await capture(page, '14-pending')
    expect(keys).toEqual([keys[0], keys[0]])
  } finally {
    finishSecond()
  }
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  expect((await world(page, id)).gameTick).toBe(5)
})

test('switches campaigns safely and recovers after leaving a pending request', async ({
  page,
}) => {
  const other = await create(page, 'Муниципальный архив')
  const source = await create(page, 'Южный створ')
  let deliver = () => {}
  const hold = new Promise<void>((resolve) => {
    deliver = resolve
  })
  let confirmed = () => {}
  const saved = new Promise<void>((resolve) => {
    confirmed = resolve
  })
  await page.route('**/api/campaigns/' + source + '/turns', async (route) => {
    const upstream = await route.fetch()
    confirmed()
    await hold
    await route.fulfill({ response: upstream })
  })
  await page.getByRole('textbox', { name: 'Ваше действие' }).fill('подожди 7')
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  await saved
  try {
    await page.getByRole('link', { name: 'Библиотека миров' }).click()
    await expect(page.locator('.world-register')).toBeVisible()
    await page.locator(`.world-register a[href="#/adventure/${other}"]`).click()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '0',
    )
  } finally {
    deliver()
  }
  expect(idFrom(page)).toBe(other)
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '0',
  )
  await page.goto('/#/adventure/' + source)
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  expect((await world(page, source)).gameTick).toBe(7)
  await expect
    .poll(() =>
      page.evaluate(
        (campaign) =>
          Object.keys(localStorage).some((key) =>
            key.startsWith('infinite-worlds.turn.v1:' + campaign),
          ),
        source,
      ),
    )
    .toBe(false)
})

test('keeps long public text readable, preserves an unknown block fallback, and opens an unsupported save for reading', async ({
  page,
}) => {
  const id = await create(page, 'Муниципальный архив')
  const base = await world(page)
  const paragraphs = [
    'На читательских столах остались карточки с номерами дел. Вдоль стены выстроены стеллажи, и последние лучи света уходят между книгами.',
    'На копиях заметны следы нескольких сверок. Разные пометки относятся к разным дням, и каждую запись можно читать отдельно.',
    'Архив закрывается вечером. Пока зал открыт, посетители могут сравнить бумажный указатель с копией описи.',
  ]
  const longDialogue = paragraphs.join(' ')
  let unsupported = false
  const choices = Array.from({ length: 12 }, (_, index) => ({
    id: crypto.randomUUID(),
    label: `Проверить отметки о выдаче дел в читальном зале, запись ${index + 1}`,
  }))
  await page.route('**/api/campaigns/' + id, (route) =>
    route.fulfill({
      json: {
        ...base,
        status: unsupported ? 'unsupported' : 'active',
        visualPassport: { schemaVersion: 7, presetId: 'unreleased' },
        scene: {
          ...base.scene,
          choices,
          blocks: [
            ...base.scene.blocks,
            ...Array.from({ length: 10 }, (_, index) => ({
              type: 'description',
              text: paragraphs[index % paragraphs.length],
            })),
            { type: 'dialogue', speaker: 'Архивариус', text: longDialogue },
            { type: 'future', html: '<b>private</b>' },
          ],
        },
      },
    }),
  )
  await page.reload()
  await expect(
    page.getByRole('button', { name: /Проверить отметки о выдаче дел/ }),
  ).toHaveCount(12)
  for (const viewport of [
    { width: 2560, height: 1440 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport)
    const dialogue = page.locator('figure').filter({ hasText: longDialogue })
    await expect(
      dialogue.getByText('Архивариус', { exact: true }),
    ).toBeVisible()
    await expect(
      dialogue.getByText(longDialogue, { exact: true }),
    ).toBeVisible()
    expect(
      await dialogue.evaluate((element) => element.clientWidth),
    ).toBeLessThan(860)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(viewport.width)
  }
  await page
    .getByRole('textbox', { name: 'Ваше действие' })
    .fill('Сверяю номера на полках.\nПроверяю пометки у последней записи.')
  await capture(page, '10-long-scene', true)
  unsupported = true
  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Кампания доступна для чтения' }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Эпилог', exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByText('Этот элемент сцены пока недоступен.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Совершить ход' })).toHaveCount(
    0,
  )
  await expect(page.locator('.world-shell')).toHaveAttribute(
    'data-theme',
    'neutral',
  )
  await page.getByRole('button', { name: 'Журнал', exact: true }).click()
  await expect(page.getByText('Версия 0', { exact: true })).toBeVisible()
})

test('paginates full journal scenes through version zero and opens the updated tail', async ({
  page,
}) => {
  const id = await create(page, 'Южный створ')
  for (
    let expectedWorldVersion = 0;
    expectedWorldVersion < 14;
    expectedWorldVersion++
  ) {
    const result = await page.request.post('/api/campaigns/' + id + '/turns', {
      data: {
        expectedWorldVersion,
        idempotencyKey: crypto.randomUUID(),
        action: { type: 'freeText', text: 'подожди 1' },
      },
    })
    expect(result.ok()).toBe(true)
  }
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '0',
  )
  await page.getByRole('button', { name: 'Журнал', exact: true }).click()
  const journal = page.getByRole('dialog', { name: 'Журнал кампании' })
  await expect(journal.getByText('Версия 14', { exact: true })).toBeVisible()
  await expect(journal.getByText('Версия 0', { exact: true })).toHaveCount(0)
  await journal.getByRole('button', { name: 'Раньше' }).click()
  await journal.getByText('Версия 0', { exact: true }).click()
  await expect(journal.getByText(/Вы дежурный следователь/)).toBeVisible()
  await journal.getByRole('button', { name: 'Дальше' }).click()
  await expect(journal.getByText('Версия 14', { exact: true })).toBeVisible()
})

test('keeps independently submitted requests in separate keys across tabs', async ({
  page,
  context,
}) => {
  const first = await create(page, 'Южный створ')
  const firstUrl = page.url()
  const secondPage = await context.newPage()
  const other = await create(secondPage, 'Муниципальный архив')
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  try {
    for (const [tab, id, text] of [
      [page, first, 'подожди 2'],
      [secondPage, other, 'подожди 4'],
    ] as const) {
      if (tab === page) await tab.goto(firstUrl)
      await tab.route('**/api/campaigns/' + id + '/turns', async (route) => {
        await held
        await route.continue()
      })
      await tab.getByRole('textbox', { name: 'Ваше действие' }).fill(text)
      await tab.getByRole('button', { name: 'Совершить ход' }).click()
    }
    const pending = await page.evaluate(() =>
      Object.keys(localStorage).filter((key) =>
        key.startsWith('infinite-worlds.turn.v1:'),
      ),
    )
    expect(pending).toHaveLength(2)
    expect(pending.some((key) => key.includes(first))).toBe(true)
    expect(pending.some((key) => key.includes(other))).toBe(true)
  } finally {
    release()
  }
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  await expect(secondPage.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  expect((await world(page, first)).gameTick).toBe(2)
  expect((await world(secondPage, other)).gameTick).toBe(4)
  await secondPage.close()
})

test('resumes status polling after reload without another POST', async ({
  page,
}) => {
  const id = await create(page, 'Южный створ')
  let submissions = 0
  let pending = true
  await page.route('**/api/campaigns/' + id + '/turns', async (route) => {
    submissions++
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort()
  })
  await page.route('**/api/campaigns/' + id + '/turns/*', async (route) => {
    if (pending) await route.fulfill({ json: { status: 'pending' } })
    else await route.continue()
  })
  await page.getByRole('textbox', { name: 'Ваше действие' }).fill('подожди 3')
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  await expect(page.getByRole('status')).toContainText('Ход обрабатывается')
  await page.reload()
  await expect(page.getByRole('status')).toContainText('Ход обрабатывается')
  expect(submissions).toBe(1)
  pending = false
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage).some((key) =>
          key.startsWith('infinite-worlds.turn.v1:'),
        ),
      ),
    )
    .toBe(false)
  expect((await world(page)).gameTick).toBe(3)
})

test('refreshes a world changed from another browser context without discarding the draft', async ({
  page,
  browser,
}) => {
  const id = await create(page, 'Муниципальный архив')
  await page.getByRole('textbox', { name: 'Ваше действие' }).fill('подожди 9')
  const second = await browser.newPage()
  try {
    await second.goto(page.url())
    await expect(second.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '0',
    )
    await turn(second, 'подожди 2')
    await page.getByRole('button', { name: 'Совершить ход' }).click()
    await expect(page.getByRole('alert')).toContainText('Кампания изменилась')
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '1',
    )
    await expect(
      page.getByRole('textbox', { name: 'Ваше действие' }),
    ).toHaveValue('подожди 9')
    expect((await world(page, id)).gameTick).toBe(2)
  } finally {
    await second.close()
  }
})

test('retries a confirmed provider failure and edits the draft after a second failure', async ({
  page,
}) => {
  const id = await create(page, 'Южный створ')
  const endpoint = '**/api/campaigns/' + id + '/turns'
  const submissions: unknown[] = []
  const problem = { code: 'invalid_provider_response', retryable: true }
  await page.route(endpoint, async (route) => {
    submissions.push(route.request().postDataJSON())
    if (submissions.length <= 2)
      await route.fulfill({ status: 502, json: problem })
    else await route.continue()
  })
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let statusReads = 0
  await page.route(endpoint + '/*', async (route) => {
    if (++statusReads === 1) await held
    await route.fulfill({
      json: { status: 'failed', reason: 'temporary', error: problem },
    })
  })

  const draft = page.getByRole('textbox', { name: 'Ваше действие' })
  const submit = page.getByRole('button', { name: 'Совершить ход' })
  const edit = page.getByRole('button', { name: 'Изменить действие' })
  const retry = page.getByRole('button', { name: 'Проверить и повторить' })
  await draft.fill('  подожди 5  ')
  await submit.click()
  try {
    await expect(page.getByRole('status')).toContainText(
      'Проверяем состояние хода',
    )
    await expect(edit).toHaveCount(0)
    await expect(submit).toBeDisabled()
    await capture(page, '17-recovering')
  } finally {
    release()
  }

  await expect(page.getByRole('alert')).toContainText('Ход завершился ошибкой')
  await capture(page, '18-confirmed-failure')
  await retry.click()
  await expect(edit).toBeVisible()
  expect(submissions).toHaveLength(2)
  expect(submissions[1]).toEqual(submissions[0])
  expect(submissions[0]).toMatchObject({
    expectedWorldVersion: 0,
    action: { type: 'freeText', text: 'подожди 5' },
  })
  expect((await world(page)).gameTick).toBe(0)
  await expect(draft).toHaveValue('  подожди 5  ')
  await edit.click()
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue('  подожди 5  ')
  await expect(submit).toBeEnabled()
  await capture(page, '19-edit-action')

  await turn(page, 'подожди 2')
  expect(submissions[2]).toMatchObject({
    expectedWorldVersion: 0,
    action: { type: 'freeText', text: 'подожди 2' },
  })
  expect(submissions[2]).not.toMatchObject({
    idempotencyKey: (submissions[0] as { idempotencyKey: string })
      .idempotencyKey,
  })
  expect((await world(page)).gameTick).toBe(2)
})

test('keeps an unknown request on reload and prevents abandoning an attempt that is pending again', async ({
  page,
}) => {
  const id = await create(page, 'Муниципальный архив')
  const endpoint = '**/api/campaigns/' + id + '/turns'
  let submissions = 0
  let response: 'missing' | 'failed' | 'pending' = 'missing'
  await page.route(endpoint, async (route) => {
    submissions++
    await route.abort()
  })
  await page.route(endpoint + '/*', async (route) => {
    if (response === 'missing') {
      await route.fulfill({
        status: 404,
        json: { code: 'turn_missing', retryable: false },
      })
    } else {
      await route.fulfill({
        json:
          response === 'pending'
            ? { status: 'pending' }
            : {
                status: 'failed',
                reason: 'temporary',
                error: { code: 'temporary', retryable: true },
              },
      })
    }
  })
  const draft = page.getByRole('textbox', { name: 'Ваше действие' })
  const submit = page.getByRole('button', { name: 'Совершить ход' })
  const edit = page.getByRole('button', { name: 'Изменить действие' })
  await draft.fill('подожди 4')
  await submit.click()
  await expect(page.getByRole('alert')).toContainText(
    'Результат хода пока неизвестен',
  )
  const key = await page.evaluate(
    (id) =>
      Object.keys(localStorage).find((key) =>
        key.startsWith('infinite-worlds.turn.v1:' + id + ':'),
      ),
    id,
  )
  expect(key).toBeDefined()
  await expect(edit).toHaveCount(0)
  await expect(submit).toBeDisabled()
  await page.reload()
  await expect(page.getByRole('alert')).toContainText(
    'Результат хода пока неизвестен',
  )
  await expect(draft).toHaveValue('подожди 4')
  await expect(edit).toHaveCount(0)
  expect(submissions).toBe(1)

  response = 'failed'
  await page.reload()
  await expect(edit).toBeVisible()
  response = 'pending'
  await edit.click()
  await expect(page.getByRole('status')).toContainText('Ход обрабатывается')
  await expect(edit).toHaveCount(0)
  await expect(submit).toBeDisabled()
  await page.reload()
  await expect(page.getByRole('status')).toContainText('Ход обрабатывается')
  await expect(edit).toHaveCount(0)
  expect(
    await page.evaluate((key) => localStorage.getItem(key), key!),
  ).not.toBeNull()
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), key!),
  ).not.toBeNull()
  expect(submissions).toBe(1)
  await expect(draft).toHaveValue('подожди 4')
})

test('keeps a confirmed commit through failed synchronization and loads it without resending', async ({
  page,
}) => {
  const id = await create(page, 'Южный створ')
  let submissions = 0
  let reads = 0
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/campaigns/' + id + '/turns', async (route) => {
    submissions++
    await route.continue()
  })
  await page.route('**/api/campaigns/' + id, async (route) => {
    if (++reads === 1) await route.abort()
    else {
      await held
      await route.continue()
    }
  })

  const draft = page.getByRole('textbox', { name: 'Ваше действие' })
  await draft.fill('подожди 6')
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  try {
    await expect(page.getByRole('alert')).toContainText('Ход подтверждён')
    await expect(
      page.getByRole('button', { name: 'Изменить действие' }),
    ).toHaveCount(0)
    await expect(draft).toHaveValue('подожди 6')
    expect(await version(page)).toBe(0)
    expect((await world(page)).gameTick).toBe(6)

    await page.getByRole('button', { name: 'Загрузить сцену' }).click()
    await expect(page.getByRole('status')).toContainText(
      'Ход подтверждён. Загружаем сцену',
    )
    await expect(
      page.getByRole('button', { name: 'Совершить ход' }),
    ).toBeDisabled()
    await capture(page, '20-syncing')
  } finally {
    release()
  }
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )
  await expect(draft).toHaveValue('')
  expect(submissions).toBe(1)
  expect((await world(page)).gameTick).toBe(6)
})

test('recovers two keys of one campaign across tabs without clearing a draft matching another turn', async ({
  page,
  context,
}) => {
  const id = await create(page, 'Южный створ')
  const draft = page.getByRole('textbox', { name: 'Ваше действие' })
  let blockSynchronization = true
  let ownStorageKey = ''
  await page.route('**/api/campaigns/' + id + '/turns', async (route) => {
    ownStorageKey =
      'infinite-worlds.turn.v1:' +
      id +
      ':' +
      route.request().postDataJSON().idempotencyKey
    await route.continue()
  })
  await page.route('**/api/campaigns/' + id, async (route) => {
    if (blockSynchronization) await route.abort()
    else await route.continue()
  })
  await draft.fill('подожди 3')
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  await expect(page.getByRole('alert')).toContainText('Ход подтверждён')
  await draft.fill('подожди 5')

  const second = await context.newPage()
  try {
    // Reproduce two persisted keys from tabs that each submitted against a
    // different world version before either tab synchronized.
    await second.goto('/')
    const next = {
      idempotencyKey: crypto.randomUUID(),
      expectedWorldVersion: 1,
      action: { type: 'freeText', text: 'подожди 5' },
    }
    const response = await second.request.post(
      '/api/campaigns/' + id + '/turns',
      {
        data: next,
      },
    )
    expect(response.ok()).toBe(true)
    const keys = await second.evaluate(
      ({ id, next }) => {
        const prefix = 'infinite-worlds.turn.v1:' + id + ':'
        localStorage.setItem(prefix + next.idempotencyKey, JSON.stringify(next))
        sessionStorage.setItem('infinite-worlds.draft.v1:' + id, 'подожди 3')
        return Object.keys(localStorage).filter((key) => key.startsWith(prefix))
      },
      { id, next },
    )
    expect(keys).toEqual(
      expect.arrayContaining([
        ownStorageKey,
        'infinite-worlds.turn.v1:' + id + ':' + next.idempotencyKey,
      ]),
    )
    expect(keys).toHaveLength(2)

    const observed: string[] = []
    await second.route('**/api/campaigns/' + id + '/turns/*', async (route) => {
      observed.push(route.request().url().split('/').at(-1)!)
      await route.continue()
    })
    await second.goto('/#/adventure/' + id)
    await expect
      .poll(() =>
        second.evaluate(
          (keys) => keys.map((key) => localStorage.getItem(key)),
          keys,
        ),
      )
      .toEqual([null, null])
    expect(observed.sort()).toEqual(
      [ownStorageKey.split(':').at(-1), next.idempotencyKey].sort(),
    )
    await expect(
      second.getByRole('textbox', { name: 'Ваше действие' }),
    ).toHaveValue('подожди 3')
    expect(
      await page.evaluate((key) => sessionStorage.getItem(key), ownStorageKey),
    ).not.toBeNull()

    blockSynchronization = false
    await page.reload()
    await expect(page.locator('.adventure')).toHaveAttribute(
      'data-world-version',
      '2',
    )
    await expect
      .poll(() =>
        page.evaluate((key) => sessionStorage.getItem(key), ownStorageKey),
      )
      .toBeNull()
    await expect(draft).toHaveValue('подожди 5')
    expect((await world(page)).gameTick).toBe(8)
  } finally {
    await second.close()
  }
})

test('shows generic mock syntax and lets the player replace a final rejection', async ({
  page,
}) => {
  await create(page, 'Южный створ')
  const help = page.locator('.command-help')
  await help.getByText('Команды тестового режима').click()
  await expect(help).toContainText(
    'Тестовый рассказчик понимает только эти форматы',
  )
  for (const command of [
    'перейди',
    'осмотри',
    'поговори',
    'поручи',
    'проверь',
    'подожди',
    'затем',
    'если получилось',
    'параллельно',
  ])
    await expect(help).toContainText(command)
  await expect(help).not.toContainText(
    /Сана|Марк|закрытый отсек|архивная запись/i,
  )
  await expect(
    page.getByRole('button', { name: 'Осмотр: кают-компания' }),
  ).toBeVisible()
  const draft = page.getByRole('textbox', { name: 'Ваше действие' })
  await draft.fill('неизвестная команда')
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Мир не принял это действие',
  )
  await expect(
    page.getByRole('button', { name: 'Проверить и повторить' }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Изменить действие' }),
  ).toHaveCount(0)
  await expect(draft).toHaveValue('неизвестная команда')
  await turn(page, 'подожди 1 затем подожди 2')
  expect((await world(page)).gameTick).toBe(3)
})

async function captureAi(page: Page, file: string) {
  if (process.env.IW_REVIEW_SCREENSHOTS !== '1') return
  const directory = join('.local', 'review', 'issue-5')
  await mkdir(directory, { recursive: true })
  await page.screenshot({
    path: join(directory, file),
    animations: 'disabled',
    fullPage: true,
  })
}

async function mockAiSettings(page: Page) {
  await page.route('**/api/narrative/settings', (route) =>
    route.fulfill({
      json: {
        mode: 'openai',
        interpret: { model: 'gpt-6-luna', effort: 'low' },
        narrate: { model: 'gpt-6.1-terra', effort: 'low' },
      },
    }),
  )
}

test('displays safe AI stages, restores pending progress, and shows local spending in settings', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const usage = {
    confirmedNano: '481250',
    reservedNano: '850000',
    unknownNano: '400000',
    unknownCount: 1,
    limitNano: '1000000000',
    blocked: 'concurrency',
  }
  await mockAiSettings(page)
  await page.route('**/api/**/usage', (route) => route.fulfill({ json: usage }))
  await page.route('**/api/usage', (route) => route.fulfill({ json: usage }))

  await page.goto('/#/demos')
  await page.getByRole('radio', { name: 'Южный створ', exact: true }).check()
  await page.getByRole('button', { name: 'Создать кампанию' }).click()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '0',
  )
  await expect(page.getByText('Команды тестового режима')).toHaveCount(0)

  let posts = 0
  let finished = false
  let streamConnections = 0
  let committed: unknown
  await page.route('**/api/campaigns/*/turns', async (route) => {
    posts++
    const upstream = await route.fetch()
    expect(upstream.ok()).toBe(true)
    committed = await upstream.json()
    await route.fulfill({ status: 202, json: { status: 'pending' } })
  })
  await page.route('**/api/campaigns/*/turns/*', (route) =>
    route.fulfill({ json: finished ? committed : { status: 'pending' } }),
  )
  await page.route('**/api/campaigns/*/turns/*/events', (route) => {
    streamConnections++
    return route.fulfill({
      headers: { 'Content-Type': 'text/event-stream' },
      body: [
        'id: 2:4\nevent: progress\ndata: {"attempt":2,"sequence":4,"stage":"narrating"}\n\n',
        'id: 1:8\nevent: progress\ndata: {"attempt":1,"sequence":8,"stage":"simulating"}\n\n',
      ].join(''),
    })
  })

  await page.getByRole('textbox', { name: 'Ваше действие' }).fill('подожди 5')
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  await expect(page.getByRole('status')).toContainText('Создаём повествование')
  await expect(
    page.getByRole('button', { name: 'Совершить ход' }),
  ).toBeDisabled()
  await captureAi(page, '01-ai-progress.png')
  await page.reload()
  await expect(page.getByRole('status')).toContainText('Создаём повествование')
  await expect.poll(() => streamConnections).toBeGreaterThanOrEqual(2)
  expect(posts).toBe(1)
  finished = true
  await expect(
    page.getByRole('textbox', { name: 'Ваше действие' }),
  ).toHaveValue('')
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '1',
  )

  await page.getByRole('button', { name: 'Настройки' }).click()
  const diagnostics = page.getByRole('region', {
    name: 'Диагностика рассказчика',
  })
  await expect(diagnostics).toContainText('gpt-6-luna')
  await expect(diagnostics).toContainText('gpt-6.1-terra')
  await expect(diagnostics).toContainText('$1.00')
  await expect(diagnostics).toContainText('Слот платного запроса занят')
  await captureAi(page, '02-ai-budget.png')
})

test('keeps the original draft editable after OpenAI admission rejects the budget', async ({
  page,
}) => {
  await mockAiSettings(page)
  await page.goto('/#/demos')
  await page.getByRole('radio', { name: 'Южный створ', exact: true }).check()
  await page.getByRole('button', { name: 'Создать кампанию' }).click()
  await expect(page.locator('.adventure')).toHaveAttribute(
    'data-world-version',
    '0',
  )
  await page.route('**/api/campaigns/*/turns', (route) =>
    route.fulfill({
      status: 409,
      json: { code: 'budget_exceeded', retryable: true },
    }),
  )
  const draft = page.getByRole('textbox', { name: 'Ваше действие' })
  await draft.fill('подожди 5')
  const submit = page.getByRole('button', { name: 'Совершить ход' })
  await submit.click()
  await expect(page.getByRole('alert')).toContainText(
    'заблокирован локальным бюджетом',
  )
  await expect(draft).toHaveValue('подожди 5')
  await expect(submit).toBeEnabled()
  await captureAi(page, '03-ai-budget-rejected.png')
})

test('plays public cinematic cues once per committed scene at QHD', async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const id = await create(page, 'Южный створ')
  const apiRequests: string[] = []
  const turnKeys: string[] = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/')) apiRequests.push(pathname)
    if (
      request.method() === 'POST' &&
      pathname === '/api/campaigns/' + id + '/turns'
    )
      turnKeys.push(request.postDataJSON().idempotencyKey)
  })
  await page.evaluate(() => {
    let previous = new Set<string>()
    const played: string[] = []
    const observer = new MutationObserver(() => {
      const current = new Set<string>()
      const adventure = document.querySelector<HTMLElement>('.adventure')!
      const version = adventure.dataset.worldVersion
      for (const element of adventure.querySelectorAll<HTMLElement>(
        '[data-presentation-cue]',
      ))
        current.add(version + ':' + element.dataset.presentationCue)
      if (adventure.querySelector('.effect-transmission'))
        current.add(version + ':transmission')
      for (const cue of current) if (!previous.has(cue)) played.push(cue)
      previous = current
      document.documentElement.dataset.playedCues = JSON.stringify(played)
    })
    observer.observe(document.querySelector('.adventure')!, {
      attributes: true,
      attributeFilter: ['class', 'data-world-version', 'data-presentation-cue'],
      childList: true,
      subtree: true,
    })
  })

  const readCues = async () =>
    JSON.parse(
      (await page.locator('html').getAttribute('data-played-cues')) ?? '[]',
    ) as string[]

  await turn(page, 'перейди лаборатория')
  await expect.poll(readCues).toContain('1:location')
  const requestsAfterMove = apiRequests.slice()
  await expect(page.locator('.scene-story .narrative-blocks')).toHaveAttribute(
    'data-presentation',
    'still',
  )
  expect(apiRequests).toEqual(requestsAfterMove)
  await turn(
    page,
    'параллельно поручи Сана: проверить буфер и поручи Марк: сверить журнал затем осмотри лаборатория',
  )
  await expect.poll(readCues).toContain('2:transmission')
  await expect(
    page.getByRole('complementary', { name: 'Входящая передача' }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Настройки', exact: true }).click()
  await page
    .getByRole('combobox', { name: /Оформление/ })
    .selectOption('psychological-horror')
  await page.keyboard.press('Escape')
  const journal = page.getByRole('button', { name: 'Журнал', exact: true })
  await journal.focus()
  await page.keyboard.press('Enter')
  await expect(
    page
      .getByRole('dialog', { name: 'Журнал кампании' })
      .getByText('Версия 2', { exact: true }),
  ).toBeVisible()
  expect(await readCues()).toEqual(
    expect.arrayContaining(['1:location', '2:transmission']),
  )
  expect(
    (await readCues()).filter((cue) => cue === '2:transmission'),
  ).toHaveLength(1)
  await page.keyboard.press('Escape')
  await expect(journal).toBeFocused()
  await expect(page.locator('.scene-story .narrative-blocks')).toHaveAttribute(
    'data-presentation',
    'still',
  )

  await turn(page, 'перейди кают-компания')
  await turn(page, 'перейди мостик')
  await turn(page, 'поговори Лада о допуск затем если получилось перейди архив')
  const speech = page.getByText(
    'Я разрешаю осмотреть архив. Начните с отмеченной записи.',
  )
  await expect(speech).toBeVisible()
  await expect
    .poll(readCues)
    .toEqual(expect.arrayContaining(['5:dialogue', '5:location']))
  await turn(page, 'осмотри архив')
  await expect.poll(readCues).toContain('6:clue')
  await turn(page, 'проверь архивная запись')
  await expect.poll(readCues).toContain('7:completed')
  await expect(
    page.getByRole('heading', { name: 'Эпилог', exact: true }),
  ).toBeFocused()
  await expect(
    page
      .getByRole('region', { name: 'Повествование' })
      .getByText(/Телеметрия перенесена/),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Вернуться в библиотеку' }),
  ).toBeVisible()
  await expect(
    page.getByRole('textbox', { name: 'Ваше действие' }),
  ).toHaveCount(0)
  const cues = await readCues()
  expect(new Set(cues).size).toBe(cues.length)
  expect(turnKeys).toHaveLength(7)
  expect(new Set(turnKeys).size).toBe(7)

  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Эпилог', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.scene-story .narrative-blocks')).toHaveAttribute(
    'data-presentation',
    'still',
  )
  await expect(
    page.locator('[data-presentation-cue], .effect-transmission'),
  ).toHaveCount(0)
  expect(turnKeys).toHaveLength(7)
})

test('pauses atmospheric motion in a hidden tab and keeps confirmed turns still with motion disabled', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await create(page, 'Южный створ')
  const scene = page.locator('.scene-story .narrative-blocks')
  const sweep = page.locator('.telemetry-sweep')
  await expect(sweep).toHaveCSS('animation-play-state', 'running')
  const forceHidden = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await forceHidden(true)
  await expect(sweep).toHaveCSS('animation-play-state', 'paused')
  await turn(page, 'перейди лаборатория')
  await expect(scene).toHaveAttribute('data-presentation', 'still')
  await forceHidden(false)
  await expect(sweep).toHaveCSS('animation-play-state', 'running')
  await expect(page.locator('[data-presentation-cue]')).toHaveCount(0)

  async function changeSetting(callback: () => Promise<unknown>) {
    await page.getByRole('button', { name: 'Настройки', exact: true }).click()
    await callback()
    await page.keyboard.press('Escape')
  }
  await changeSetting(() =>
    page
      .getByRole('combobox', { name: /Скорость раскрытия/ })
      .selectOption('instant'),
  )
  await turn(page, 'перейди кают-компания')
  await expect(scene).toHaveAttribute('data-presentation', 'still')
  await expect(sweep).toHaveCSS('animation-name', 'none')
  await changeSetting(async () => {
    await page
      .getByRole('combobox', { name: /Скорость раскрытия/ })
      .selectOption('cinematic')
    await page.getByRole('switch', { name: 'Визуальные эффекты' }).click()
  })
  await turn(page, 'перейди мостик')
  await expect(scene).toHaveAttribute('data-presentation', 'still')
  await expect(sweep).toHaveCSS('animation-name', 'none')
  await changeSetting(() =>
    page.getByRole('switch', { name: 'Визуальные эффекты' }).click(),
  )
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(sweep).toHaveCSS('animation-name', 'none')
  await turn(page, 'поговори Лада о допуск затем если получилось перейди архив')
  await expect(scene).toHaveAttribute('data-presentation', 'still')
  await expect(
    page.getByText('Я разрешаю осмотреть архив. Начните с отмеченной записи.'),
  ).toBeVisible()
  await expect(page.locator('[data-presentation-cue]')).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(sweep).toHaveCSS('animation-play-state', 'running')
  await expect(scene).toHaveAttribute('data-presentation', 'still')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    1920,
  )
})
