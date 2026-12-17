ALTER TABLE "workspaces" DROP CONSTRAINT "workspaces_owner_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "brand_logo_url" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "brand_accent_color" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "brand_background_color" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "brand_heading_font" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "brand_body_font" text;