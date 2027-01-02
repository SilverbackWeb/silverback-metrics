/** Report math. Pure functions over lead rows, unit-tested in test/reports.test.ts. */
import { CHANNEL_LABELS, type Channel } from "./attribution";

export type ReportLead = {
  createdAt: Date;
  channel: string;
  status: "new" | "qualified" | "spam" | "won" | "lost";
  type: string;
  valueCents: number | null;
  saleCents: number | null;
  landingPage: string | null;
};

export const CHANNEL_ORDER: Channel[] = ["google_ads", "local_services", "gbp", "organic_search", "ai_assistant", "paid_social", "microsoft_ads", "email", "other_campaign", "organic_social", "referral", "direct", "unattributed"];

/** Month the new tracker replaced the old one. Leads imported from the old tracker predate it. */
export const TRACKING_UPGRADE_LABEL = "December 2026";
const OLD_TRACKER_SOURCE = "sheet_import"; // = IMPORT_SOURCE in sheet-import.ts

/**
 * The channel to show for a lead. A lead imported from the old tracker that classified as Direct usually means
 * the old tracker recorded no source at all, so it shows as "Unattributed (old tracker)" rather than Direct.
 * Display only: the stored channel is never changed.
 */
export function displayChannel(l: { channel: string; source: string }): string {
  return l.source === OLD_TRACKER_SOURCE && l.channel === "direct" ? "unattributed" : l.channel;
}
export const withDisplayChannel = <T extends { channel: string; source: string }>(l: T): T => ({ ...l, channel: displayChannel(l) });

/**
 * Estimate of how many unattributed leads came from Google search, assuming they arrived in the same mix as
 * website visits that month (GA4's "Organic Search" share of sessions). Always shown as an estimate and never
 * added to the Organic Search count. Null when there is nothing to estimate or no GA4 visits.
 */
export function estimateOrganic(unattributed: number, visits: { channelGroup: string; sessions: number }[]) {
  const total = visits.reduce((a, v) => a + v.sessions, 0);
  if (!unattributed || !total) return null;
  const organic = visits.filter((v) => v.channelGroup === "Organic Search").reduce((a, v) => a + v.sessions, 0);
  const share = organic / total;
  return { share, sharePct: Math.round(share * 100), leads: Math.round(unattributed * share), of: unattributed, sessions: total };
}
export const isCounted = (l: Pick<ReportLead, "status">) => l.status !== "spam";
export const isQualified = (l: Pick<ReportLead, "status">) => l.status === "qualified" || l.status === "won";

/** Month as "YYYY-MM". Start/end are instants at local midnight in the client's time zone. */
export function monthRange(ym: string, tz: string) {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) throw new Error("bad month");
  const y = Number(m[1]), mo = Number(m[2]) - 1;
  return { start: zonedMidnight(y, mo, 1, tz), end: zonedMidnight(mo === 11 ? y + 1 : y, (mo + 1) % 12, 1, tz) };
}

export function currentMonth(tz: string, now = new Date()) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" }).formatToParts(now);
  return `${p.find((x) => x.type === "year")!.value}-${p.find((x) => x.type === "month")!.value}`;
}

export function shiftMonth(ym: string, by: number) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthLabel(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function zonedMidnight(y: number, mo: number, d: number, tz: string) {
  const guess = Date.UTC(y, mo, d);
  const offset = tzOffsetMs(new Date(guess), tz);
  return new Date(guess - offset - (tzOffsetMs(new Date(guess - offset), tz) - offset));
}

function tzOffsetMs(at: Date, tz: string) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - at.getTime();
}

/** Day of month (1-31) of an instant, in the client's time zone. */
export function localDay(at: Date, tz: string) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, day: "numeric" }).format(at));
}

export function summarize(leads: ReportLead[]) {
  const counted = leads.filter(isCounted);
  const won = counted.filter((l) => l.status === "won");
  return {
    leads: counted.length,
    qualified: counted.filter(isQualified).length,
    calls: counted.filter((l) => l.type === "call").length,
    forms: counted.filter((l) => l.type === "form").length,
    won: won.length,
    wonCents: won.reduce((a, l) => a + (l.saleCents ?? 0), 0),
    pipelineCents: counted.filter((l) => l.status !== "lost").reduce((a, l) => a + (l.status === "won" ? (l.saleCents ?? l.valueCents ?? 0) : (l.valueCents ?? 0)), 0),
    spam: leads.length - counted.length,
  };
}

export function byChannel(leads: ReportLead[]) {
  const counted = leads.filter(isCounted);
  return CHANNEL_ORDER.map((ch) => {
    const x = counted.filter((l) => l.channel === ch);
    return {
      channel: ch,
      label: CHANNEL_LABELS[ch],
      leads: x.length,
      qualified: x.filter(isQualified).length,
      won: x.filter((l) => l.status === "won").length,
      wonCents: x.reduce((a, l) => a + (l.status === "won" ? (l.saleCents ?? 0) : 0), 0),
    };
  }).filter((r) => r.leads > 0);
}

