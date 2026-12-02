CREATE TABLE `campaign_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`kind` text NOT NULL,
	`input_json` text NOT NULL,
	`request_hash` text NOT NULL,
	`checkpoint_json` text,
	`status` text NOT NULL,
	`attempt_no` integer NOT NULL,
	`lease_until` integer,
	`world_version` integer,
	`trigger_seq` integer,
	`trigger_key` text,
	`error` text,
	`created_at` integer NOT NULL,
	CONSTRAINT "campaign_job_kind" CHECK(("campaign_jobs"."kind" = 'creation' AND "campaign_jobs"."world_version" IS NULL AND "campaign_jobs"."trigger_seq" IS NULL) OR
  ("campaign_jobs"."kind" = 'director' AND "campaign_jobs"."world_version" >= 0 AND "campaign_jobs"."trigger_seq" > 0 AND "campaign_jobs"."trigger_key" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_jobs_trigger` ON `campaign_jobs` (`campaign_id`,`trigger_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_jobs_campaign_id_id_unique` ON `campaign_jobs` (`campaign_id`,`id`);--> statement-breakpoint
CREATE TABLE `__new_usage_records` (
	`campaign_id` text NOT NULL,
	`id` text NOT NULL,
	`turn_id` text,
	`job_id` text,
	`attempt_no` integer NOT NULL,
	`operation_id` text NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`status` text NOT NULL,
	`operation` text,
	`billing_state` text,
	`owner` text,
	`request_digest` text,
	`actual_model` text,
	`service_tier` text,
	`tariff_version` text,
	`reserved_nano` integer,
	`actual_nano` integer,
	`input_upper` integer,
	`output_limit` integer,
	`cache_write_30m` integer,
	`cache_write_12h` integer,
	`first_output_ms` integer,
	`first_text_ms` integer,
	`latency_ms` integer,
	`result` text,
	`provider_request_id` text,
	`provider_response_id` text,
	`report_digest` text,
	`sent_at` integer,
	`completed_at` integer,
	`slot_held` integer DEFAULT 0 NOT NULL,
	`input_tokens` integer,
	`cached_input_tokens` integer,
	`output_tokens` integer,
	`reasoning_tokens` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`campaign_id`, `id`),
	FOREIGN KEY (`campaign_id`,`turn_id`) REFERENCES `turns`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`job_id`) REFERENCES `campaign_jobs`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "usage_parent" CHECK(("__new_usage_records"."turn_id" IS NULL) <> ("__new_usage_records"."job_id" IS NULL)),
	CONSTRAINT "usage_counts" CHECK("__new_usage_records"."attempt_no" > 0 AND (
    ("__new_usage_records"."status" = 'unknown' AND "__new_usage_records"."input_tokens" IS NULL AND "__new_usage_records"."cached_input_tokens" IS NULL
      AND "__new_usage_records"."output_tokens" IS NULL AND "__new_usage_records"."reasoning_tokens" IS NULL)
    OR ("__new_usage_records"."status" = 'recorded' AND "__new_usage_records"."input_tokens" IS NOT NULL AND "__new_usage_records"."input_tokens" >= 0
      AND "__new_usage_records"."output_tokens" IS NOT NULL AND "__new_usage_records"."output_tokens" >= 0
      AND ("__new_usage_records"."cached_input_tokens" IS NULL OR "__new_usage_records"."cached_input_tokens" BETWEEN 0 AND "__new_usage_records"."input_tokens")
      AND ("__new_usage_records"."reasoning_tokens" IS NULL OR "__new_usage_records"."reasoning_tokens" BETWEEN 0 AND "__new_usage_records"."output_tokens"))
  ))
);
--> statement-breakpoint
INSERT INTO `__new_usage_records`("campaign_id", "id", "turn_id", "job_id", "attempt_no", "operation_id", "provider", "model", "status", "operation", "billing_state", "owner", "request_digest", "actual_model", "service_tier", "tariff_version", "reserved_nano", "actual_nano", "input_upper", "output_limit", "cache_write_30m", "cache_write_12h", "first_output_ms", "first_text_ms", "latency_ms", "result", "provider_request_id", "provider_response_id", "report_digest", "sent_at", "completed_at", "slot_held", "input_tokens", "cached_input_tokens", "output_tokens", "reasoning_tokens", "created_at") SELECT "campaign_id", "id", "turn_id", NULL, "attempt_no", "operation_id", "provider", "model", "status", "operation", "billing_state", "owner", "request_digest", "actual_model", "service_tier", "tariff_version", "reserved_nano", "actual_nano", "input_upper", "output_limit", "cache_write_30m", "cache_write_12h", "first_output_ms", "first_text_ms", "latency_ms", "result", "provider_request_id", "provider_response_id", "report_digest", "sent_at", "completed_at", "slot_held", "input_tokens", "cached_input_tokens", "output_tokens", "reasoning_tokens", "created_at" FROM `usage_records`;--> statement-breakpoint
DROP TABLE `usage_records`;--> statement-breakpoint
ALTER TABLE `__new_usage_records` RENAME TO `usage_records`;--> statement-breakpoint
CREATE UNIQUE INDEX `usage_attempt_operation` ON `usage_records` (`campaign_id`,`turn_id`,`attempt_no`,`operation`) WHERE "usage_records"."operation" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `usage_job_attempt_operation` ON `usage_records` (`campaign_id`,`job_id`,`attempt_no`,`operation`) WHERE "usage_records"."job_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `usage_billing_state` ON `usage_records` (`billing_state`,`slot_held`);--> statement-breakpoint
CREATE INDEX `usage_campaign_turn` ON `usage_records` (`campaign_id`,`turn_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `usage_records_campaign_id_operation_id_unique` ON `usage_records` (`campaign_id`,`operation_id`);