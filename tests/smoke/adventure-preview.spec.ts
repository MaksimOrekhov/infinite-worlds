import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

async function openPreview(page: Page) {
  await page.goto('/')
  await page.getByRole('link', { name: /Продолжить приключение/ }).click()
  await expect(page.getByRole('heading', { name: 'Мостик' })).toBeVisible()
}

async function chooseTheme(page: Page, theme: string) {
  await page.getByRole('button', { name: 'Настройки' }).click()
  const settings = page.getByRole('dialog', { name: 'Настройки' })
  await settings
    .getByRole('combobox', { name: /Оформление/ })
    .selectOption(theme)
  await expect(settings).toBeVisible()
  await expect(
    page.locator('#world-overlays').getByRole('dialog', { name: 'Настройки' }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).not.toBeVisible()
  await expect(page.getByRole('button', { name: 'Настройки' })).toBeFocused()
}

test('keeps focus within the themed journal and returns it on Escape', async ({
  page,
}) => {
  await openPreview(page)
  await chooseTheme(page, 'psychological-horror')
  const trigger = page.getByRole('button', { name: 'Журнал', exact: true })
  await trigger.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Журнал кампании' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveCSS('background-color', 'rgb(36, 26, 32)')
  await expect(dialog.getByText('Начало расследования')).toBeVisible()
  const close = dialog.getByRole('button', { name: 'Закрыть окно' })
  await expect(close).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await page.reload()
  await expect(page.locator('.world-shell')).toHaveAttribute(
    'data-theme',
    'psychological-horror',
  )
})

test('can stop motion without delaying the preview controls', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openPreview(page)
  const presentation = page.locator('.narrative-blocks')
  await page.getByRole('button', { name: 'Повторить подачу' }).click()
  await expect(presentation).toHaveAttribute('data-presentation', 'playing')
  await page.getByRole('button', { name: 'Показать всё' }).click()
  await expect(presentation).toHaveAttribute('data-presentation', 'still')
  await expect(
    page.getByRole('button', { name: 'Повторить подачу' }),
  ).toBeFocused()
  await page.getByRole('button', { name: 'Перейти в архив' }).click()
  await expect(
    page.getByRole('textbox', { name: 'Ваше действие' }),
  ).toBeFocused()
  await expect(
    page.getByRole('textbox', { name: 'Ваше действие' }),
  ).toHaveValue('Перейти в архив')
  let turnRequested = false
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.includes('/turns')) turnRequested = true
  })
  await page.getByRole('button', { name: 'Совершить ход' }).click()
  await expect(page.getByRole('status')).toContainText('Действие подготовлено')
  expect(turnRequested).toBe(false)
  await page.getByRole('button', { name: 'Настройки' }).click()
  const dialog = page.getByRole('dialog', { name: 'Настройки' })
  await dialog.getByRole('switch', { name: 'Визуальные эффекты' }).click()
  await page.keyboard.press('Escape')
  await expect(presentation).toHaveAttribute('data-presentation', 'still')
  await expect(
    page.getByRole('button', { name: 'Повторить подачу' }),
  ).toBeDisabled()
})

test('respects reduced motion, high contrast and 200 percent scale', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openPreview(page)
  await expect(page.locator('.narrative-blocks')).toHaveAttribute(
    'data-presentation',
    'still',
  )
  await expect(
    page.getByRole('button', { name: 'Повторить подачу' }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Настройки' }).click()
  const dialog = page.getByRole('dialog', { name: 'Настройки' })
  await dialog.getByRole('switch', { name: 'Повышенный контраст' }).click()
  await dialog
    .getByRole('combobox', { name: 'Масштаб интерфейса' })
    .selectOption('200')
  await page.keyboard.press('Escape')
  await expect(page.locator('.world-shell')).toHaveAttribute(
    'data-contrast',
    'high',
  )
  await expect(page.locator('html')).toHaveCSS('font-size', '32px')
  await expect(
    page.getByRole('textbox', { name: 'Ваше действие' }),
  ).toBeVisible()
  await expect(page.getByText('Проверить буфер')).not.toBeVisible()
  await page.getByText('Поручения', { exact: true }).click()
  await expect(page.getByText('Проверить буфер')).toBeVisible()
  await expectNoOverflow(page)
})

async function expectNoOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }))
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport)
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 1024, height: 768 },
]) {
  const dimensions = viewport.width + 'x' + viewport.height
  test(
    'renders the menu and all three themes at ' + dimensions,
    async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const output = join('.local', 'review', 'issue-4', dimensions)
      const capture = process.env.IW_REVIEW_SCREENSHOTS === '1'
      if (capture) await mkdir(output, { recursive: true })

      async function checkLayout(name: string) {
        await expectNoOverflow(page)
        await page.evaluate(async () => {
          await document.fonts.ready
        })
        if (capture)
          await page.screenshot({
            path: join(output, name + '.png'),
            animations: 'disabled',
          })
      }

      await page.goto('/')
      await expect(
        page.getByRole('heading', { name: 'Infinite Worlds' }),
      ).toBeVisible()
      await expect(page.getByRole('status')).toHaveText('Сервер доступен')
      await checkLayout('01-menu')
      await page.getByRole('link', { name: /Продолжить приключение/ }).click()
      await expect(page.getByRole('heading', { name: 'Мостик' })).toBeVisible()
      await expect(
        page.getByText('Лада разрешила войти в архив.'),
      ).toBeVisible()
      await checkLayout('02-sci-fi')
      await chooseTheme(page, 'psychological-horror')
      await expect(page.locator('.world-shell')).toHaveAttribute(
        'data-theme',
        'psychological-horror',
      )
      await expect(
        page.getByText('Лада разрешила войти в архив.'),
      ).toBeVisible()
      await page.getByRole('heading', { name: 'Мостик' }).click()
      await checkLayout('03-horror')
      await chooseTheme(page, 'neutral')
      await expect(page.locator('.world-shell')).toHaveAttribute(
        'data-theme',
        'neutral',
      )
      await expect(
        page.getByText('Лада разрешила войти в архив.'),
      ).toBeVisible()
      await page.getByRole('heading', { name: 'Мостик' }).click()
      await checkLayout('04-neutral')
      await chooseTheme(page, 'sci-fi')
      await page.getByRole('button', { name: 'Журнал', exact: true }).click()
      await expect(
        page.getByRole('dialog', { name: 'Журнал кампании' }),
      ).toBeVisible()
      await checkLayout('05-journal')
      expect(errors).toEqual([])
    },
  )
}
