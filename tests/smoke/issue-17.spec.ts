import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { CampaignCreationStatus } from '../../packages/contracts/src/index.ts'

const requestPath = '/api/campaign-creations'
const submit = (page: Page) =>
  page.getByRole('button', { name: 'Создать приключение', exact: true })

async function offlineCreation(page: Page, initial: CampaignCreationStatus) {
  let state = initial
  const posts: { path: string; body: unknown }[] = []
  const reads: string[] = []
  await page.route(/\/api\/campaign-creations(?:\/|$)/u, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST')
      posts.push({ path, body: request.postDataJSON() })
    else reads.push(path)
    await route.fulfill({ json: state })
  })
  return {
    posts,
    reads,
    change(next: CampaignCreationStatus) {
      state = next
    },
  }
}

test('presets keep free input, draft, keyboard focus and the separate demo route', async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 })
  await page.goto('/#/new')
  await expect(page.getByRole('radio')).toHaveCount(0)
  await expect(page.getByLabel('Пожелания')).toBeInViewport({ ratio: 1 })
  await expect(submit(page)).toBeInViewport({ ratio: 1 })
  const difficulty = page.getByRole('combobox', { name: 'Сложность' })
  const language = page.getByRole('combobox', { name: 'Язык повествования' })
  const duration = page.getByRole('combobox', { name: 'Продолжительность' })
  const triggerWidth = (await difficulty.boundingBox())!.width
  await difficulty.press('Space')
  const options = page.getByRole('listbox')
  await expect(options).toHaveCSS('background-color', 'rgb(32, 26, 32)')
  expect((await options.boundingBox())!.width).toBeCloseTo(triggerWidth, 0)
  await expect(page.getByRole('option', { name: 'Обычная' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(
    page.getByRole('option', { name: 'Требовательная' }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(difficulty).toBeFocused()
  await expect(difficulty).toHaveText('Требовательная')
  await language.press('Enter')
  await expect(page.getByRole('listbox')).toBeVisible()
  await page.keyboard.press('End')
  await expect(page.getByRole('option', { name: 'English' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(language).toHaveText('English')
  await duration.press('Space')
  await expect(
    page.getByRole('option', { name: 'Короткая · 15–30 ходов' }),
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(duration).toBeFocused()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await page.getByRole('button', { name: /Закрытый санаторий/ }).click()
  await expect(page.getByLabel('Жанр', { exact: true })).toHaveValue(
    'Психологический хоррор',
  )
  const theme = page.getByLabel('Тематика', { exact: true })
  const disclosure = page.getByLabel('Идеи для поля «Тематика»')
  await disclosure.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Поиск дома' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(theme).toHaveValue('Поиск дома')
  await expect(theme).toBeFocused()
  await theme.fill('Моя собственная тема')
  await page.getByLabel('Пожелания').fill('Сохранить этот черновик')
  await page.reload()
  await expect(difficulty).toHaveText('Требовательная')
  await expect(language).toHaveText('English')
  await expect(theme).toHaveValue('Моя собственная тема')
  await expect(page.getByLabel('Пожелания')).toHaveValue(
    'Сохранить этот черновик',
  )
  await page.getByRole('link', { name: 'Демонстрационные кампании' }).click()
  await expect(page).toHaveURL(/#\/demos$/u)
  await expect(page.getByRole('radio', { name: 'Южный створ' })).toBeVisible()
  await expect(submit(page)).toHaveCount(0)
})

test('an arbitrarily long wait keeps the reported phase and has no implicit POST or exit animation', async ({
  page,
}) => {
  const offline = await offlineCreation(page, {
    status: 'pending',
    stage: 'queued',
  })
  const campaignId = randomUUID()
  await page.clock.install()
  await page.goto('/#/new')
  await page.getByRole('button', { name: /Мобильная обсерватория/ }).click()
  await page.getByRole('combobox', { name: 'Сложность' }).press('Space')
  await page.getByRole('option', { name: 'Мягкая' }).click()
  await page.getByLabel('Пожелания').fill('Ждать именно этот мир')
  await submit(page).click()
  const status = page.getByRole('status')
  await expect(status).toContainText('Генерация мира ожидает запуска')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(status).not.toContainText(/%|осталось/iu)
  await page.clock.fastForward(240_000)
  await expect.poll(() => offline.reads.length).toBeGreaterThan(0)
  await expect(status).toContainText('Генерация мира ожидает запуска')
  const request = offline.posts[0]!.body
  expect(request).toMatchObject({
    brief: {
      wishes: 'Ждать именно этот мир',
      difficulty: 'gentle',
      language: 'ru',
      duration: 'short',
    },
  })
  await page.reload()
  await expect(status).toContainText('Генерация мира ожидает запуска')
  await page.getByText('Посмотреть отправленную анкету').click()
  await expect(page.getByRole('combobox', { name: 'Сложность' })).toBeDisabled()
  await expect(page.getByLabel('Пожелания')).toBeDisabled()
  await expect(page.getByLabel('Пожелания')).toHaveValue(
    'Ждать именно этот мир',
  )
  expect(offline.posts).toHaveLength(1)

  await page
    .getByRole('link', { name: 'Infinite Worlds, главное меню' })
    .click()
  await page.goto('/#/new')
  await expect(status).toContainText('Генерация мира ожидает запуска')
  for (const [phase, text] of [
    ['in_progress', 'OpenAI генерирует мир'],
    ['validating', 'Проверяем правила и маршруты'],
    ['opening', 'Подготавливаем стартовую сцену'],
  ] as const) {
    offline.change({ status: 'pending', stage: phase })
    await page.clock.fastForward(1100)
    await expect(status).toContainText(text)
  }
  offline.change({ status: 'ready', campaignId })
  await page.clock.fastForward(1100)
  await expect(page).toHaveURL(
    new RegExp('#/adventure/' + campaignId + '$', 'u'),
    { timeout: 750 },
  )
  expect(offline.posts).toHaveLength(1)
  expect(offline.posts[0]!.body).toEqual(request)
})

test('desktop status fits without scrolling and motion follows system, device settings and visibility', async ({
  page,
}) => {
  await offlineCreation(page, { status: 'pending', stage: 'in_progress' })
  await page.setViewportSize({ width: 2560, height: 1440 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/#/new')
  await page.getByRole('button', { name: /Закрытый санаторий/ }).click()
  await submit(page).click()
  const status = page.getByRole('status')
  const atlas = page.locator('.cinematic-atlas')
  await expect(atlas).toHaveAttribute('data-atlas', 'psychological-horror')
  await expect(atlas.locator('.atlas-fog')).toHaveCSS('animation-name', /fog/u)

  for (const [width, height] of [
    [2560, 1440],
    [1920, 1080],
    [1366, 768],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expect(status).toBeInViewport({ ratio: 1 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(atlas).toHaveAttribute('data-animate', 'false')
  await expect(atlas.locator('.atlas-fog')).toHaveCSS('animation-name', 'none')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: true,
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(atlas).toHaveAttribute('data-animate', 'false')
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(atlas).toHaveAttribute('data-animate', 'true')

  await page.getByRole('button', { name: 'Настройки' }).click()
  await page.getByRole('switch', { name: 'Визуальные эффекты' }).click()
  await page.getByLabel('Масштаб интерфейса').selectOption('200')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Настройки' })).toBeFocused()
  await expect(atlas).toHaveAttribute('data-animate', 'false')
  await expect(status).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    1366,
  )
})

test('each decorative theme keeps readable status and action colors', async ({
  page,
}) => {
  await offlineCreation(page, { status: 'pending', stage: 'in_progress' })
  for (const [preset, art] of [
    ['Ремонтная мастерская', 'neutral'],
    ['Мобильная обсерватория', 'sci-fi'],
    ['Закрытый санаторий', 'psychological-horror'],
    ['Город у спящих ворот', 'runes'],
  ] as const) {
    await page.goto('/#/new')
    await page.evaluate(() =>
      localStorage.removeItem('infinite-worlds.creation.pending'),
    )
    await page.reload()
    await page.getByRole('button', { name: new RegExp(preset, 'u') }).click()
    await submit(page).click()
    const surface = page.locator('.creation')
    await expect(surface).toHaveAttribute('data-art', art)
    const contrasts = await surface.evaluate((element) => {
      const style = getComputedStyle(element)
      const luminance = (token: string) => {
        const hex = style.getPropertyValue('--film-' + token).trim()
        const channels = [1, 3, 5].map((index) => {
          const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255
          return value <= 0.04045
            ? value / 12.92
            : ((value + 0.055) / 1.055) ** 2.4
        })
        return (
          0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
        )
      }
      const ratio = (a: string, b: string) => {
        const values = [luminance(a), luminance(b)]
        return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05)
      }
      return [
        ratio('text', 'base'),
        ratio('muted', 'base'),
        ratio('text', 'panel'),
        ratio('on-accent', 'accent'),
      ]
    })
    for (const ratio of contrasts) expect(ratio).toBeGreaterThanOrEqual(4.5)
  }
})

const failed = (
  recovery: NonNullable<
    Extract<CampaignCreationStatus, { status: 'failed' }>['recovery']
  >,
  retryable = false,
): CampaignCreationStatus => ({
  status: 'failed',
  recovery,
  error: { code: 'interrupted', retryable },
})

test('retained candidates and reserved attempts permit reading and editing without another POST', async ({
  page,
}) => {
  const offline = await offlineCreation(page, failed('candidate_review'))
  await page.goto('/#/new')
  await page.getByLabel('Пожелания').fill('Не потерять анкету')
  await submit(page).click()
  const refresh = page.getByRole('button', { name: 'Проверить статус' })
  await expect(
    page.getByRole('heading', { name: 'Результат сохранён' }),
  ).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('результат сохранён')
  await expect(
    page.getByRole('button', { name: 'Повторить подготовку' }),
  ).toHaveCount(0)
  offline.change(failed('edit_reserved'))
  await refresh.click()
  await expect(page.getByRole('alert')).toContainText(
    'Полный резерв по этой попытке остаётся',
  )
  await page.getByRole('button', { name: 'Изменить анкету' }).click()
  await expect(page.getByLabel('Пожелания')).toHaveValue('Не потерять анкету')
  await expect(submit(page)).toBeEnabled()
  expect(offline.posts).toHaveLength(1)
})

test('manual background recovery and opening continuation use their authorized endpoints and original key', async ({
  page,
}) => {
  const offline = await offlineCreation(page, failed('recover_background'))
  await page.goto('/#/new')
  await submit(page).click()
  const recover = page.getByRole('button', {
    name: 'Проверить результат генерации',
  })
  await expect(recover).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Изменить анкету' }),
  ).toHaveCount(0)
  const body = offline.posts[0]!.body as { idempotencyKey: string }
  offline.change(failed('resume_opening', true))
  await recover.click()
  const resume = page.getByRole('button', {
    name: 'Продолжить со стартовой сцены',
  })
  await expect(resume).toBeVisible()
  expect(offline.posts[1]!.path).toBe(
    requestPath + '/' + body.idempotencyKey + '/recover',
  )
  expect(offline.posts).toHaveLength(2)
  offline.change({ status: 'pending', stage: 'opening' })
  await resume.click()
  await expect(page.getByRole('status')).toContainText(
    'Подготавливаем стартовую сцену',
  )
  expect(offline.posts[2]).toEqual(offline.posts[0])
  expect(offline.posts).toHaveLength(3)
})
