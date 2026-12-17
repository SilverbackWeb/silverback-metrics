/**
 * First-cut data model. See docs/PLAN.md section 13.
 * Every client-facing query must be scoped by clientId (see src/lib/access.ts).
 */
import {
  pgTable, pgEnum, uuid, text, timestamp, jsonb, integer, boolean, date, bigint,
  index, uniqueIndex, primaryKey, doublePrecision,
} from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["agency_admin", "agency_staff", "client_owner", "client_viewer"]);
export const leadTypeEnum = pgEnum("lead_type", ["form", "call", "chat", "other"]);
export const leadStatusEnum = pgEnum("lead_status", ["new", "qualified", "spam", "won", "lost"]);
export const integrationKindEnum = pgEnum("integration_kind", ["ga4", "gsc", "google_ads", "gbp", "dataforseo", "twilio", "callrail", "ghl"]);

const created = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

// ---------- people and tenants ----------

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name"),
  isAgency: boolean("is_agency").default(false).notNull(), // agency staff see all clients
  agencyRole: roleEnum("agency_role"),
  passwordHash: text("password_hash"),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  // Set when the user resets their own password; sessions signed before it stop working.
  passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }),
  createdAt: created(),
});

/**
 * "Forgot password" requests. Only a SHA-256 hash of the emailed token is stored, so a database
 * leak can't be used to reset anyone's password. Rows with no user (unknown email) are kept only
 * to rate-limit by IP. Rows older than a day are deleted on the next request.
 */
export const passwordResets = pgTable("password_resets", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").unique(),
  ip: text("ip"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [index("password_resets_user_idx").on(t.userId, t.createdAt), index("password_resets_ip_idx").on(t.ip, t.createdAt)]);

export const clients = pgTable("clients", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  website: text("website"),
  logoUrl: text("logo_url"),
  timezone: text("timezone").default("America/Chicago").notNull(),
  defaultFormValueCents: integer("default_form_value_cents").default(0).notNull(),
  defaultCallValueCents: integer("default_call_value_cents").default(0).notNull(),
  minCallSecondsForLead: integer("min_call_seconds_for_lead").default(60).notNull(),
  clientsCanEditLeads: boolean("clients_can_edit_leads").default(true).notNull(),
  // Who gets "new lead" emails for this client (on top of the team's ALERT_EMAILS).
  alertEmails: jsonb("alert_emails").$type<string[]>().default([]).notNull(),
  // SEO: where to check rankings (DataForSEO location names, e.g. "Kirkwood,Missouri,United States"),
  // and how to spot the client's Google Business Profile in Maps results.
  rankLocations: jsonb("rank_locations").$type<string[]>().default([]).notNull(),
  gbpName: text("gbp_name"),
  // The listing found in Maps for each rank location: heat maps are centered on it and match it by CID.
  gbpPlaces: jsonb("gbp_places").$type<Record<string, { lat: number; lng: number; cid: string | null; title: string | null }>>().default({}).notNull(),
  rankCheckedAt: timestamp("rank_checked_at", { withTimezone: true }),
  rankCheckError: text("rank_check_error"),
  rankedSnapshotAt: timestamp("ranked_snapshot_at", { withTimezone: true }),
  // AI visibility: competitors to compare against in AI answers, and when the monthly AI check last ran.
  aiCompetitors: jsonb("ai_competitors").$type<{ name: string; domain: string | null }[]>().default([]).notNull(),
  aiCheckedAt: timestamp("ai_checked_at", { withTimezone: true }),
  aiCheckError: text("ai_check_error"),
  createdAt: created(),
});

export const memberships = pgTable("memberships", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  role: roleEnum("role").notNull(),
  createdAt: created(),
}, (t) => [primaryKey({ columns: [t.userId, t.clientId] })]);

export const sites = pgTable("sites", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  siteKey: text("site_key").notNull().unique(),       // public, goes in the snippet
  ingestToken: text("ingest_token").notNull(),         // secret, goes in the webhook URL
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  lastFieldSeenAt: timestamp("last_field_seen_at", { withTimezone: true }),
  createdAt: created(),
});

