CREATE INDEX "bookings_workspace_status_starts_at_idx" ON "bookings" USING btree ("workspace_id","status","starts_at");--> statement-breakpoint
CREATE INDEX "bookings_job_id_idx" ON "bookings" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "call_slot_invites_inquiry_id_idx" ON "call_slot_invites" USING btree ("inquiry_id","created_at");--> statement-breakpoint
CREATE INDEX "clients_workspace_updated_at_idx" ON "clients" USING btree ("workspace_id","updated_at");--> statement-breakpoint
CREATE INDEX "clients_workspace_email_idx" ON "clients" USING btree ("workspace_id","email");--> statement-breakpoint
CREATE INDEX "email_log_workspace_job_sent_at_idx" ON "email_log" USING btree ("workspace_id","job_id","sent_at");--> statement-breakpoint
CREATE INDEX "inquiries_workspace_status_created_at_idx" ON "inquiries" USING btree ("workspace_id","status","created_at");--> statement-breakpoint
CREATE INDEX "jobs_workspace_event_date_idx" ON "jobs" USING btree ("workspace_id","event_date");--> statement-breakpoint
CREATE INDEX "jobs_workspace_status_idx" ON "jobs" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "jobs_client_id_idx" ON "jobs" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "jobs_signwell_document_id_idx" ON "jobs" USING btree ("signwell_document_id");--> statement-breakpoint
CREATE INDEX "packages_workspace_sort_idx" ON "packages" USING btree ("workspace_id","sort_order");--> statement-breakpoint
CREATE INDEX "payments_job_id_idx" ON "payments" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "payments_workspace_status_idx" ON "payments" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "proposal_templates_workspace_sort_idx" ON "proposal_templates" USING btree ("workspace_id","sort_order");--> statement-breakpoint
CREATE INDEX "workspaces_owner_user_id_idx" ON "workspaces" USING btree ("owner_user_id");