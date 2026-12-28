/**
 * The Leads tab's filters (source, type, status, budget, search) as one list, shared by the Leads tab and the
 * lead page, so the lead page's Previous / Next buttons walk the same list, in the same order, that Mike opened
 * the lead from. The filters travel in the lead links' query string next to the date period. Pure, unit-tested.
 */
import { budgetOf, budgetUnder } from "./budget";
import { periodQuery } from "./period";

export const BUDGET_LINE = 40_000; // "Hide budgets under $40k"
export const LIST_KEYS = ["ch", "type", "status", "budget", "q"] as const;
export type ListFilters = Partial<Record<(typeof LIST_KEYS)[number], string>>;

type LeadLike = {
  id: string; createdAt: Date; channel: string; type: string; status: string; raw: unknown;
  name?: string | null; email?: string | null; phone?: string | null; utmCampaign?: string | null; adsCampaignName?: string | null;
  adsKeyword?: string | null; utmTerm?: string | null; message?: string | null;
};

/** Only the filter values that are set, as plain strings (a repeated key in a URL counts once). */
export function listFilters(sp: Record<string, unknown>): ListFilters {
  const out: ListFilters = {};
  for (const k of LIST_KEYS) {
    const v = Array.isArray(sp[k]) ? (sp[k] as unknown[])[0] : sp[k];
    if (typeof v === "string" && v.trim()) out[k] = v.slice(0, 200);
  }
  return out;
}

/** The query (without "?") that reopens this list: the date period, then the filters. */
export function listQuery(sp: Record<string, unknown>) {
  const qs = new URLSearchParams();
  const p = periodQuery(sp);
  if (p) { const [k, v] = p.split("="); qs.set(k, v); }
  for (const [k, v] of Object.entries(listFilters(sp))) qs.set(k, v);
  return qs.toString();
}

/** The leads the Leads tab lists for these filters, newest first (the input order is kept). */
export function filterLeads<L extends LeadLike>(all: L[], f: ListFilters): (L & { budget: string | null })[] {
  const q = (f.q ?? "").trim().toLowerCase();
  return all.map((l) => ({ ...l, budget: budgetOf(l.raw) })).filter((l) =>
    (!f.ch || l.channel === f.ch) && (!f.type || l.type === f.type) &&
    (!f.status || (f.status === "real" ? l.status !== "spam" : l.status === f.status)) &&
    (!f.budget || (f.budget === "hide_under" ? !budgetUnder(l.budget, BUDGET_LINE) : l.budget === f.budget)) &&
    (!q || [l.name, l.email, l.phone, l.utmCampaign, l.adsCampaignName, l.adsKeyword, l.utmTerm, l.message].join(" ").toLowerCase().includes(q)));
}

/**
 * The leads just above (newer) and below (older) this one in the list. If the lead isn't in the list any more
 * (it was just marked spam with "Everything but spam" on, or it's outside the dates), its neighbours are the
 * leads around where it would sit, so Next still goes on down the list.
 */
export function neighbours<L extends { id: string; createdAt: Date }>(list: L[], lead: { id: string; createdAt: Date }) {
  const i = list.findIndex((l) => l.id === lead.id);
  if (i >= 0) return { prev: list[i - 1] ?? null, next: list[i + 1] ?? null, position: i + 1, total: list.length };
  const t = lead.createdAt.getTime();
  let at = list.findIndex((l) => l.createdAt.getTime() < t || (l.createdAt.getTime() === t && l.id < lead.id));
  if (at < 0) at = list.length;
  return { prev: list[at - 1] ?? null, next: list[at] ?? null, position: null, total: list.length };
}