export const integrations = pgTable("integrations", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  kind: integrationKindEnum("kind").notNull(),
  externalId: text("external_id"),       // GA4 property ID, Ads customer ID, GBP location name, GSC site URL
  config: jsonb("config").$type<Record<string, unknown>>().default({}).notNull(), // e.g. measurementId, heat map grid
  credentialsEnc: text("credentials_enc"), // encrypted; agency-level creds live in env
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastSyncError: text("last_sync_error"),
  createdAt: created(),
}, (t) => [uniqueIndex("integrations_client_kind_ext").on(t.clientId, t.kind, t.externalId)]);

// ---------- tracking ----------

export const visitors = pgTable("visitors", {
  id: uuid("id").primaryKey(),            // vid from the snippet
  siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  gaClientId: text("ga_client_id"),
  firstTouchId: uuid("first_touch_id"),
  lastTouchId: uuid("last_touch_id"),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
});

export const touches = pgTable("touches", {
  id: uuid("id").primaryKey().defaultRandom(),
  siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  visitorId: uuid("visitor_id").notNull(),
  ts: timestamp("ts", { withTimezone: true }).notNull(),
  channel: text("channel").notNull(),
  landing: text("landing"),
  referrer: text("referrer"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmTerm: text("utm_term"),
  utmContent: text("utm_content"),
  gclid: text("gclid"),
  gbraid: text("gbraid"),
  wbraid: text("wbraid"),
  fbclid: text("fbclid"),
  msclkid: text("msclkid"),
}, (t) => [index("touches_visitor").on(t.visitorId, t.ts), index("touches_gclid").on(t.gclid)]);

export const events = pgTable("events", {
  id: uuid("id").primaryKey().defaultRandom(),
  siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  visitorId: uuid("visitor_id").notNull(),
  sessionId: uuid("session_id"),
  type: text("type").notNull(), // pageview | tel_click | form_submit | field_found
  url: text("url"),
  title: text("title"),
  data: jsonb("data"),
  ts: timestamp("ts", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("events_site_ts").on(t.siteId, t.ts), index("events_visitor").on(t.visitorId)]);

// ---------- leads ----------

export const leads = pgTable("leads", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  siteId: uuid("site_id").references(() => sites.id, { onDelete: "set null" }),
  visitorId: uuid("visitor_id"),
  type: leadTypeEnum("type").notNull(),
  source: text("source").notNull(), // elementor | webhook | snippet_backup | twilio | callrail | ghl
  status: leadStatusEnum("status").default("new").notNull(),
  spamReasons: jsonb("spam_reasons").$type<string[]>(),
  name: text("name"),
  email: text("email"),
  phone: text("phone"),
  message: text("message"),
  formName: text("form_name"),
  pageUrl: text("page_url"),
  // attribution snapshot (denormalized for fast reports)
  channel: text("channel").notNull(),
  firstChannel: text("first_channel"),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmTerm: text("utm_term"),
  utmContent: text("utm_content"),
  landingPage: text("landing_page"),
  referrer: text("referrer"),
  gclid: text("gclid"),
  gaClientId: text("ga_client_id"),
  firstTouch: jsonb("first_touch"),
  lastTouch: jsonb("last_touch"),
  // resolved from Google Ads click_view (phase 2)
  adsCampaignId: text("ads_campaign_id"),
  adsCampaignName: text("ads_campaign_name"),
  adsAdGroupName: text("ads_ad_group_name"),
  adsKeyword: text("ads_keyword"),
  // calls (phase 3)
  callDurationSec: integer("call_duration_sec"),
  recordingUrl: text("recording_url"),
  // value
  valueCents: integer("value_cents"),
  saleCents: integer("sale_cents"),
  offlineConversionSentAt: timestamp("offline_conversion_sent_at", { withTimezone: true }),
  externalId: text("external_id"), // the source system's ID (CallRail call ID), so webhook retries don't duplicate
  raw: jsonb("raw"),
  createdAt: created(),
}, (t) => [
  uniqueIndex("leads_client_source_ext").on(t.clientId, t.source, t.externalId),
  index("leads_client_created").on(t.clientId, t.createdAt),
  index("leads_visitor").on(t.visitorId),
  index("leads_gclid").on(t.gclid),
]);

/** Who changed a lead's status or value, and when (clients and team can both edit). */
export const leadEdits = pgTable("lead_edits", {
  id: uuid("id").primaryKey().defaultRandom(),
  leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  userName: text("user_name"),
  field: text("field").notNull(), // status | value | sale
  oldValue: text("old_value"),
  newValue: text("new_value"),
  createdAt: created(),
}, (t) => [index("lead_edits_lead").on(t.leadId, t.createdAt)]);

// ---------- synced metrics (phase 2-3) ----------

export const adsDaily = pgTable("ads_daily", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  campaignId: text("campaign_id").notNull(),
  campaignName: text("campaign_name"),
  impressions: integer("impressions").default(0).notNull(),
  clicks: integer("clicks").default(0).notNull(),
  costMicros: bigint("cost_micros", { mode: "number" }).default(0).notNull(),
  conversions: doublePrecision("conversions").default(0).notNull(),
  channelType: text("channel_type").default("").notNull(), // SEARCH, PERFORMANCE_MAX, LOCAL_SERVICES, ...
}, (t) => [primaryKey({ columns: [t.clientId, t.day, t.campaignId] })]);

