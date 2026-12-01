import { expect, test } from '@playwright/test'

test('the startup page shows the health of its local API', async ({ page }) => {
  const healthRequest = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/health',
  )

  await page.goto('/')

  const health = await healthRequest
  expect(health.ok()).toBe(true)
  expect(await health.json()).toEqual({ status: 'ok' })
  await expect(
    page.getByRole('heading', { name: 'Infinite Worlds' }),
  ).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Сервер доступен')
})
