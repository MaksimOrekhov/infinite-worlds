CREATE TABLE `assignments` (
	`campaign_id` text NOT NULL,
	`id` text NOT NULL,
	`npc_id` text NOT NULL,
	`summary` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`due_tick` integer NOT NULL,
	`origin_event_seq` integer NOT NULL,
	`resolved_event_seq` integer,
	PRIMARY KEY(`campaign_id`, `id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`npc_id`) REFERENCES `npcs`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`origin_event_seq`) REFERENCES `world_events`(`campaign_id`,`seq`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`resolved_event_seq`) REFERENCES `world_events`(`campaign_id`,`seq`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "assignment_status_fields" CHECK("assignments"."due_tick" >= 0 AND (
    ("assignments"."status" = 'active' AND "assignments"."resolved_event_seq" IS NULL)
    OR ("assignments"."status" IN ('completed', 'failed') AND "assignments"."resolved_event_seq" IS NOT NULL
      AND "assignments"."resolved_event_seq" >= "assignments"."origin_event_seq")
  ))
);
--> statement-breakpoint
CREATE INDEX `assignments_due` ON `assignments` (`campaign_id`,`status`,`due_tick`);--> statement-breakpoint
CREATE TABLE `campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`settings_json` text NOT NULL,
	`visual_passport_json` text NOT NULL,
	`world_version` integer DEFAULT 0 NOT NULL,
	`game_tick` integer DEFAULT 0 NOT NULL,
	`player_location_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`id`,`player_location_id`) REFERENCES `locations`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "campaign_nonnegative" CHECK("campaigns"."world_version" >= 0 AND "campaigns"."game_tick" >= 0)
);
--> statement-breakpoint
CREATE TABLE `facts` (
	`campaign_id` text NOT NULL,
	`id` text NOT NULL,
	`statement` text NOT NULL,
	`established_event_seq` integer,
	PRIMARY KEY(`campaign_id`, `id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`established_event_seq`) REFERENCES `world_events`(`campaign_id`,`seq`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `locations` (
	`campaign_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`known_to_player` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`campaign_id`, `id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "location_visibility" CHECK("locations"."known_to_player" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `npc_knowledge` (
	`campaign_id` text NOT NULL,
	`npc_id` text NOT NULL,
	`fact_id` text NOT NULL,
	`learned_event_seq` integer,
	PRIMARY KEY(`campaign_id`, `npc_id`, `fact_id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`npc_id`) REFERENCES `npcs`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`fact_id`) REFERENCES `facts`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`learned_event_seq`) REFERENCES `world_events`(`campaign_id`,`seq`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `npcs` (
	`campaign_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`location_id` text NOT NULL,
	`status` text NOT NULL,
	`profile_json` text NOT NULL,
	`known_to_player` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`campaign_id`, `id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`location_id`) REFERENCES `locations`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "npc_status" CHECK("npcs"."status" IN ('active', 'dead')),
	CONSTRAINT "npc_visibility" CHECK("npcs"."known_to_player" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `player_knowledge` (
	`campaign_id` text NOT NULL,
	`fact_id` text NOT NULL,
	`disclosed_text` text NOT NULL,
	`learned_event_seq` integer,
	PRIMARY KEY(`campaign_id`, `fact_id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`fact_id`) REFERENCES `facts`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`learned_event_seq`) REFERENCES `world_events`(`campaign_id`,`seq`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `relationships` (
	`campaign_id` text NOT NULL,
	`source_npc_id` text NOT NULL,
	`target_npc_id` text,
	`trust` integer NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`source_npc_id`) REFERENCES `npcs`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`target_npc_id`) REFERENCES `npcs`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "relationship_trust" CHECK("relationships"."trust" BETWEEN -100 AND 100 AND "relationships"."source_npc_id" IS NOT "relationships"."target_npc_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `relationships_npc` ON `relationships` (`campaign_id`,`source_npc_id`,`target_npc_id`) WHERE "relationships"."target_npc_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `relationships_player` ON `relationships` (`campaign_id`,`source_npc_id`) WHERE "relationships"."target_npc_id" IS NULL;--> statement-breakpoint
CREATE TABLE `scenes` (
	`campaign_id` text NOT NULL,
	`world_version` integer NOT NULL,
	`turn_id` text,
	`public_scene_json` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`campaign_id`, `world_version`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`turn_id`,`world_version`) REFERENCES `turns`(`campaign_id`,`id`,`result_version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "scene_turn" CHECK(("scenes"."world_version" = 0 AND "scenes"."turn_id" IS NULL)
    OR ("scenes"."world_version" > 0 AND "scenes"."turn_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scenes_campaign_id_turn_id_unique` ON `scenes` (`campaign_id`,`turn_id`);--> statement-breakpoint
CREATE TABLE `story_bibles` (
	`campaign_id` text PRIMARY KEY NOT NULL,
	`schema_version` integer NOT NULL,
	`mystery_fact_id` text NOT NULL,
	`outline_json` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`mystery_fact_id`) REFERENCES `facts`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "story_bible_version" CHECK("story_bibles"."schema_version" = 1)
);
--> statement-breakpoint
CREATE TABLE `turns` (
	`campaign_id` text NOT NULL,
	`id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`expected_version` integer NOT NULL,
	`result_version` integer,
	`status` text NOT NULL,
	`attempt_no` integer NOT NULL,
	`lease_until` integer,
	`failure_code` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`campaign_id`, `id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "turn_version_and_attempt" CHECK("turns"."expected_version" >= 0 AND "turns"."attempt_no" >= 1),
	CONSTRAINT "turn_status_fields" CHECK(
    ("turns"."status" = 'pending' AND "turns"."lease_until" IS NOT NULL AND "turns"."lease_until" > "turns"."updated_at"
      AND "turns"."result_version" IS NULL AND "turns"."failure_code" IS NULL)
    OR ("turns"."status" = 'committed' AND "turns"."lease_until" IS NULL AND "turns"."failure_code" IS NULL
      AND "turns"."result_version" IS NOT NULL AND "turns"."result_version" = "turns"."expected_version" + 1)
    OR ("turns"."status" = 'failed' AND "turns"."lease_until" IS NULL AND "turns"."result_version" IS NULL
      AND "turns"."failure_code" IS NOT NULL AND "turns"."failure_code" IN ('interrupted', 'temporary', 'rejected'))
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX `turns_one_pending` ON `turns` (`campaign_id`) WHERE "turns"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX `turns_campaign_id_idempotency_key_unique` ON `turns` (`campaign_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `turns_campaign_id_result_version_unique` ON `turns` (`campaign_id`,`result_version`);--> statement-breakpoint
CREATE UNIQUE INDEX `turns_campaign_id_id_result_version_unique` ON `turns` (`campaign_id`,`id`,`result_version`);--> statement-breakpoint
CREATE TABLE `usage_records` (
	`campaign_id` text NOT NULL,
	`id` text NOT NULL,
	`turn_id` text NOT NULL,
	`attempt_no` integer NOT NULL,
	`operation_id` text NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`status` text NOT NULL,
	`input_tokens` integer,
	`cached_input_tokens` integer,
	`output_tokens` integer,
	`reasoning_tokens` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`campaign_id`, `id`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`turn_id`) REFERENCES `turns`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "usage_counts" CHECK("usage_records"."attempt_no" > 0 AND (
    ("usage_records"."status" = 'unknown' AND "usage_records"."input_tokens" IS NULL AND "usage_records"."cached_input_tokens" IS NULL
      AND "usage_records"."output_tokens" IS NULL AND "usage_records"."reasoning_tokens" IS NULL)
    OR ("usage_records"."status" = 'recorded' AND "usage_records"."input_tokens" IS NOT NULL AND "usage_records"."input_tokens" >= 0
      AND "usage_records"."output_tokens" IS NOT NULL AND "usage_records"."output_tokens" >= 0
      AND ("usage_records"."cached_input_tokens" IS NULL OR "usage_records"."cached_input_tokens" BETWEEN 0 AND "usage_records"."input_tokens")
      AND ("usage_records"."reasoning_tokens" IS NULL OR "usage_records"."reasoning_tokens" BETWEEN 0 AND "usage_records"."output_tokens"))
  ))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `usage_records_campaign_id_operation_id_unique` ON `usage_records` (`campaign_id`,`operation_id`);--> statement-breakpoint
CREATE TABLE `world_events` (
	`campaign_id` text NOT NULL,
	`seq` integer NOT NULL,
	`turn_id` text NOT NULL,
	`game_tick` integer NOT NULL,
	`type` text NOT NULL,
	`payload_json` text NOT NULL,
	`cause_event_seq` integer,
	PRIMARY KEY(`campaign_id`, `seq`),
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`turn_id`) REFERENCES `turns`(`campaign_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`,`cause_event_seq`) REFERENCES `world_events`(`campaign_id`,`seq`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "event_order" CHECK("world_events"."seq" > 0 AND "world_events"."game_tick" >= 0
    AND ("world_events"."cause_event_seq" IS NULL OR "world_events"."cause_event_seq" < "world_events"."seq"))
);
--> statement-breakpoint
CREATE TRIGGER `campaign_progress` BEFORE UPDATE ON `campaigns`
WHEN NEW.game_tick < OLD.game_tick OR NEW.world_version NOT IN (OLD.world_version, OLD.world_version + 1)
BEGIN SELECT RAISE(ABORT, 'Invalid campaign progress'); END;
--> statement-breakpoint
CREATE TRIGGER `facts_no_update` BEFORE UPDATE ON `facts`
BEGIN SELECT RAISE(ABORT, 'Canonical facts are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER `facts_no_delete` BEFORE DELETE ON `facts`
BEGIN SELECT RAISE(ABORT, 'Canonical facts are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER `story_bibles_no_update` BEFORE UPDATE ON `story_bibles`
BEGIN SELECT RAISE(ABORT, 'Story Bible is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER `story_bibles_no_delete` BEFORE DELETE ON `story_bibles`
BEGIN SELECT RAISE(ABORT, 'Story Bible is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER `world_events_no_update` BEFORE UPDATE ON `world_events`
BEGIN SELECT RAISE(ABORT, 'World events are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `world_events_no_delete` BEFORE DELETE ON `world_events`
BEGIN SELECT RAISE(ABORT, 'World events are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `scenes_no_update` BEFORE UPDATE ON `scenes`
BEGIN SELECT RAISE(ABORT, 'Committed scenes are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER `scenes_no_delete` BEFORE DELETE ON `scenes`
BEGIN SELECT RAISE(ABORT, 'Committed scenes are immutable'); END;
