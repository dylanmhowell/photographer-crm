ALTER TYPE "public"."message_trigger" ADD VALUE 'gallery_ready' BEFORE 'before_event';--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_provider" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_url" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_password" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_download_pin" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_cover_image_url" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_message" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_require_full_payment" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_shared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "gallery_viewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "default_gallery_provider" text;