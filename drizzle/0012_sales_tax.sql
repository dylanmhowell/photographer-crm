ALTER TABLE "jobs" ADD COLUMN "subtotal_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "tax_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "tax_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "packages" ADD COLUMN "tax_category" text DEFAULT 'service' NOT NULL;--> statement-breakpoint
ALTER TABLE "packages" ADD COLUMN "tax_preset_id" text;--> statement-breakpoint
ALTER TABLE "packages" ADD COLUMN "tax_rate_override_milli_pct" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "subtotal_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "tax_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "proposal_templates" ADD COLUMN "tax_preset_id" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "tax_label" text DEFAULT 'Sales tax' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "default_service_tax_rate_milli_pct" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "default_item_tax_rate_milli_pct" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "tax_presets" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "tax_report_period" text DEFAULT 'quarterly' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "tax_report_basis" text DEFAULT 'event_date' NOT NULL;