CREATE TYPE "public"."booking_kind" AS ENUM('call', 'portrait', 'other');--> statement-breakpoint
CREATE TYPE "public"."booking_status" AS ENUM('confirmed', 'requested', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."inquiry_status" AS ENUM('new', 'replied', 'call_booked', 'booked', 'lost', 'spam');--> statement-breakpoint
ALTER TYPE "public"."message_trigger" ADD VALUE 'inquiry_reply';--> statement-breakpoint
CREATE TABLE "booking_types" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"kind" "booking_kind" DEFAULT 'call' NOT NULL,
	"description" text,
	"duration_minutes" integer DEFAULT 30 NOT NULL,
	"slot_interval_minutes" integer DEFAULT 30 NOT NULL,
	"buffer_before_minutes" integer DEFAULT 0 NOT NULL,
	"buffer_after_minutes" integer DEFAULT 15 NOT NULL,
	"min_notice_hours" integer DEFAULT 12 NOT NULL,
	"max_advance_days" integer DEFAULT 60 NOT NULL,
	"schedule_mode" text DEFAULT 'fixed' NOT NULL,
	"sunset_offset_start_minutes" integer DEFAULT 90 NOT NULL,
	"sunset_offset_end_minutes" integer DEFAULT 0 NOT NULL,
	"sunset_round_minutes" integer DEFAULT 15 NOT NULL,
	"weekly_schedule" jsonb NOT NULL,
	"package_id" text,
	"location_text" text,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"booking_type_id" text,
	"job_id" text,
	"client_id" text,
	"status" "booking_status" DEFAULT 'confirmed' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"client_name" text NOT NULL,
	"client_email" text NOT NULL,
	"client_phone" text,
	"notes" text,
	"requested_date_label" text,
	"google_event_id" text,
	"cancel_token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "call_slot_invites" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"job_id" text,
	"inquiry_id" text,
	"booking_type_id" text,
	"token" text NOT NULL,
	"title" text NOT NULL,
	"message" text,
	"slots" jsonb NOT NULL,
	"selected_slot_id" text,
	"booking_id" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inquiries" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"client_id" text,
	"job_id" text,
	"status" "inquiry_status" DEFAULT 'new' NOT NULL,
	"source" text DEFAULT 'website' NOT NULL,
	"source_detail" text,
	"intake_method" text DEFAULT 'website_form' NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"event_type" text,
	"event_date" text,
	"event_date_text" text,
	"location" text,
	"message" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"referrer" text,
	"landing_page" text,
	"date_check" jsonb,
	"draft_template_id" text,
	"draft_subject" text,
	"draft_body" text,
	"draft_sms_body" text,
	"draft_slots" jsonb,
	"replied_at" timestamp with time zone,
	"sms_body" text,
	"sms_follow_up_due_at" timestamp with time zone,
	"sms_follow_up_sent_at" timestamp with time zone,
	"call_booked_at" timestamp with time zone,
	"booked_at" timestamp with time zone,
	"lost_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "location_label" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "latitude" double precision;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "longitude" double precision;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "google_calendar_account_email" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "google_calendar_refresh_token_enc" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "google_calendar_selected_ids" jsonb;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "google_calendar_write_id" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "external_ical_urls" jsonb;--> statement-breakpoint
ALTER TABLE "booking_types" ADD CONSTRAINT "booking_types_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_types" ADD CONSTRAINT "booking_types_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_booking_type_id_booking_types_id_fk" FOREIGN KEY ("booking_type_id") REFERENCES "public"."booking_types"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_slot_invites" ADD CONSTRAINT "call_slot_invites_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_slot_invites" ADD CONSTRAINT "call_slot_invites_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_slot_invites" ADD CONSTRAINT "call_slot_invites_inquiry_id_inquiries_id_fk" FOREIGN KEY ("inquiry_id") REFERENCES "public"."inquiries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_slot_invites" ADD CONSTRAINT "call_slot_invites_booking_type_id_booking_types_id_fk" FOREIGN KEY ("booking_type_id") REFERENCES "public"."booking_types"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_slot_invites" ADD CONSTRAINT "call_slot_invites_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "booking_types_workspace_slug_idx" ON "booking_types" USING btree ("workspace_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "bookings_cancel_token_idx" ON "bookings" USING btree ("cancel_token");--> statement-breakpoint
CREATE INDEX "bookings_workspace_starts_at_idx" ON "bookings" USING btree ("workspace_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "call_slot_invites_token_idx" ON "call_slot_invites" USING btree ("token");--> statement-breakpoint
CREATE INDEX "call_slot_invites_job_id_idx" ON "call_slot_invites" USING btree ("job_id","created_at");--> statement-breakpoint
CREATE INDEX "inquiries_workspace_created_at_idx" ON "inquiries" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "inquiries_job_id_idx" ON "inquiries" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "inquiries_sms_follow_up_due_idx" ON "inquiries" USING btree ("sms_follow_up_due_at");