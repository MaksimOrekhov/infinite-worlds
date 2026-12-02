import { parseArgs } from 'node:util'
import { z } from 'zod'
import { loadAiConfig } from '../ai/config.ts'
import { openMigratedDatabase, resolveDatabasePath } from './database.ts'
import { createFinance } from './finance.ts'

export function runFinanceCli(
  args: string[],
  print: (line: string) => void = console.log,
  databasePath?: string,
) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      benchmark: { type: 'boolean' },
      evidence: { type: 'string' },
      'expect-reserve-nanousd': { type: 'string' },
      'accept-remote-inflight-risk': { type: 'boolean' },
    },
  })
  const [command, campaignId, operationId, amount] = positionals
  const path = values.benchmark
    ? '.local/data/openai-benchmark.sqlite'
    : databasePath
  const db = openMigratedDatabase(resolveDatabasePath(path))
  const finance = createFinance(db, Date.now, !values.benchmark)
  try {
    if (command === 'list') {
      finance.recover()
      print(
        JSON.stringify(
          db
            .prepare(
              `
      SELECT campaign_id, operation_id, operation, provider_request_id, provider_response_id,
        actual_model, result, CAST(reserved_nano AS TEXT) AS reserved_nano, billing_state, sent_at
      FROM usage_records WHERE billing_state IN ('unknown', 'unpriced', 'dispatching') ORDER BY created_at
    `,
            )
            .all(),
          null,
          2,
        ),
      )
    } else if (command === 'counts') {
      print(
        JSON.stringify(
          db
            .prepare(
              `
      SELECT
        COUNT(CASE WHEN event = 'count_requested' THEN 1 END) AS requested,
        COUNT(CASE WHEN event = 'count_finished' THEN 1 END) AS finished,
        COUNT(CASE WHEN event = 'count_finished' AND json_extract(detail, '$.tokens') IS NOT NULL THEN 1 END) AS returned_count
      FROM ai_finance_audit
      WHERE event IN ('count_requested', 'count_finished')
    `,
            )
            .get(),
          null,
          2,
        ),
      )
    } else {
      const evidence = z.string().trim().min(8).max(500).parse(values.evidence)
      if (command === 'allow-unknown') {
        if (
          values.benchmark ||
          !values['accept-remote-inflight-risk'] ||
          positionals.length !== 2
        )
          throw new Error(
            'Expected one game operation and explicit acceptance of remote in-flight risk',
          )
        const expected = z
          .string()
          .regex(/^[1-9][0-9]{0,15}$/u)
          .parse(values['expect-reserve-nanousd'])
        const accepted = finance.allowUnknown(
          z.uuid().parse(campaignId),
          BigInt(expected),
          evidence,
          values['accept-remote-inflight-risk'],
        )
        print(
          JSON.stringify({
            accepted,
            operationId: campaignId,
            reservedNano: expected,
          }),
        )
      } else if (command === 'reconcile') {
        finance.reconcile(
          z.uuid().parse(campaignId),
          z.uuid().parse(operationId),
          BigInt(
            z
              .string()
              .regex(/^[0-9]{1,16}$/u)
              .parse(amount),
          ),
          evidence,
        )
      } else if (command === 'unblock') {
        finance.unblock(evidence)
      } else if (command === 'configure') {
        const config = loadAiConfig(process.env)
        if (config.mode !== 'openai')
          throw new Error('Expected explicit OpenAI budget settings')
        finance.configure(config.budget, evidence)
      } else
        throw new Error(
          'Use list, counts, allow-unknown, reconcile, unblock or configure',
        )
    }
  } finally {
    db.close()
  }
}

if (import.meta.main) runFinanceCli(process.argv.slice(2))
