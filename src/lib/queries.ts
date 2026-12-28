import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { notFound } from "next/navigation";
import { db, schema } from "@/db";
import { costsForMonth, currentMonth, monthRange, shiftMonth, withDisplayChannel } from "./reports";

/** Resolve ?m=YYYY-MM against the client's time zone; never past the current month. */
export function resolveMonth(param: string | undefined, tz: string) {
  const now = currentMonth(tz);
  const ym = param && /^\d{4}-\d{2}$/.test(param) && param <= now ? param : now;
  return { ym, prev: shiftMonth(ym, -1), next: ym < now ? shiftMonth(ym, 1) : null };
}

/** A month's leads, with old-tracker leads that have no source shown as "unattributed" (see displayChannel). */
export async function leadsInMonth(clientId: string, ym: string, tz: string) {
  const { start, end } = monthRange(ym, tz);
  return leadsBetween(clientId, start, end);
}

/** Leads created in [start, end), newest first, shown as in leadsInMonth. */
export async function leadsBetween(clientId: string, start: Date, end: Date) {
  const rows = await db.select().from(schema.leads)
    .where(and(eq(schema.leads.clientId, clientId), gte(schema.leads.createdAt, start), lt(schema.leads.createdAt, end)))
    .orderBy(desc(schema.leads.createdAt), desc(schema.leads.id));
  return rows.map(withDisplayChannel);
}

/** A lead, only if it belongs to this client. Callers must have passed requireClient(clientId). */
export async function loadLead(clientId: string, leadId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(leadId)) notFound();
  const [lead] = await db.select().from(schema.leads).where(and(eq(schema.leads.id, leadId), eq(schema.leads.clientId, clientId))).limit(1);
  if (!lead) notFound();
  return withDisplayChannel(lead);
}


/**
 * What each channel cost in a month, in cents: Google Ads and Local Services spend synced from Google,
 * plus (only when includeMonthly) the recurring costs entered on the Setup tab. Those can include
 * Silverback's own fees, so they are never shown to client logins: pass includeMonthly only for the team.
 */
export async function channelCostsInMonth(clientId: string, ym: string, tz: string, includeMonthly = false) {
  const { start, end } = monthRange(ym, tz);
  return channelCostsBetween(clientId, start, end, tz, includeMonthly);
}

/**
 * channelCostsInMonth for any span. A monthly cost counts in full for each whole month in the span and
 * by share of days for a part of a month.
 */
export async function channelCostsBetween(clientId: string, start: Date, end: Date, tz: string, includeMonthly = false) {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const [spend, manual] = await Promise.all([
    db.select({
      lsa: sql<boolean>`${schema.adsDaily.channelType} = 'LOCAL_SERVICES'`,
      micros: sql<number>`sum(${schema.adsDaily.costMicros})::float8`,
    }).from(schema.adsDaily)
      .where(and(eq(schema.adsDaily.clientId, clientId), gte(schema.adsDaily.day, day(start)), lt(schema.adsDaily.day, day(end))))
      .groupBy(sql`1`),
    includeMonthly ? db.select().from(schema.channelCosts).where(eq(schema.channelCosts.clientId, clientId)) : Promise.resolve([]),
  ]);
  const recurring = new Map<string, number>();
  if (manual.length) {
    for (let ym = currentMonth(tz, start); ; ym = shiftMonth(ym, 1)) {
      const r = monthRange(ym, tz);
      if (r.start >= end) break;
      const share = (Math.min(r.end.getTime(), end.getTime()) - Math.max(r.start.getTime(), start.getTime())) / (r.end.getTime() - r.start.getTime());
      for (const [ch, c] of costsForMonth(manual, ym)) recurring.set(ch, (recurring.get(ch) ?? 0) + Math.round(c * share));
    }
  }
  const cost = new Map(recurring);
  for (const r of spend) {
    const ch = r.lsa ? "local_services" : "google_ads";
    cost.set(ch, (cost.get(ch) ?? 0) + Math.round((r.micros ?? 0) / 1e4));
  }
  return { cost, hasAdSpend: spend.length > 0, recurring };
}