/** Leads per week of the month (1-7, 8-14, 15-21, 22-end), stacked by channel. */
export function byWeek(leads: ReportLead[], tz: string, daysInMonth: number) {
  const weeks = [[1, 7], [8, 14], [15, 21], [22, daysInMonth]] as const;
  const counted = leads.filter(isCounted);
  return weeks.map(([a, b]) => {
    const x = counted.filter((l) => { const d = localDay(l.createdAt, tz); return d >= a && d <= b; });
    const parts = CHANNEL_ORDER.map((ch) => ({ channel: ch, n: x.filter((l) => l.channel === ch).length })).filter((p) => p.n > 0);
    return { from: a, to: b, total: x.length, parts };
  });
}

/** Leads per bucket of time ([start, end) instants), stacked by channel. */
export function byBuckets(leads: ReportLead[], buckets: { label: string; start: Date; end: Date }[]) {
  const counted = leads.filter(isCounted);
  return buckets.map((b) => {
    const x = counted.filter((l) => l.createdAt >= b.start && l.createdAt < b.end);
    const parts = CHANNEL_ORDER.map((ch) => ({ channel: ch, n: x.filter((l) => l.channel === ch).length })).filter((p) => p.n > 0);
    return { label: b.label, total: x.length, parts };
  });
}

export function topLandingPages(leads: ReportLead[], limit = 5) {
  const m = new Map<string, number>();
  for (const l of leads.filter(isCounted)) {
    const p = pathOf(l.landingPage);
    if (p) m.set(p, (m.get(p) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

export function pathOf(url: string | null) {
  if (!url) return null;
  try { return new URL(url).pathname; } catch { return url; }
}

export const money = (cents: number | null | undefined) =>
  cents == null ? "—" : "$" + Math.round(cents / 100).toLocaleString("en-US");

export function pctChange(cur: number, prev: number) {
  if (!prev) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

export type CostRow = { channel: string; fromMonth: string; monthlyCents: number };

/** Each channel's recurring cost in a month: the latest entry that started on or before it. */
export function costsForMonth(rows: CostRow[], ym: string): Map<string, number> {
  const latest = new Map<string, CostRow>();
  for (const r of rows) {
    if (r.fromMonth > ym) continue;
    const cur = latest.get(r.channel);
    if (!cur || r.fromMonth > cur.fromMonth) latest.set(r.channel, r);
  }
  const out = new Map<string, number>();
  for (const [ch, r] of latest) if (r.monthlyCents > 0) out.set(ch, r.monthlyCents);
  return out;
}

/** (revenue - cost) / cost, as a whole percent. Null when there was no cost. */
export function roiPct(revenueCents: number, costCents: number) {
  return costCents > 0 ? Math.round(((revenueCents - costCents) / costCents) * 100) : null;
}

/**
 * Leads, cost and return per channel. Cost is ad spend plus recurring costs, in cents.
 * A channel shows if it had leads or cost, so a paid channel with zero leads still shows its spend.
 */
export function channelRoi(leads: ReportLead[], cost: Map<string, number>) {
  const counted = leads.filter(isCounted);
  const rows = CHANNEL_ORDER.map((ch) => {
    const x = counted.filter((l) => l.channel === ch);
    const qualified = x.filter(isQualified).length;
    const won = x.filter((l) => l.status === "won");
    const wonCents = won.reduce((a, l) => a + (l.saleCents ?? 0), 0);
    const costCents = cost.get(ch) ?? 0;
    return {
      channel: ch, label: CHANNEL_LABELS[ch],
      leads: x.length, qualified, won: won.length, wonCents, costCents,
      costPerLeadCents: costCents && x.length ? Math.round(costCents / x.length) : null,
      costPerQualifiedCents: costCents && qualified ? Math.round(costCents / qualified) : null,
      roi: roiPct(wonCents, costCents),
    };
  }).filter((r) => r.leads > 0 || r.costCents > 0);
  const costCents = rows.reduce((a, r) => a + r.costCents, 0);
  const paid = rows.filter((r) => r.costCents > 0);
  const paidLeads = paid.reduce((a, r) => a + r.leads, 0);
  const paidQualified = paid.reduce((a, r) => a + r.qualified, 0);
  const paidWonCents = paid.reduce((a, r) => a + r.wonCents, 0);
  return {
    rows,
    total: {
      costCents, paidLeads, paidQualified, paidWonCents,
      costPerLeadCents: costCents && paidLeads ? Math.round(costCents / paidLeads) : null,
      costPerQualifiedCents: costCents && paidQualified ? Math.round(costCents / paidQualified) : null,
      roi: roiPct(paidWonCents, costCents),
    },
  };
}

export const pct = (n: number | null) => (n == null ? "—" : `${n > 0 ? "+" : ""}${n.toLocaleString("en-US")}%`);
