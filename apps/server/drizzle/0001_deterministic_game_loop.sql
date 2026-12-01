CREATE TABLE `scheduled_events` (
	`campaign_id` text NOT NULL,
	`id` text NOT NULL,
	`effect_key` text NOT NULL,
	`due_tick` integer NOT NULL,
	`origin_event_seq` integer NOT NULL,
	`resolved_event_seq` integer,
	PRIMARY KEY(`campaign_id`, `id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`origin_event_seq`) REFERENCES `world_events`(`campaign_id`,`seq`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`resolved_event_seq`) REFERENCES `world_events`(`campaign_id`,`seq`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "scheduled_event_order" CHECK("scheduled_events"."due_tick" >= 0 AND
      ("scheduled_events"."resolved_event_seq" IS NULL OR "scheduled_events"."resolved_event_seq" >= "scheduled_events"."origin_event_seq"))
);
--> statement-breakpoint
CREATE INDEX `scheduled_due` ON `scheduled_events` (`campaign_id`,`due_tick`) WHERE "scheduled_events"."resolved_event_seq" IS NULL;--> statement-breakpoint
ALTER TABLE `assignments` ADD `task_key` text;--> statement-breakpoint
ALTER TABLE `scenes` ADD `choice_plans_json` text;--> statement-breakpoint
ALTER TABLE `turns` ADD `request_json` text;