/** GA4 visits in a month by default channel group, biggest first (empty if GA4 isn't connected). */
export async function visitsInMonth(clientId: string, ym: string, tz: string) {
  const { start, end } = monthRange(ym, tz);
  return visitsBetween(clientId, start, end);
}

export async function visitsBetween(clientId: string, start: Date, end: Date) {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  return db.select({
    channelGroup: schema.ga4Daily.channelGroup,
    sessions: sql<number>`sum(${schema.ga4Daily.sessions})::int`,
    engaged: sql<number>`sum(${schema.ga4Daily.engagedSessions})::int`,
    keyEvents: sql<number>`sum(${schema.ga4Daily.keyEvents})::float8`,
  }).from(schema.ga4Daily)
    .where(and(eq(schema.ga4Daily.clientId, clientId), gte(schema.ga4Daily.day, day(start)), lt(schema.ga4Daily.day, day(end))))
    .groupBy(schema.ga4Daily.channelGroup)
    .orderBy(desc(sql`sum(${schema.ga4Daily.sessions})`));
}

/**
 * Search Console by month for the last `months` months: clicks, impressions, average position (weighted by
 * impressions, as Search Console averages it; kept for the team's agent, not shown to clients), and how many
 * different searches the site showed up for and was on page 1 for (null until that month is counted).
 */
export async function searchByMonth(clientId: string, months = 13) {
  const since = new Date(); since.setUTCDate(1); since.setUTCMonth(since.getUTCMonth() - (months - 1));
  const [daily, monthly] = await Promise.all([
    db.select({
      month: sql<string>`to_char(${schema.gscDaily.day}, 'YYYY-MM')`,
      clicks: sql<number>`sum(${schema.gscDaily.clicks})::int`,
      impressions: sql<number>`sum(${schema.gscDaily.impressions})::int`,
      position: sql<number | null>`(sum(${schema.gscDaily.avgPosition} * ${schema.gscDaily.impressions}) / nullif(sum(case when ${schema.gscDaily.avgPosition} is not null then ${schema.gscDaily.impressions} end), 0))::float8`,
      days: sql<number>`count(*)::int`,
    }).from(schema.gscDaily).where(and(eq(schema.gscDaily.clientId, clientId), gte(schema.gscDaily.day, since.toISOString().slice(0, 10))))
      .groupBy(sql`1`).orderBy(sql`1`),
    db.select().from(schema.gscMonthly).where(and(eq(schema.gscMonthly.clientId, clientId), gte(schema.gscMonthly.month, since.toISOString().slice(0, 7)))),
  ]);
  return daily.map((d) => {
    const m = monthly.find((x) => x.month === d.month);
    return { ...d, searches: m?.searches ?? null, page1: m?.page1 ?? null, top3: m?.top3 ?? null };
  });
}

/**
 * Taps on a phone link on the website in a month, by the visitor's latest source. Repeat taps by the same
 * visitor on the same day count once. A tap is not a call (CallRail records real calls), so these are never
 * counted as leads.
 */
export async function phoneClicksInMonth(clientId: string, ym: string, tz: string) {
  const { start, end } = monthRange(ym, tz);
  return phoneClicksBetween(clientId, start, end, tz);
}

export async function phoneClicksBetween(clientId: string, start: Date, end: Date, tz: string) {
  const rows = await db.execute<{ channel: string | null; clicks: number }>(sql`
    select t.channel, count(distinct (e.visitor_id::text || ':' || (e.ts at time zone ${tz})::date::text))::int as clicks
    from ${schema.events} e
    join ${schema.sites} s on s.id = e.site_id
    left join ${schema.visitors} v on v.id = e.visitor_id
    left join ${schema.touches} t on t.id = v.last_touch_id
    where s.client_id = ${clientId} and e.type = 'tel_click' and e.ts >= ${start} and e.ts < ${end}
    group by 1 order by 2 desc`);
  return rows.rows.map((r) => ({ channel: r.channel ?? "direct", clicks: Number(r.clicks) }));
}