/**
 * Monthly costs we can't read from an ad platform: SEO retainer, GBP management, Meta or Yelp spend, agency fees.
 * A row applies from fromMonth ("YYYY-MM") every month until a later row for the same channel replaces it
 * (enter 0 to stop it). These add to the Google Ads and Local Services spend synced into ads_daily.
 */
export const channelCosts = pgTable("channel_costs", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  fromMonth: text("from_month").notNull(),
  monthlyCents: integer("monthly_cents").notNull(),
  note: text("note"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.clientId, t.channel, t.fromMonth] })]);

/** The team's written summary for a client's monthly report (month is "YYYY-MM"). */
export const reportNotes = pgTable("report_notes", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  month: text("month").notNull(),
  summary: text("summary").default("").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.clientId, t.month] })]);

/** Silverback's one Google sign-in (agency account): covers Google Ads, Local Services, Search Console. */
export const googleAuth = pgTable("google_auth", {
  id: text("id").primaryKey(), // always "agency"
  email: text("email"),
  refreshTokenEnc: text("refresh_token_enc").notNull(),
  scopes: text("scopes"),
  connectedAt: timestamp("connected_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Top Search Console searches and pages for the last 28 days, replaced on each sync. */
export const gscTop = pgTable("gsc_top", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // query | page
  key: text("key").notNull(),
  clicks: integer("clicks").default(0).notNull(),
  impressions: integer("impressions").default(0).notNull(),
  position: doublePrecision("position"),
}, (t) => [primaryKey({ columns: [t.clientId, t.kind, t.key] })]);

export const ga4Daily = pgTable("ga4_daily", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  channelGroup: text("channel_group").notNull(),
  sessions: integer("sessions").default(0).notNull(),
  users: integer("users").default(0).notNull(),
  engagedSessions: integer("engaged_sessions").default(0).notNull(),
  keyEvents: doublePrecision("key_events").default(0).notNull(),
}, (t) => [primaryKey({ columns: [t.clientId, t.day, t.channelGroup] })]);

export const gscDaily = pgTable("gsc_daily", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  clicks: integer("clicks").default(0).notNull(),
  impressions: integer("impressions").default(0).notNull(),
  avgPosition: doublePrecision("avg_position"),
}, (t) => [primaryKey({ columns: [t.clientId, t.day] })]);

/**
 * Search Console per calendar month: how many different searches the site showed up for, and how many of those it
 * averaged page 1 (position 10 or better) or the top 3 on. Google leaves out very rare searches, so these undercount a little.
 */
