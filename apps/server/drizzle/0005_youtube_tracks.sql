CREATE TYPE "public"."track_source" AS ENUM('itunes', 'youtube');--> statement-breakpoint
ALTER TABLE "tracks" ALTER COLUMN "itunes_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "settings" SET DEFAULT '{"autoplay":true,"chartCountry":"kr","repeat":"off","youtube":false}'::jsonb;--> statement-breakpoint
ALTER TABLE "tracks" ADD COLUMN "source" "track_source" DEFAULT 'itunes' NOT NULL;--> statement-breakpoint
ALTER TABLE "tracks" ADD COLUMN "video_id" text;--> statement-breakpoint
ALTER TABLE "tracks" ADD CONSTRAINT "tracks_video_id_unique" UNIQUE("video_id");--> statement-breakpoint
ALTER TABLE "tracks" ADD CONSTRAINT "tracks_source_key" CHECK ((source = 'itunes' and itunes_id is not null) or (source = 'youtube' and video_id is not null));