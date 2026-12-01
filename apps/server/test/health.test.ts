import { describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'

describe('GET /api/health', () => {
  it('reports a healthy server without opening a network port', async () => {
    const app = buildApp({ LOG_LEVEL: 'silent' })

    try {
      const response = await app.inject({ method: 'GET', url: '/api/health' })

      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual({ status: 'ok' })
    } finally {
      await app.close()
    }
  })

  it('rejects invalid server configuration', () => {
    expect(() => buildApp({ LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/)
  })
})
