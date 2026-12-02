CREATE TABLE `ai_budget` (
	`id` integer PRIMARY KEY NOT NULL,
	`policy` text NOT NULL,
	`blocked` text,
	`retry_after` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ai_finance_audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`campaign_id` text,
	`operation_id` text,
	`event` text NOT NULL,
	`detail` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `turns` ADD `ai_failure_detail` text CHECK (
  `ai_failure_detail` IS NULL OR (
    `status` = 'failed' AND `failure_detail` IS NULL AND COALESCE(CASE `failure_code`
      WHEN 'rejected' THEN `ai_failure_detail` IN ('provider_auth', 'provider_refused', 'attempt_limit', 'input_limit', 'input_unverified')
      WHEN 'temporary' THEN `ai_failure_detail` IN ('budget_exceeded', 'provider_busy', 'provider_incomplete')
    END, 0)
  )
);--> statement-breakpoint
ALTER TABLE `usage_records` ADD `operation` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `billing_state` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `owner` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `request_digest` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `actual_model` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `service_tier` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `tariff_version` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `reserved_nano` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `actual_nano` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `input_upper` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `output_limit` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `cache_write_30m` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `cache_write_12h` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `first_output_ms` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `first_text_ms` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `latency_ms` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `result` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `provider_request_id` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `provider_response_id` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `report_digest` text;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `sent_at` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `completed_at` integer;--> statement-breakpoint
ALTER TABLE `usage_records` ADD `slot_held` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `usage_attempt_operation` ON `usage_records` (`campaign_id`,`turn_id`,`attempt_no`,`operation`) WHERE "usage_records"."operation" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `usage_billing_state` ON `usage_records` (`billing_state`,`slot_held`);--> statement-breakpoint
CREATE INDEX `usage_campaign_turn` ON `usage_records` (`campaign_id`,`turn_id`);
--> statement-breakpoint
CREATE TRIGGER `ai_finance_audit_no_update`
BEFORE UPDATE ON `ai_finance_audit` BEGIN SELECT RAISE(ABORT, 'financial audit is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `ai_finance_audit_no_delete`
BEFORE DELETE ON `ai_finance_audit` BEGIN SELECT RAISE(ABORT, 'financial audit is append-only'); END;