export const gscMonthly = pgTable("gsc_monthly", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // YYYY-MM
  searches: integer("searches").default(0).notNull(),
  page1: integer("page1").default(0).notNull(),
  top3: integer("top3").default(0).notNull(),
  syncedAt: timestamp("synced_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.clientId, t.month] })]);

export const gbpDaily = pgTable("gbp_daily", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  location: text("location").notNull(),
  day: date("day").notNull(),
  calls: integer("calls").default(0).notNull(),
  websiteClicks: integer("website_clicks").default(0).notNull(),
  directionRequests: integer("direction_requests").default(0).notNull(),
  impressionsMaps: integer("impressions_maps").default(0).notNull(),
  impressionsSearch: integer("impressions_search").default(0).notNull(),
}, (t) => [primaryKey({ columns: [t.clientId, t.location, t.day] })]);

// ---------- rankings and heat maps (phase 3) ----------

export const rankKeywords = pgTable("rank_keywords", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  keyword: text("keyword").notNull(),
  locationCode: integer("location_code"), // DataForSEO location
  trackOrganic: boolean("track_organic").default(true).notNull(),
  trackMaps: boolean("track_maps").default(true).notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("rank_keywords_client_kw").on(t.clientId, t.keyword)]);

export const rankResults = pgTable("rank_results", {
  keywordId: uuid("keyword_id").notNull().references(() => rankKeywords.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  engine: text("engine").notNull(), // organic | maps
  location: text("location").default("").notNull(),
  position: integer("position"),     // null = not in results
  url: text("url"),
  // Organic checks only: did Google show an AI Overview for this search, and did it cite the client's site?
  aiOverview: boolean("ai_overview"),
  aiCited: boolean("ai_cited"),
  aiCitedUrl: text("ai_cited_url"),
  aiSources: jsonb("ai_sources").$type<string[]>(), // the sites the AI Overview cited, in order
  checkedAt: timestamp("checked_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.keywordId, t.day, t.engine, t.location] })]);

/** Every keyword the client's site shows up for in Google (DataForSEO Labs), saved per snapshot. */
export const rankedKeywords = pgTable("ranked_keywords", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  keyword: text("keyword").notNull(),
  position: integer("position").notNull(),
  url: text("url"),
  searchVolume: integer("search_volume"),
  etv: doublePrecision("etv"), // estimated monthly visits from this keyword
}, (t) => [primaryKey({ columns: [t.clientId, t.day, t.keyword] })]);

export const heatmapScans = pgTable("heatmap_scans", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  keywordId: uuid("keyword_id").notNull().references(() => rankKeywords.id, { onDelete: "cascade" }),
  centerLat: doublePrecision("center_lat").notNull(),
  centerLng: doublePrecision("center_lng").notNull(),
  gridSize: integer("grid_size").default(7).notNull(),
  radiusMiles: doublePrecision("radius_miles").default(5).notNull(),
  targetCid: text("target_cid"), // the client's Google Maps CID / place ID
  location: text("location").default("").notNull(), // which rank location (GBP listing) this scan is for
  token: text("token"),              // checked on DataForSEO's postback
  status: text("status").default("queued").notNull(),
  error: text("error"),
  createdAt: created(),
});

export const heatmapPoints = pgTable("heatmap_points", {
  scanId: uuid("scan_id").notNull().references(() => heatmapScans.id, { onDelete: "cascade" }),
  row: integer("row").notNull(),
  col: integer("col").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rank: integer("rank"), // null = not in top 20
}, (t) => [primaryKey({ columns: [t.scanId, t.row, t.col] })]);

// ---------- AI visibility ----------

/** GA4 visits referred by AI assistants (ChatGPT, Perplexity, Gemini, ...), by day and landing page. */
export const ga4AiDaily = pgTable("ga4_ai_daily", {
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  assistant: text("assistant").notNull(), // key from ai-sources.ts
  landingPage: text("landing_page").default("").notNull(),
  sessions: integer("sessions").default(0).notNull(),
  engagedSessions: integer("engaged_sessions").default(0).notNull(),
  keyEvents: doublePrecision("key_events").default(0).notNull(),
}, (t) => [primaryKey({ columns: [t.clientId, t.day, t.assistant, t.landingPage] })]);

/** Questions a customer might ask an AI assistant ("best electrician in Kirkwood MO"), checked monthly. */
export const aiPrompts = pgTable("ai_prompts", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  prompt: text("prompt").notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("ai_prompts_client_prompt").on(t.clientId, t.prompt)]);

/** What one AI assistant answered to one prompt on one day, and whether the client (and competitors) were in it. */
export const aiAnswers = pgTable("ai_answers", {
  promptId: uuid("prompt_id").notNull().references(() => aiPrompts.id, { onDelete: "cascade" }),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  engine: text("engine").notNull(), // chatgpt | gemini | perplexity
  mentioned: boolean("mentioned").default(false).notNull(),
  cited: boolean("cited").default(false).notNull(), // linked the client's website as a source
  rank: integer("rank"), // 1 = the first business named in the answer
  competitors: jsonb("competitors").$type<string[]>().default([]).notNull(), // competitor names mentioned
  sources: jsonb("sources").$type<string[]>().default([]).notNull(), // sites cited, in order
  answer: text("answer"),
  error: text("error"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.promptId, t.day, t.engine] }), index("ai_answers_client_day").on(t.clientId, t.day)]);

