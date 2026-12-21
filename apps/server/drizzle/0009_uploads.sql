ALTER TYPE "public"."track_source" ADD VALUE 'upload';--> statement-breakpoint
ALTER TABLE "tracks" DROP CONSTRAINT "tracks_source_key";--> statement-breakpoint
ALTER TABLE "tracks" ADD COLUMN "uploader_id" integer;--> statement-breakpoint
ALTER TABLE "tracks" ADD COLUMN "is_public" boolean;--> statement-breakpoint
ALTER TABLE "tracks" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "tracks_uploader_idx" ON "tracks" USING btree ("uploader_id") WHERE uploader_id is not null;--> statement-breakpoint
ALTER TABLE "tracks" ADD CONSTRAINT "tracks_source_key" CHECK ((source = 'itunes' and itunes_id is not null) or (source = 'youtube' and video_id is not null) or (source::text = 'upload' and uploader_id is not null));