/** Nightly pulls from Google Ads (incl. Local Services), Search Console and GA4, per client. */
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { connection, ga4Report, gaql, gsc } from "./google";
import { aiAssistant, aiSourcePattern } from "./ai-sources";

const DAY = 864e5;
/** First sync of a GA4 or Search Console integration pulls this much history (Search Console keeps 16 months). */
export const HISTORY_DAYS = 480;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** "2026-11-17 10:20:00" in the client's time zone -> Date (UTC). */
export function zonedToUtc(local: string, tz: string) {
  const asUtc = new Date(local.replace(" ", "T").slice(0, 19) + "Z");
  if (Number.isNaN(asUtc.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(asUtc).reduce<Record<string, string>>((a, p) => ((a[p.type] = p.value), a), {});
  const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return new Date(asUtc.getTime() - (shown - asUtc.getTime()));
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function adsRows(clientId: string, results: Row[]) {
  return results.map((r) => ({
    clientId, day: r.segments.date as string, campaignId: String(r.campaign.id), campaignName: r.campaign.name ?? null,
    impressions: Number(r.metrics?.impressions ?? 0), clicks: Number(r.metrics?.clicks ?? 0),
    costMicros: Number(r.metrics?.costMicros ?? 0), conversions: Number(r.metrics?.conversions ?? 0),
    channelType: r.campaign.advertisingChannelType ?? "",
  }));
}

export function lsaLeads(client: { id: string; timezone: string; defaultCallValueCents: number; defaultFormValueCents: number }, results: Row[]) {
  return results.map((r) => {
    const l = r.localServicesLead ?? {};
    const c = l.contactDetails ?? {};
    const type = l.leadType === "PHONE_CALL" ? "call" : l.leadType === "MESSAGE" ? "chat" : "other";
    const declined = ["DECLINED", "CONSUMER_DECLINED", "WIPED_OUT", "DISABLED"].includes(l.leadStatus);
    return {
      clientId: client.id, type: type as "call" | "chat" | "other", source: "lsa", externalId: String(l.resourceName ?? l.id),
      status: (declined ? "spam" : "new") as "spam" | "new", spamReasons: declined ? [`Google marked it ${String(l.leadStatus).toLowerCase().replace(/_/g, " ")}`] : null,
      name: c.consumerName ?? null, phone: c.phoneNumber ?? null, email: c.email ?? null,
      channel: "local_services", utmSource: "google", utmMedium: "lsa",
      valueCents: declined ? null : (type === "call" ? client.defaultCallValueCents : client.defaultFormValueCents) || null,
      raw: { lsa: { type: l.leadType, status: l.leadStatus, charged: l.leadCharged ?? null, categoryId: l.categoryId ?? null } },
      ...(l.creationDateTime ? { createdAt: zonedToUtc(l.creationDateTime, client.timezone) ?? new Date() } : {}),
    };
  });
}

/** Account settings the Verify screen checks: auto-tagging and the account-level final URL suffix. */
export function adsAccountSettings(rows: Row[]) {
  const c = rows[0]?.customer ?? {};
  return { autoTagging: typeof c.autoTaggingEnabled === "boolean" ? c.autoTaggingEnabled : false, finalUrlSuffix: (c.finalUrlSuffix as string | undefined) || null };
}

async function syncAds(client: typeof schema.clients.$inferSelect, customerId: string) {
  const res = await gaql(customerId, `SELECT segments.date, campaign.id, campaign.name, campaign.advertising_channel_type,
    metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
    FROM campaign WHERE segments.date BETWEEN '${iso(new Date(Date.now() - 40 * DAY))}' AND '${iso(new Date())}' AND metrics.impressions > 0`);
  const rows = adsRows(client.id, res);
  if (rows.length) await db.insert(schema.adsDaily).values(rows).onConflictDoUpdate({
    target: [schema.adsDaily.clientId, schema.adsDaily.day, schema.adsDaily.campaignId],
    set: { campaignName: sql`excluded.campaign_name`, impressions: sql`excluded.impressions`, clicks: sql`excluded.clicks`, costMicros: sql`excluded.cost_micros`, conversions: sql`excluded.conversions`, channelType: sql`excluded.channel_type` },
  });

  // Local Services Ads leads live in the same Ads account. Accounts without LSA just return nothing.
  if (rows.some((r) => r.channelType === "LOCAL_SERVICES")) {
    const since = new Date(Date.now() - 40 * DAY).toISOString().slice(0, 19).replace("T", " ");
    const leads = await gaql(customerId, `SELECT local_services_lead.resource_name, local_services_lead.id, local_services_lead.lead_type,
      local_services_lead.contact_details, local_services_lead.lead_status, local_services_lead.creation_date_time,
      local_services_lead.lead_charged, local_services_lead.category_id
      FROM local_services_lead WHERE local_services_lead.creation_date_time >= '${since}'`);
    const vals = lsaLeads(client, leads);
    if (vals.length) await db.insert(schema.leads).values(vals).onConflictDoNothing();
  }
}

async function syncGsc(clientId: string, site: string, history = false) {
  const enc = encodeURIComponent(site);
  const end = new Date(Date.now() - 2 * DAY), start = new Date(Date.now() - (history ? HISTORY_DAYS : 95) * DAY);
  const daily = await gsc(`sites/${enc}/searchAnalytics/query`, { startDate: iso(start), endDate: iso(end), dimensions: ["date"], rowLimit: 1000 });
  const rows = ((daily.rows ?? []) as Row[]).map((r) => ({ clientId, day: r.keys[0] as string, clicks: Math.round(r.clicks), impressions: Math.round(r.impressions), avgPosition: r.position ?? null }));
  if (rows.length) await db.insert(schema.gscDaily).values(rows).onConflictDoUpdate({
    target: [schema.gscDaily.clientId, schema.gscDaily.day],
    set: { clicks: sql`excluded.clicks`, impressions: sql`excluded.impressions`, avgPosition: sql`excluded.avg_position` },
  });
  const s28 = iso(new Date(Date.now() - 30 * DAY));
  const [q, p] = await Promise.all(["query", "page"].map((dim) =>
    gsc(`sites/${enc}/searchAnalytics/query`, { startDate: s28, endDate: iso(end), dimensions: [dim], rowLimit: 25 })));
  const top = [...((q.rows ?? []) as Row[]).map((r) => ({ kind: "query", r })), ...((p.rows ?? []) as Row[]).map((r) => ({ kind: "page", r }))]
    .map(({ kind, r }) => ({ clientId, kind, key: String(r.keys[0]).slice(0, 500), clicks: Math.round(r.clicks), impressions: Math.round(r.impressions), position: r.position ?? null }));
  // Question-style and long searches: the kind AI Overviews and AI assistants answer. Search Console's API doesn't
  // separate AI Overview or AI Mode traffic, so these are the closest signal it gives.
  const qs = await gsc(`sites/${enc}/searchAnalytics/query`, { startDate: s28, endDate: iso(end), dimensions: ["query"], rowLimit: 25,
    dimensionFilterGroups: [{ filters: [{ dimension: "query", operator: "includingRegex", expression: QUESTION_PATTERN }] }] });
  for (const r of (qs.rows ?? []) as Row[]) top.push({ clientId, kind: "question", key: String(r.keys[0]).slice(0, 500), clicks: Math.round(r.clicks), impressions: Math.round(r.impressions), position: r.position ?? null });
  await db.delete(schema.gscTop).where(eq(schema.gscTop.clientId, clientId));
  if (top.length) await db.insert(schema.gscTop).values(top).onConflictDoNothing();
  await syncGscMonthly(clientId, enc, end);
}

/** Months filled in per sync beyond the latest two, so the backfill stays inside the Worker's per-request limits. */
export const MONTHLY_BACKFILL_PER_SYNC = 4;

/**
 * The calendar months (with their date ranges) to count searches for: always the latest two (Search Console data
 * settles a few days after a month ends), plus up to `backfill` of the newest months not stored yet, back ~16 months.
 */
export function monthsToCount(end: Date, have: Set<string>, backfill = MONTHLY_BACKFILL_PER_SYNC) {
  const earliest = iso(new Date(end.getTime() - (HISTORY_DAYS - 5) * DAY));
  const last = iso(end);
  const all: { month: string; start: string; end: string }[] = [];
  for (let y = +last.slice(0, 4), m = +last.slice(5, 7); ; m === 1 ? (y--, m = 12) : m--) {
    const month = `${y}-${String(m).padStart(2, "0")}`;
    const first = `${month}-01`, lastDay = iso(new Date(Date.UTC(y, m, 0)));
    if (lastDay < earliest) break;
    all.push({ month, start: first < earliest ? earliest : first, end: lastDay > last ? last : lastDay });
  }
  return [...all.slice(0, 2), ...all.slice(2).filter((x) => !have.has(x.month)).slice(0, backfill)];
}

/** Search Console query rows for one month -> how many searches, and how many averaged page 1 / the top 3. */
export function countSearches(rows: Row[]) {
  const pos = rows.map((r) => Number(r.position)).filter((p) => Number.isFinite(p));
  return { searches: rows.length, page1: pos.filter((p) => p < 10.5).length, top3: pos.filter((p) => p < 3.5).length };
}

async function syncGscMonthly(clientId: string, enc: string, end: Date) {
  const have = new Set((await db.select({ month: schema.gscMonthly.month }).from(schema.gscMonthly).where(eq(schema.gscMonthly.clientId, clientId))).map((r) => r.month));
  for (const m of monthsToCount(end, have)) {
    const res = await gsc(`sites/${enc}/searchAnalytics/query`, { startDate: m.start, endDate: m.end, dimensions: ["query"], rowLimit: 25000 });
    const c = countSearches((res.rows ?? []) as Row[]);
    await db.insert(schema.gscMonthly).values({ clientId, month: m.month, ...c }).onConflictDoUpdate({
      target: [schema.gscMonthly.clientId, schema.gscMonthly.month],
      set: { searches: c.searches, page1: c.page1, top3: c.top3, syncedAt: new Date() },
    });
  }
}

/** RE2: starts with a question word, contains "?", or is 6+ words long. */
export const QUESTION_PATTERN = "^(who|what|when|where|why|how|which|is|are|can|could|do|does|did|should|will|would)\\s|\\?|^(\\S+\\s+){5,}\\S+";

/** GA4 rows (date, sessionSource, landingPage) from AI assistants -> ga4_ai_daily rows, merged per assistant. */
export function ga4AiRows(clientId: string, report: Row) {
  const out = new Map<string, { clientId: string; day: string; assistant: string; landingPage: string; sessions: number; engagedSessions: number; keyEvents: number }>();
  for (const r of (report.rows ?? []) as Row[]) {
    const d = String(r.dimensionValues?.[0]?.value ?? "");
    const assistant = aiAssistant(String(r.dimensionValues?.[1]?.value ?? ""));
    if (!assistant || !/^\d{8}$/.test(d)) continue;
    const day = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    const page = String(r.dimensionValues?.[2]?.value ?? "").replace(/^\(not set\)$/, "").slice(0, 500);
    const m = (i: number) => Number(r.metricValues?.[i]?.value ?? 0);
    const k = `${day}|${assistant}|${page}`;
    const cur = out.get(k) ?? { clientId, day, assistant, landingPage: page, sessions: 0, engagedSessions: 0, keyEvents: 0 };
    cur.sessions += Math.round(m(0)); cur.engagedSessions += Math.round(m(1)); cur.keyEvents += m(2);
    out.set(k, cur);
  }
  return [...out.values()];
}

async function syncGa4Ai(clientId: string, propertyId: string, history = false) {
  const report = await ga4Report(propertyId, {
    dateRanges: [{ startDate: history ? `${HISTORY_DAYS}daysAgo` : "35daysAgo", endDate: "yesterday" }],
    dimensions: [{ name: "date" }, { name: "sessionSource" }, { name: "landingPage" }],
    metrics: [{ name: "sessions" }, { name: "engagedSessions" }, { name: "keyEvents" }],
    dimensionFilter: { filter: { fieldName: "sessionSource", stringFilter: { matchType: "PARTIAL_REGEXP", value: aiSourcePattern(), caseSensitive: false } } },
    limit: 25000,
  });
  const rows = ga4AiRows(clientId, report);
  for (let k = 0; k < rows.length; k += 500) await db.insert(schema.ga4AiDaily).values(rows.slice(k, k + 500)).onConflictDoUpdate({
    target: [schema.ga4AiDaily.clientId, schema.ga4AiDaily.day, schema.ga4AiDaily.assistant, schema.ga4AiDaily.landingPage],
    set: { sessions: sql`excluded.sessions`, engagedSessions: sql`excluded.engaged_sessions`, keyEvents: sql`excluded.key_events` },
  });
}

/** GA4 runReport rows (date, sessionDefaultChannelGroup) -> ga4_daily rows. */
export function ga4Rows(clientId: string, report: Row) {
  return ((report.rows ?? []) as Row[]).map((r) => {
    const d = String(r.dimensionValues?.[0]?.value ?? "");
    const m = (i: number) => Number(r.metricValues?.[i]?.value ?? 0);
    return {
      clientId, day: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, channelGroup: String(r.dimensionValues?.[1]?.value || "Unassigned"),
      sessions: Math.round(m(0)), users: Math.round(m(1)), engagedSessions: Math.round(m(2)), keyEvents: m(3),
    };
  }).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.day));
}

async function syncGa4(clientId: string, propertyId: string, history = false) {
  const report = await ga4Report(propertyId, {
    dateRanges: [{ startDate: history ? `${HISTORY_DAYS}daysAgo` : "35daysAgo", endDate: "yesterday" }],
    dimensions: [{ name: "date" }, { name: "sessionDefaultChannelGroup" }],
    metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "engagedSessions" }, { name: "keyEvents" }],
    limit: 25000,
  });
  const rows = ga4Rows(clientId, report);
  if (rows.length) await db.insert(schema.ga4Daily).values(rows).onConflictDoUpdate({
    target: [schema.ga4Daily.clientId, schema.ga4Daily.day, schema.ga4Daily.channelGroup],
    set: { sessions: sql`excluded.sessions`, users: sql`excluded.users`, engagedSessions: sql`excluded.engaged_sessions`, keyEvents: sql`excluded.key_events` },
  });
}