// ---------- technical site audits ----------

export type AuditIssue = { check: string; label: string; severity: "high" | "medium" | "low"; count: number; urls: string[] };
export type AuditPage = { url: string; status: number | null; score: number | null; title: string | null; loadMs: number | null; issues: string[] };
export type AuditBrokenLink = { from: string; to: string; status: number | null; type: string | null };
export type AuditSpeed = { url: string; device: "mobile"; performance: number | null; seo: number | null; accessibility: number | null; bestPractices: number | null;
  lcpMs: number | null; cls: number | null; tbtMs: number | null; fcpMs: number | null; speedIndexMs: number | null };
export type AuditSummary = {
  score: number | null; pagesCrawled: number; pagesInQueue: number; stopReason: string | null; cms: string | null; server: string | null;
  brokenLinks: number; brokenResources: number; duplicateTitles: number; duplicateDescriptions: number; duplicateContent: number;
  redirectLoops: number; nonIndexable: number; linksInternal: number; linksExternal: number;
  ssl: { valid: boolean | null; expires: string | null };
  domainChecks: Record<string, boolean>; // sitemap, robots_txt, ssl, http2, test_https_redirect, ...
};

/**
 * One crawl of a site (DataForSEO On-Page API), monthly per client, or on request (team or the SEO agent).
 * client_id is null for a prospect's site audited at the agent's request.
 */
export const siteAudits = pgTable("site_audits", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").references(() => clients.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  taskId: text("task_id"),
  token: text("token").notNull(), // checked on DataForSEO's pingback
  status: text("status").default("crawling").notNull(), // crawling | done | failed
  maxPages: integer("max_pages").notNull(),
  requestedBy: text("requested_by").default("schedule").notNull(), // schedule | team | agent
  summary: jsonb("summary").$type<AuditSummary>(),
  issues: jsonb("issues").$type<AuditIssue[]>(),
  pages: jsonb("pages").$type<AuditPage[]>(),
  brokenLinks: jsonb("broken_links").$type<AuditBrokenLink[]>(),
  speed: jsonb("speed").$type<AuditSpeed>(),
  error: text("error"),
  createdAt: created(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("site_audits_client_idx").on(t.clientId, t.createdAt), index("site_audits_domain_idx").on(t.domain, t.createdAt)]);

/**
 * What Silverback did for a client, and when: written by the team (Work log tab) or by Silverback's SEO agent
 * (add_work_log tool). client_visible = false keeps an entry out of the PDF sent to the client.
 * Never put fees or lead contact details here; the agent can read every entry.
 */
export type WorkItem = { text: string; why?: string | null };

export const workLog = pgTable("work_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  day: date("day").notNull(), // YYYY-MM-DD, the client's local date the work was done
  title: text("title").notNull(),
  details: text("details"), // a short summary / why, shown under the title
  items: jsonb("items").$type<WorkItem[]>().default([]).notNull(), // checklist: what we did, and why
  category: text("category").default("Other").notNull(),
  url: text("url"),
  clientVisible: boolean("client_visible").default(true).notNull(),
  source: text("source").default("team").notNull(), // team | agent
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: created(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("work_log_client_day_idx").on(t.clientId, t.day)]);
