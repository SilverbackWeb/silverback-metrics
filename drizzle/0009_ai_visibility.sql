CREATE TABLE "ai_answers" (
	"prompt_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"day" date NOT NULL,
	"engine" text NOT NULL,
	"mentioned" boolean DEFAULT false NOT NULL,
	"cited" boolean DEFAULT false NOT NULL,
	"rank" integer,
	"competitors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answer" text,
	"error" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_answers_prompt_id_day_engine_pk" PRIMARY KEY("prompt_id","day","engine")
);
--> statement-breakpoint
CREATE TABLE "ai_prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"prompt" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ga4_ai_daily" (
	"client_id" uuid NOT NULL,
	"day" date NOT NULL,
	"assistant" text NOT NULL,
	"landing_page" text DEFAULT '' NOT NULL,
	"sessions" integer DEFAULT 0 NOT NULL,
	"engaged_sessions" integer DEFAULT 0 NOT NULL,
	"key_events" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "ga4_ai_daily_client_id_day_assistant_landing_page_pk" PRIMARY KEY("client_id","day","assistant","landing_page")
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "ai_competitors" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "ai_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "ai_check_error" text;--> statement-breakpoint
ALTER TABLE "rank_results" ADD COLUMN "ai_overview" boolean;--> statement-breakpoint
ALTER TABLE "rank_results" ADD COLUMN "ai_cited" boolean;--> statement-breakpoint
ALTER TABLE "rank_results" ADD COLUMN "ai_cited_url" text;--> statement-breakpoint
ALTER TABLE "rank_results" ADD COLUMN "ai_sources" jsonb;--> statement-breakpoint
ALTER TABLE "ai_answers" ADD CONSTRAINT "ai_answers_prompt_id_ai_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."ai_prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_answers" ADD CONSTRAINT "ai_answers_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_prompts" ADD CONSTRAINT "ai_prompts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ga4_ai_daily" ADD CONSTRAINT "ga4_ai_daily_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_answers_client_day" ON "ai_answers" USING btree ("client_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_prompts_client_prompt" ON "ai_prompts" USING btree ("client_id","prompt");--> statement-breakpoint
-- Move existing visits and leads that came from an AI assistant into the new "ai_assistant" channel.
-- Same rule as classify(): an AI utm_source (ChatGPT adds utm_source=chatgpt.com), or no UTMs and an AI referrer.
UPDATE "touches" SET "channel" = 'ai_assistant' WHERE "channel" IN ('other_campaign', 'referral', 'organic_search') AND "gclid" IS NULL AND (lower(coalesce("utm_source", '')) ~ '^(https?://)?(www\.)?([a-z0-9-]+\.)*(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|copilot\.cloud\.microsoft|copilot\.com|claude\.ai|meta\.ai|grok\.com|deepseek\.com|chat\.mistral\.ai|you\.com)(/.*)?$|^(chatgpt|openai|perplexity|gemini|bard|copilot|claude|metaai|grok|deepseek|mistral)$' OR (coalesce("utm_source", '') = '' AND coalesce("utm_medium", '') = '' AND coalesce("utm_campaign", '') = '' AND lower(regexp_replace(coalesce("referrer", ''), '^[a-z]+://([^/?#]+).*$', '\1', 'i')) ~ '^(https?://)?(www\.)?([a-z0-9-]+\.)*(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|copilot\.cloud\.microsoft|copilot\.com|claude\.ai|meta\.ai|grok\.com|deepseek\.com|chat\.mistral\.ai|you\.com)(/.*)?$|^(chatgpt|openai|perplexity|gemini|bard|copilot|claude|metaai|grok|deepseek|mistral)$'));--> statement-breakpoint
UPDATE "leads" SET "channel" = 'ai_assistant' WHERE "channel" IN ('other_campaign', 'referral', 'organic_search') AND "gclid" IS NULL AND (lower(coalesce("utm_source", '')) ~ '^(https?://)?(www\.)?([a-z0-9-]+\.)*(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|copilot\.cloud\.microsoft|copilot\.com|claude\.ai|meta\.ai|grok\.com|deepseek\.com|chat\.mistral\.ai|you\.com)(/.*)?$|^(chatgpt|openai|perplexity|gemini|bard|copilot|claude|metaai|grok|deepseek|mistral)$' OR (coalesce("utm_source", '') = '' AND coalesce("utm_medium", '') = '' AND coalesce("utm_campaign", '') = '' AND lower(regexp_replace(coalesce("referrer", ''), '^[a-z]+://([^/?#]+).*$', '\1', 'i')) ~ '^(https?://)?(www\.)?([a-z0-9-]+\.)*(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|copilot\.cloud\.microsoft|copilot\.com|claude\.ai|meta\.ai|grok\.com|deepseek\.com|chat\.mistral\.ai|you\.com)(/.*)?$|^(chatgpt|openai|perplexity|gemini|bard|copilot|claude|metaai|grok|deepseek|mistral)$'));--> statement-breakpoint
UPDATE "leads" SET "first_channel" = 'ai_assistant' WHERE "first_channel" IN ('other_campaign', 'referral', 'organic_search') AND "first_touch" IS NOT NULL AND coalesce("first_touch"->>'gclid', '') = '' AND (lower(coalesce("first_touch"->>'utm_source', '')) ~ '^(https?://)?(www\.)?([a-z0-9-]+\.)*(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|copilot\.cloud\.microsoft|copilot\.com|claude\.ai|meta\.ai|grok\.com|deepseek\.com|chat\.mistral\.ai|you\.com)(/.*)?$|^(chatgpt|openai|perplexity|gemini|bard|copilot|claude|metaai|grok|deepseek|mistral)$' OR (coalesce("first_touch"->>'utm_source', '') = '' AND coalesce("first_touch"->>'utm_medium', '') = '' AND coalesce("first_touch"->>'utm_campaign', '') = '' AND lower(regexp_replace(coalesce("first_touch"->>'referrer', ''), '^[a-z]+://([^/?#]+).*$', '\1', 'i')) ~ '^(https?://)?(www\.)?([a-z0-9-]+\.)*(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|copilot\.cloud\.microsoft|copilot\.com|claude\.ai|meta\.ai|grok\.com|deepseek\.com|chat\.mistral\.ai|you\.com)(/.*)?$|^(chatgpt|openai|perplexity|gemini|bard|copilot|claude|metaai|grok|deepseek|mistral)$'));
