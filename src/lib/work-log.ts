/**
 * Work log: a dated record of what Silverback did for each client. The team adds and edits entries on the
 * client's Work log tab; the SEO agent adds them with the add_work_log tool. The team prints a date range
 * as a PDF for the client (only entries marked "show to client").
 */
import { and, asc, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { WorkItem } from "@/db/schema";

export type WorkEntry = typeof schema.workLog.$inferSelect;
export type { WorkItem };

export const WORK_CATEGORIES = ["SEO", "Content", "Website", "Google Business Profile", "Google Ads", "Technical", "Tracking & reporting", "Other"] as const;

export const LIMITS = { title: 200, details: 4000, url: 500, item: 200, why: 300, items: 25 } as const;

const oneLine = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

/**
 * Checklist items from the agent or a form: ["Fixed X", ...] or [{ text|what, why }]. Blank ones are dropped.
 * "Fixed X - because Y" style strings stay as they are (no guessing at the split).
 */
export function cleanItems(v: unknown): WorkItem[] {
  if (!Array.isArray(v)) return [];
  const out: WorkItem[] = [];
  for (const raw of v) {
    const o = (raw && typeof raw === "object" ? raw : { text: raw }) as Record<string, unknown>;
    const text = oneLine(o.text ?? o.what ?? o.done ?? o.item).slice(0, LIMITS.item);
    if (!text) continue;
    const why = oneLine(o.why ?? o.reason ?? o.note).slice(0, LIMITS.why) || null;
    out.push(why ? { text, why } : { text });
    if (out.length >= LIMITS.items) break;
  }
  return out;
}

/**
 * Splits old-style free text into a summary and checklist items: lines starting with "-", "*" or "•" become items,
 * the rest is the summary. Text without bullets stays a summary.
 */
export function splitDetails(details: string | null | undefined): { summary: string | null; items: WorkItem[] } {
  const text = (details ?? "").trim();
  if (!text) return { summary: null, items: [] };
  const items: WorkItem[] = [], rest: string[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*[-*•]\s+(.*)$/.exec(line);
    if (m && m[1].trim()) items.push({ text: m[1].trim() });
    else rest.push(line);
  }
  const summary = rest.join("\n").replace(/\n{3,}/g, "\n\n").trim() || null;
  return { summary, items };
}

/** What to show for an entry: its checklist, or bullets pulled out of older free-text details. */
export function entryView(e: Pick<WorkEntry, "details" | "items">) {
  if (e.items?.length) return { summary: e.details?.trim() || null, items: e.items };
  return splitDetails(e.details);
}

/** Today as YYYY-MM-DD in a time zone. */
export function todayIn(tz: string, now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** A real calendar date as YYYY-MM-DD, or null. Accepts "2026-12-09" or an ISO timestamp. */
export function parseDay(v: unknown): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? "").trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export function shiftDay(day: string, by: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

/** Matches a free-text category to the list ("seo" -> "SEO", "gbp" -> "Google Business Profile"). */
export function normalizeCategory(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return "Other";
  const exact = WORK_CATEGORIES.find((c) => c.toLowerCase() === s);
  if (exact) return exact;
  if (/\b(gbp|business profile|maps|gmb)\b/.test(s)) return "Google Business Profile";
  if (/\b(ads?|ppc|lsa|local services|campaign)\b/.test(s)) return "Google Ads";
  if (/\b(blog|content|article|copy|post)\b/.test(s)) return "Content";
  if (/\b(technical|speed|schema|redirect|sitemap|robots|audit|crawl|core web vitals)\b/.test(s)) return "Technical";
  if (/\b(tracking|analytics|ga4|report)/.test(s)) return "Tracking & reporting";
  if (/\b(seo|keyword|backlink|citation|link building|on-page)\b/.test(s)) return "SEO";
  if (/\b(website|web|page|design|plugin)\b/.test(s)) return "Website";
  return "Other";
}

function cleanUrl(v: unknown): string | null {
  const s = String(v ?? "").trim().slice(0, LIMITS.url);
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch { return null; }
}

export type EntryInput = { day: unknown; title: unknown; details?: unknown; items?: unknown; category?: unknown; url?: unknown; clientVisible?: unknown };

/** Checks and trims an entry. Throws Error with a plain-English message when something is wrong. */
export function cleanEntry(input: EntryInput, tz: string) {
  const title = String(input.title ?? "").replace(/\s+/g, " ").trim();
  if (!title) throw new Error("Say what was done (title).");
  if (title.length > LIMITS.title) throw new Error(`Keep the title under ${LIMITS.title} characters and put the rest in details.`);
  const day = input.day == null || input.day === "" ? todayIn(tz) : parseDay(input.day);
  if (!day) throw new Error("The date must look like 2026-12-09.");
  if (day > shiftDay(todayIn(tz), 1)) throw new Error("The date can't be in the future.");
  let details = String(input.details ?? "").replace(/\r\n/g, "\n").trim().slice(0, LIMITS.details) || null;
  let items = cleanItems(input.items);
  if (!items.length && details) {
    // Free text with bullet lines: keep the bullets as checklist items.
    const split = splitDetails(details);
    if (split.items.length) { items = cleanItems(split.items); details = split.summary; }
  }
  const visible = input.clientVisible;
  return {
    day, title, details, items, category: normalizeCategory(input.category), url: cleanUrl(input.url),
    clientVisible: visible === undefined || visible === null ? true : visible === true || visible === "true" || visible === "on" || visible === "1",
  };
}

export async function addEntry(clientId: string, tz: string, input: EntryInput, by: { source: "team" | "agent"; userId?: string | null }) {
  const e = cleanEntry(input, tz);
  if (by.source === "agent") {
    // An agent that retries shouldn't make duplicates: same client, day and title updates the earlier entry.
    const [dupe] = await db.select().from(schema.workLog).where(and(eq(schema.workLog.clientId, clientId), eq(schema.workLog.day, e.day),
      eq(schema.workLog.source, "agent"), sql`lower(${schema.workLog.title}) = ${e.title.toLowerCase()}`)).limit(1);
    if (dupe) {
      const [row] = await db.update(schema.workLog).set({ ...e, updatedAt: new Date() }).where(eq(schema.workLog.id, dupe.id)).returning();
      return { entry: row, updated: true };
    }
  }
  const [row] = await db.insert(schema.workLog).values({ clientId, ...e, source: by.source, createdBy: by.userId ?? null, updatedBy: by.userId ?? null }).returning();
  return { entry: row, updated: false };
}

export async function updateEntry(clientId: string, id: string, tz: string, input: EntryInput, userId: string) {
  const e = cleanEntry(input, tz);
  const [row] = await db.update(schema.workLog).set({ ...e, updatedBy: userId, updatedAt: new Date() })
    .where(and(eq(schema.workLog.id, id), eq(schema.workLog.clientId, clientId))).returning();
  return row ?? null;
}

export async function deleteEntry(clientId: string, id: string) {
  await db.delete(schema.workLog).where(and(eq(schema.workLog.id, id), eq(schema.workLog.clientId, clientId)));
}

/** Entries between two days (inclusive), newest first unless oldestFirst. */
export async function listEntries(clientId: string, opts: { from?: string | null; to?: string | null; clientVisibleOnly?: boolean; oldestFirst?: boolean; limit?: number } = {}) {
  const where = [eq(schema.workLog.clientId, clientId)];
  if (opts.from) where.push(gte(schema.workLog.day, opts.from));
  if (opts.to) where.push(lte(schema.workLog.day, opts.to));
  if (opts.clientVisibleOnly) where.push(eq(schema.workLog.clientVisible, true));
  const dir = opts.oldestFirst ? asc : desc;
  return db.select().from(schema.workLog).where(and(...where))
    .orderBy(dir(schema.workLog.day), dir(schema.workLog.createdAt)).limit(opts.limit ?? 1000);
}

/** "Dec 9, 2026" for a YYYY-MM-DD day. */
export function dayLabel(day: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
}

export function rangeLabel(from: string, to: string) {
  if (from === to) return dayLabel(from, { month: "long", day: "numeric", year: "numeric" });
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return `${dayLabel(from, sameYear ? { month: "long", day: "numeric" } : { month: "long", day: "numeric", year: "numeric" })} – ${dayLabel(to, { month: "long", day: "numeric", year: "numeric" })}`;
}

/** The range a page shows: ?from=&to= if valid, else the current month to date. */
export function resolveRange(from: unknown, to: unknown, tz: string) {
  const today = todayIn(tz);
  let f = parseDay(from), t = parseDay(to);
  if (!f) f = `${today.slice(0, 7)}-01`;
  if (!t) t = today;
  if (f > t) [f, t] = [t, f];
  return { from: f, to: t, today };
}
