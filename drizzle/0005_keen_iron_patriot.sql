CREATE TABLE "proposal_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"intro" text,
	"package_section_title" text DEFAULT 'Choose your package' NOT NULL,
	"addons_section_title" text DEFAULT 'Optional add-ons' NOT NULL,
	"options" jsonb NOT NULL,
	"addons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"payment_schedule" jsonb NOT NULL,
	"automations" jsonb NOT NULL,
	"contract_body" text,
	"questionnaire_template" jsonb,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "proposal_template_id" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "proposal_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "proposal_selection" jsonb;--> statement-breakpoint
ALTER TABLE "proposal_templates" ADD CONSTRAINT "proposal_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_proposal_template_id_proposal_templates_id_fk" FOREIGN KEY ("proposal_template_id") REFERENCES "public"."proposal_templates"("id") ON DELETE set null ON UPDATE no action;