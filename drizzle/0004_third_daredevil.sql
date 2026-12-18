CREATE TYPE "public"."message_channel" AS ENUM('email', 'sms');--> statement-breakpoint
CREATE TYPE "public"."message_trigger" AS ENUM('questionnaire', 'final_payment_reminder', 'before_event', 'after_event', 'manual');--> statement-breakpoint
CREATE TABLE "message_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"system_key" text,
	"name" text NOT NULL,
	"channel" "message_channel" NOT NULL,
	"trigger" "message_trigger" NOT NULL,
	"offset_days" integer,
	"subject" text,
	"body" text NOT NULL,
	"cta_label" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_templates_workspace_system_key_idx" ON "message_templates" USING btree ("workspace_id","system_key");