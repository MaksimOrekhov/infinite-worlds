CREATE TABLE `campaign_definitions` (
	`campaign_id` text PRIMARY KEY NOT NULL,
	`definition_json` text NOT NULL,
	`narrative_json` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
