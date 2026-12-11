CREATE TABLE "site_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid,
	"domain" text NOT NULL,
	"task_id" text,
	"token" text NOT NULL,
	"status" text DEFAULT 'crawling' NOT NULL,
	"max_pages" integer NOT NULL,
	"requested_by" text DEFAULT 'schedule' NOT NULL,
	"summary" jsonb,
	"issues" jsonb,
	"pages" jsonb,
	"broken_links" jsonb,
	"speed" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "site_audits" ADD CONSTRAINT "site_audits_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_audits_client_idx" ON "site_audits" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX "site_audits_domain_idx" ON "site_audits" USING btree ("domain","created_at");