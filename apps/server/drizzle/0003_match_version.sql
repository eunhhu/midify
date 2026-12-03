ALTER TABLE "sources" ADD COLUMN "channel" text;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "matcher_version" integer DEFAULT 1 NOT NULL;