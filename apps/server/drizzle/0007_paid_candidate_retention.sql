ALTER TABLE `background_generations` ADD `candidate_expires_at` integer;--> statement-breakpoint
ALTER TABLE `background_generations` ADD `candidate_limit_bytes` integer DEFAULT 65536 NOT NULL;