/** Sync one client's Google integrations, recording success or the error on each. */
export async function syncClient(clientId: string) {
  const [client] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)).limit(1);
  if (!client) return;
  const ints = await db.select().from(schema.integrations)
    .where(and(eq(schema.integrations.clientId, clientId), inArray(schema.integrations.kind, ["google_ads", "gsc", "ga4"])));
  for (const i of ints) {
    if (!i.externalId) continue;
    try {
      if (i.kind === "google_ads") {
        await syncAds(client, i.externalId);
        const settings = adsAccountSettings(await gaql(i.externalId, "SELECT customer.auto_tagging_enabled, customer.final_url_suffix FROM customer"));
        await db.update(schema.integrations).set({ config: { ...i.config, ...settings } }).where(eq(schema.integrations.id, i.id));
      }
      else {
        // The first sync pulls about 16 months of history, so past months' reports have search and visit data too.
        const history = !i.config?.historyLoaded;
        const aiHistory = !i.config?.aiHistoryLoaded; // AI referrals were added later: their first sync pulls history too
        if (i.kind === "ga4") { await syncGa4(client.id, i.externalId, history); await syncGa4Ai(client.id, i.externalId, aiHistory); }
        else await syncGsc(client.id, i.externalId, history);
        if (history || (i.kind === "ga4" && aiHistory)) await db.update(schema.integrations).set({ config: { ...i.config, historyLoaded: true, ...(i.kind === "ga4" ? { aiHistoryLoaded: true } : {}) } }).where(eq(schema.integrations.id, i.id));
      }
      await db.update(schema.integrations).set({ lastSyncAt: new Date(), lastSyncError: null }).where(eq(schema.integrations.id, i.id));
    } catch (e) {
      await db.update(schema.integrations).set({ lastSyncAt: new Date(), lastSyncError: (e as Error).message.slice(0, 300) }).where(eq(schema.integrations.id, i.id));
    }
  }
}

/** Hourly: sync up to `n` clients whose Google data is more than 20 hours old. */
export async function googleHourly(n = 3) {
  if (!(await connection())) return [];
  const due = await db.selectDistinct({ clientId: schema.integrations.clientId }).from(schema.integrations)
    .where(and(inArray(schema.integrations.kind, ["google_ads", "gsc", "ga4"]), sql`${schema.integrations.externalId} is not null`,
      or(isNull(schema.integrations.lastSyncAt), lt(schema.integrations.lastSyncAt, new Date(Date.now() - 20 * 3600e3)))))
    .limit(n);
  for (const d of due) await syncClient(d.clientId);
  return due.map((d) => d.clientId);
}
