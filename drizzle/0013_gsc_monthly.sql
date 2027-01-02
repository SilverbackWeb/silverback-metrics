CREATE TABLE "gsc_monthly" (
	"client_id" uuid NOT NULL,
	"month" text NOT NULL,
	"searches" integer DEFAULT 0 NOT NULL,
	"page1" integer DEFAULT 0 NOT NULL,
	"top3" integer DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gsc_monthly_client_id_month_pk" PRIMARY KEY("client_id","month")
);
--> statement-breakpoint
ALTER TABLE "gsc_monthly" ADD CONSTRAINT "gsc_monthly_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;