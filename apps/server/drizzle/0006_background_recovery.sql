CREATE TABLE `background_generations` (
	`job_id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`fence` integer DEFAULT 1 NOT NULL,
	`state` text NOT NULL,
	`response_id` text,
	`request_id` text,
	`remote_status` text,
	`deadline_at` integer NOT NULL,
	`recover_until` integer NOT NULL,
	`next_poll_at` integer NOT NULL,
	`auto_polls` integer DEFAULT 0 NOT NULL,
	`manual_polls` integer DEFAULT 0 NOT NULL,
	`candidate_json` text,
	FOREIGN KEY (`job_id`) REFERENCES `campaign_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`operation_id`) REFERENCES `usage_records`(`campaign_id`,`operation_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "background_generation_limits" CHECK("background_generations"."fence" > 0 AND "background_generations"."auto_polls" BETWEEN 0 AND 50 AND "background_generations"."manual_polls" BETWEEN 0 AND 8)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `background_generations_response_id_unique` ON `background_generations` (`response_id`);--> statement-breakpoint
CREATE TABLE `billing_exceptions` (
	`campaign_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`reserved_nano` integer NOT NULL,
	`accepted_at` integer NOT NULL,
	`resolved_at` integer,
	PRIMARY KEY(`campaign_id`, `operation_id`),
	FOREIGN KEY (`campaign_id`,`operation_id`) REFERENCES `usage_records`(`campaign_id`,`operation_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_one_active_exception` ON `billing_exceptions` ((1)) WHERE "billing_exceptions"."resolved_at" IS NULL;