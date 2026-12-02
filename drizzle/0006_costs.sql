CREATE TABLE "channel_costs" (
	"client_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"from_month" text NOT NULL,
	"monthly_cents" integer NOT NULL,
	"note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_costs_client_id_channel_from_month_pk" PRIMARY KEY("client_id","channel","from_month")
);
--> statement-breakpoint
ALTER TABLE "channel_costs" ADD CONSTRAINT "channel_costs_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;