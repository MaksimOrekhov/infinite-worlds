import { parseArgs } from 'node:util'
import { z } from 'zod'
import { loadAiConfig } from '../ai/config.ts'
import { openMigratedDatabase, resolveDatabasePath } from './database.ts'
import { createFinance } from './finance.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { benchmark: { type: 'boolean' }, evidence: { type: 'string' } },
})
const [command, campaignId, operationId, amount] = positionals
const path = values.benchmark
  ? '.local/data/openai-benchmark.sqlite'
  : undefined
const db = openMigratedDatabase(resolveDatabasePath(path))
const finance = createFinance(db, Date.now)
try {
  if (command === 'list') {
    finance.recover()
    console.log(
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
    console.log(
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
    if (command === 'reconcile') {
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
    } else throw new Error('Use list, counts, reconcile, unblock or configure')
  }
} finally {
  db.close()
}
