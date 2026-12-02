import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { notFound } from "next/navigation";
import { db, schema } from "@/db";
import { costsForMonth, currentMonth, monthRange, shiftMonth } from "./reports";

/** Resolve ?m=YYYY-MM against the client's time zone; never past the current month. */
export function resolveMonth(param: string | undefined, tz: string) {
  const now = currentMonth(tz);
  const ym = param && /^\d{4}-\d{2}$/.test(param) && param <= now ? param : now;
  return { ym, prev: shiftMonth(ym, -1), next: ym < now ? shiftMonth(ym, 1) : null };
}

export async function leadsInMonth(clientId: string, ym: string, tz: string) {
  const { start, end } = monthRange(ym, tz);
  return db.select().from(schema.leads)
    .where(and(eq(schema.leads.clientId, clientId), gte(schema.leads.createdAt, start), lt(schema.leads.createdAt, end)))
    .orderBy(desc(schema.leads.createdAt));
}

/** A lead, only if it belongs to this client. Callers must have passed requireClient(clientId). */
export async function loadLead(clientId: string, leadId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(leadId)) notFound();
  const [lead] = await db.select().from(schema.leads).where(and(eq(schema.leads.id, leadId), eq(schema.leads.clientId, clientId))).limit(1);
  if (!lead) notFound();
  return lead;
}


/**
 * What each channel cost in a month, in cents: Google Ads and Local Services spend synced from Google,
 * plus the recurring costs entered on the Setup tab (SEO retainer, other ad platforms, fees).
 */
export async function channelCostsInMonth(clientId: string, ym: string, tz: string) {
  const { start, end } = monthRange(ym, tz);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const [spend, manual] = await Promise.all([
    db.select({
      lsa: sql<boolean>`${schema.adsDaily.channelType} = 'LOCAL_SERVICES'`,
      micros: sql<number>`sum(${schema.adsDaily.costMicros})::float8`,
    }).from(schema.adsDaily)
      .where(and(eq(schema.adsDaily.clientId, clientId), gte(schema.adsDaily.day, day(start)), lt(schema.adsDaily.day, day(end))))
      .groupBy(sql`1`),
    db.select().from(schema.channelCosts).where(eq(schema.channelCosts.clientId, clientId)),
  ]);
  const cost = costsForMonth(manual, ym);
  for (const r of spend) {
    const ch = r.lsa ? "local_services" : "google_ads";
    cost.set(ch, (cost.get(ch) ?? 0) + Math.round((r.micros ?? 0) / 1e4));
  }
  return { cost, hasAdSpend: spend.length > 0, recurring: costsForMonth(manual, ym) };
}
