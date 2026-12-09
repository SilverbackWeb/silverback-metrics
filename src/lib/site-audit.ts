/**
 * Technical site audits: DataForSEO On-Page API crawls the site (broken links, missing titles, slow pages, ...),
 * plus one Lighthouse run on the home page for mobile page speed.
 *
 * Flow: startAudit posts a crawl task -> DataForSEO crawls for a few minutes -> it pings
 * /api/ingest/dataforseo/audit (or the hourly cron polls) -> finishAudit reads the results and saves a compact copy.
 * Parsers are pure so they can be tested against sample responses.
 */
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { AuditBrokenLink, AuditIssue, AuditPage, AuditSpeed, AuditSummary } from "@/db/schema";
import { randomToken } from "./password";
import { cleanDomain } from "./util";
import { clientDomain } from "./seo";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const API = "https://api.dataforseo.com/v3";
const DAY = 864e5;

export const AUDIT_MAX_PAGES = 250;
export const AUDIT_EVERY_DAYS = 30;
/** A fresh audit on request only if the last one is older than this (a crawl only changes after the site does). */
export const AUDIT_MIN_DAYS_BETWEEN = 3;
/** Audits of sites that aren't clients (prospects), at the SEO agent's request, per day. */
export const PROSPECT_AUDITS_PER_DAY = 5;

async function dfs(method: "GET" | "POST", path: string, task?: Json): Promise<Json> {
  const login = process.env.DATAFORSEO_LOGIN, pw = process.env.DATAFORSEO_PASSWORD;
  if (!login || !pw) throw new Error("DataForSEO isn't connected yet (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD secrets are missing).");
  const res = await fetch(`${API}/${path}`, {
    method,
    headers: { authorization: `Basic ${btoa(`${login}:${pw}`)}`, "content-type": "application/json" },
    body: task ? JSON.stringify([task]) : undefined,
  });
  if (!res.ok) throw new Error(`DataForSEO ${path}: HTTP ${res.status}`);
  const body = (await res.json()) as Json;
  const t = body.tasks?.[0];
  if (!t || (t.status_code !== 20000 && t.status_code !== 20100)) throw new Error(`DataForSEO ${path}: ${t?.status_message ?? body.status_message ?? "no task"}`);
  return t;
}

// ---------- what each check means ----------

/** Page-level checks that are problems when true, with a plain label and how much they matter. */
export const CHECKS: Record<string, { label: string; severity: AuditIssue["severity"] }> = {
  is_broken: { label: "Broken page (error status)", severity: "high" },
  is_4xx_code: { label: "Page returns a 4xx error", severity: "high" },
  is_5xx_code: { label: "Page returns a 5xx server error", severity: "high" },
  no_title: { label: "Missing title tag", severity: "high" },
  canonical_to_broken: { label: "Canonical points to a broken page", severity: "high" },
  recursive_canonical: { label: "Canonical loop", severity: "high" },
  redirect_chain: { label: "Redirect chain", severity: "medium" },
  canonical_to_redirect: { label: "Canonical points to a redirect", severity: "medium" },
  canonical_chain: { label: "Canonical chain", severity: "medium" },
  has_meta_refresh_redirect: { label: "Meta refresh redirect", severity: "medium" },
  https_to_http_links: { label: "HTTPS page links to HTTP", severity: "medium" },
  is_http: { label: "Page served over HTTP", severity: "medium" },
  no_description: { label: "Missing meta description", severity: "medium" },
  duplicate_title_tag: { label: "More than one title tag", severity: "medium" },
  duplicate_meta_tags: { label: "Duplicate meta tags", severity: "medium" },
  no_h1_tag: { label: "Missing H1 heading", severity: "medium" },
  title_too_long: { label: "Title too long", severity: "low" },
  title_too_short: { label: "Title too short", severity: "low" },
  irrelevant_title: { label: "Title doesn't match page content", severity: "low" },
  irrelevant_description: { label: "Description doesn't match page content", severity: "low" },
  high_loading_time: { label: "Slow page load", severity: "medium" },
  high_waiting_time: { label: "Slow server response", severity: "medium" },
  size_greater_than_3mb: { label: "Page over 3 MB", severity: "medium" },
  large_page_size: { label: "Large page size", severity: "low" },
  has_render_blocking_resources: { label: "Render-blocking scripts or styles", severity: "low" },
  no_content_encoding: { label: "No compression (gzip/brotli)", severity: "low" },
  low_content_rate: { label: "Little text compared to code", severity: "low" },
  low_character_count: { label: "Thin content (little text)", severity: "medium" },
  low_readability_rate: { label: "Hard to read text", severity: "low" },
  no_image_alt: { label: "Images missing alt text", severity: "low" },
  is_orphan_page: { label: "Orphan page (no internal links to it)", severity: "medium" },
  has_links_to_redirects: { label: "Links to redirecting URLs", severity: "low" },
  is_link_relation_conflict: { label: "Conflicting nofollow/follow links", severity: "low" },
  no_doctype: { label: "Missing doctype", severity: "low" },
  no_encoding_meta_tag: { label: "Missing charset tag", severity: "low" },
  no_favicon: { label: "Missing favicon", severity: "low" },
  deprecated_html_tags: { label: "Deprecated HTML tags", severity: "low" },
  lorem_ipsum: { label: "Placeholder (lorem ipsum) text", severity: "high" },
  flash: { label: "Uses Flash", severity: "low" },
  frame: { label: "Uses frames", severity: "low" },
};
/** Page-level flags outside `checks`. */
const PAGE_FLAGS: Record<string, { label: string; severity: AuditIssue["severity"] }> = {
  duplicate_title: { label: "Duplicate title (same as another page)", severity: "medium" },
  duplicate_description: { label: "Duplicate meta description", severity: "low" },
  duplicate_content: { label: "Duplicate content", severity: "medium" },
  broken_links: { label: "Page has broken links", severity: "high" },
  broken_resources: { label: "Page has broken images/scripts", severity: "medium" },
};
const SEV = { high: 0, medium: 1, low: 2 } as const;
export const issueLabel = (check: string) => CHECKS[check]?.label ?? PAGE_FLAGS[check]?.label ?? check.replace(/_/g, " ");

// ---------- parsers ----------

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function parseSummary(result: Json): { finished: boolean; summary: AuditSummary } {
  const di = result.domain_info ?? {}, pm = result.page_metrics ?? {}, cs = result.crawl_status ?? {};
  const domainChecks: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(di.checks ?? {})) if (typeof v === "boolean") domainChecks[k] = v;
  return {
    finished: result.crawl_progress === "finished",
    summary: {
      score: num(pm.onpage_score) != null ? Math.round(pm.onpage_score * 10) / 10 : null,
      pagesCrawled: num(cs.pages_crawled) ?? 0, pagesInQueue: num(cs.pages_in_queue) ?? 0, stopReason: cs.crawl_stop_reason ?? null,
      cms: di.cms ?? null, server: di.server ?? null,
      brokenLinks: num(pm.broken_links) ?? 0, brokenResources: num(pm.broken_resources) ?? 0,
      duplicateTitles: num(pm.duplicate_title) ?? 0, duplicateDescriptions: num(pm.duplicate_description) ?? 0, duplicateContent: num(pm.duplicate_content) ?? 0,
      redirectLoops: num(pm.redirect_loop) ?? 0, nonIndexable: num(pm.non_indexable) ?? 0,
      linksInternal: num(pm.links_internal) ?? 0, linksExternal: num(pm.links_external) ?? 0,
      ssl: { valid: typeof di.ssl_info?.valid_certificate === "boolean" ? di.ssl_info.valid_certificate : null, expires: di.ssl_info?.certificate_expiration_date ?? null },
      domainChecks,
    },
  };
}

/** Problems found on one crawled page (check keys). */
export function pageIssues(it: Json): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(it.checks ?? {})) if (v === true && CHECKS[k]) out.push(k);
  for (const k of ["duplicate_title", "duplicate_description", "duplicate_content", "broken_links", "broken_resources"]) if (it[k] === true) out.push(k);
  // A broken page also trips 4xx/5xx: keep the specific one.
  return out.includes("is_broken") && (out.includes("is_4xx_code") || out.includes("is_5xx_code")) ? out.filter((k) => k !== "is_broken") : out;
}

export function parsePages(result: Json): AuditPage[] {
  return (result.items ?? []).filter((it: Json) => it?.url).map((it: Json) => ({
    url: String(it.url), status: num(it.status_code), score: num(it.onpage_score) != null ? Math.round(it.onpage_score) : null,
    title: it.meta?.title ?? null, loadMs: num(it.page_timing?.duration_time), issues: pageIssues(it),
  }));
}

/** Issue counts across the site: counts from the crawl summary where it has them, example URLs from the pages fetched. */
export function buildIssues(summaryResult: Json, pages: AuditPage[]): AuditIssue[] {
  const counts = new Map<string, number>();
  const checks = summaryResult.page_metrics?.checks ?? {};
  for (const [k, v] of Object.entries(checks)) if (CHECKS[k] && typeof v === "number" && v > 0) counts.set(k, v);
  const pm = summaryResult.page_metrics ?? {};
  for (const k of ["duplicate_title", "duplicate_description", "duplicate_content", "broken_links", "broken_resources"]) {
    // The summary counts links for broken_links/resources; the pages list says how many pages have them.
    const onPages = pages.filter((p) => p.issues.includes(k)).length;
    const n = k.startsWith("broken") ? onPages || (num(pm[k]) ? 1 : 0) : num(pm[k]) ?? onPages;
    if (n > 0) counts.set(k, n);
  }
  for (const p of pages) for (const k of p.issues) if (!counts.has(k)) counts.set(k, pages.filter((x) => x.issues.includes(k)).length);
  if (counts.has("is_broken") && (counts.has("is_4xx_code") || counts.has("is_5xx_code"))) counts.delete("is_broken");
  const meta = (k: string) => CHECKS[k] ?? PAGE_FLAGS[k] ?? { label: k, severity: "low" as const };
  return [...counts.entries()]
    .map(([check, count]) => ({ check, label: meta(check).label, severity: meta(check).severity, count, urls: pages.filter((p) => p.issues.includes(check)).map((p) => p.url).slice(0, 10) }))
    .sort((a, b) => SEV[a.severity] - SEV[b.severity] || b.count - a.count);
}

export function parseBrokenLinks(result: Json): AuditBrokenLink[] {
  return (result.items ?? []).map((it: Json) => ({ from: String(it.link_from ?? ""), to: String(it.link_to ?? ""), status: num(it.page_to_status_code), type: it.type ?? null }))
    .filter((l: AuditBrokenLink) => l.to).slice(0, 50);
}

/** Lighthouse scores (0-100) and Core Web Vitals from a Lighthouse JSON result. */
export function parseLighthouse(lh: Json, url: string): AuditSpeed {
  const cat = (k: string) => (num(lh.categories?.[k]?.score) != null ? Math.round(lh.categories[k].score * 100) : null);
  const ms = (k: string) => { const v = num(lh.audits?.[k]?.numericValue); return v == null ? null : Math.round(v); };
  const cls = num(lh.audits?.["cumulative-layout-shift"]?.numericValue);
  return {
    url, device: "mobile", performance: cat("performance"), seo: cat("seo"), accessibility: cat("accessibility"), bestPractices: cat("best-practices"),
    lcpMs: ms("largest-contentful-paint"), cls: cls == null ? null : Math.round(cls * 1000) / 1000, tbtMs: ms("total-blocking-time"),
    fcpMs: ms("first-contentful-paint"), speedIndexMs: ms("speed-index"),
  };
}

// ---------- running audits ----------

export function crawlTask(domain: string, maxPages: number, pingback: string | null, tag: string) {
  return {
    target: domain, max_crawl_pages: maxPages, load_resources: true, enable_javascript: false,
    respect_sitemap: true, tag, ...(pingback ? { pingback_url: pingback } : {}),
  };
}

/** Start a crawl. Returns the audit row (status crawling, or failed if DataForSEO refused it). */
export async function startAudit(opts: { clientId: string | null; domain: string; requestedBy: "schedule" | "team" | "agent"; baseUrl?: string | null; maxPages?: number }) {
  const domain = cleanDomain(opts.domain);
  const maxPages = Math.min(opts.maxPages ?? AUDIT_MAX_PAGES, AUDIT_MAX_PAGES);
  const [audit] = await db.insert(schema.siteAudits).values({ clientId: opts.clientId, domain, token: randomToken(), maxPages, requestedBy: opts.requestedBy }).returning();
  const base = (opts.baseUrl ?? process.env.APP_URL ?? "").replace(/\/$/, "");
  const pingback = base ? `${base}/api/ingest/dataforseo/audit?audit=${audit.id}&token=${audit.token}` : null;
  try {
    const t = await dfs("POST", "on_page/task_post", crawlTask(domain, maxPages, pingback, audit.id));
    const [row] = await db.update(schema.siteAudits).set({ taskId: String(t.id) }).where(eq(schema.siteAudits.id, audit.id)).returning();
    return row;
  } catch (e) {
    const [row] = await db.update(schema.siteAudits).set({ status: "failed", error: (e as Error).message.slice(0, 300), finishedAt: new Date() })
      .where(eq(schema.siteAudits.id, audit.id)).returning();
    return row;
  }
}

/** Check a crawling audit; if DataForSEO is done, read and save the results. Returns the row as it now stands. */
export async function finishAudit(auditId: string) {
  const [a] = await db.select().from(schema.siteAudits).where(eq(schema.siteAudits.id, auditId)).limit(1);
  if (!a || a.status !== "crawling" || !a.taskId) return a ?? null;
  try {
    const sumTask = await dfs("GET", `on_page/summary/${a.taskId}`);
    const sumResult = sumTask.result?.[0] ?? {};
    const { finished, summary } = parseSummary(sumResult);
    if (!finished) {
      // Give up on a crawl that hasn't finished in a day.
      if (Date.now() - a.createdAt.getTime() > DAY) throw new Error("The crawl didn't finish within a day.");
      await db.update(schema.siteAudits).set({ summary }).where(eq(schema.siteAudits.id, a.id));
      return { ...a, summary };
    }
    // The 100 weakest pages (lowest on-page score) and up to 50 broken links: plenty for examples, small to store.
    const [pagesTask, linksTask] = await Promise.all([
      dfs("POST", "on_page/pages", { id: a.taskId, limit: 100, order_by: ["onpage_score,asc"], filters: [["resource_type", "=", "html"]] }),
      dfs("POST", "on_page/links", { id: a.taskId, limit: 50, filters: [["is_broken", "=", true]] }).catch(() => null),
    ]);
    const pages = parsePages(pagesTask.result?.[0] ?? {});
    const issues = buildIssues(sumResult, pages);
    const brokenLinks = linksTask ? parseBrokenLinks(linksTask.result?.[0] ?? {}) : [];
    let speed: AuditSpeed | null = null;
    const home = `https://${a.domain}/`;
    try {
      const lh = await dfs("POST", "on_page/lighthouse/live/json", { url: home, for_mobile: true, categories: ["performance", "seo", "accessibility", "best_practices"] });
      speed = parseLighthouse(lh.result?.[0] ?? {}, home);
    } catch (e) { console.error("lighthouse failed", e); }
    const [row] = await db.update(schema.siteAudits).set({
      status: "done", summary, issues, pages: pages.filter((p) => p.issues.length).slice(0, 60), brokenLinks, speed, finishedAt: new Date(), error: null,
    }).where(eq(schema.siteAudits.id, a.id)).returning();
    return row;
  } catch (e) {
    const [row] = await db.update(schema.siteAudits).set({ status: "failed", error: (e as Error).message.slice(0, 300), finishedAt: new Date() })
      .where(eq(schema.siteAudits.id, a.id)).returning();
    return row;
  }
}

export async function latestAudit(where: { clientId?: string; domain?: string }, onlyDone = false) {
  const cond = where.clientId ? eq(schema.siteAudits.clientId, where.clientId) : eq(schema.siteAudits.domain, cleanDomain(where.domain ?? ""));
  const [a] = await db.select().from(schema.siteAudits).where(and(cond, onlyDone ? eq(schema.siteAudits.status, "done") : undefined))
    .orderBy(desc(schema.siteAudits.createdAt)).limit(1);
  return a ?? null;
}

/** The newest finished audit and, if one is under way, that one too. */
export async function auditState(where: { clientId?: string; domain?: string }) {
  let latest = await latestAudit(where);
  // A crawl usually takes a few minutes; poll it here too in case the pingback was missed.
  if (latest?.status === "crawling" && Date.now() - latest.createdAt.getTime() > 3 * 60e3) latest = (await finishAudit(latest.id)) ?? latest;
  const done = latest?.status === "done" ? latest : await latestAudit(where, true);
  return { done, running: latest?.status === "crawling" ? latest : null, lastFailed: latest?.status === "failed" ? latest : null };
}

export type AuditRequest = { started: boolean; reason: string; audit: typeof schema.siteAudits.$inferSelect | null };

/**
 * Start an audit unless one is running or a recent one exists (so nobody pays for the same crawl twice).
 * minDays: how old the last finished audit must be.
 */
export async function requestAudit(opts: { clientId: string | null; domain: string; requestedBy: "team" | "agent"; minDays?: number; baseUrl?: string | null }): Promise<AuditRequest> {
  const where = opts.clientId ? { clientId: opts.clientId } : { domain: opts.domain };
  const { done, running } = await auditState(where);
  if (running) return { started: false, reason: `An audit is already running (started ${running.createdAt.toISOString()}). Results are usually ready within 10-20 minutes.`, audit: running };
  const minDays = opts.minDays ?? AUDIT_MIN_DAYS_BETWEEN;
  if (done?.finishedAt && Date.now() - done.finishedAt.getTime() < minDays * DAY) {
    return { started: false, reason: `The last audit finished ${done.finishedAt.toISOString()}, less than ${minDays} days ago, so it's still current. Use it instead of a new crawl.`, audit: done };
  }
  if (!opts.clientId) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.siteAudits)
      .where(and(isNull(schema.siteAudits.clientId), gt(schema.siteAudits.createdAt, new Date(Date.now() - DAY))));
    if (n >= PROSPECT_AUDITS_PER_DAY) return { started: false, reason: `The daily limit of ${PROSPECT_AUDITS_PER_DAY} audits for sites that aren't clients is used up. Try again tomorrow.`, audit: null };
  }
  const audit = await startAudit({ ...opts, domain: opts.domain });
  return audit.status === "failed"
    ? { started: false, reason: `DataForSEO refused the audit: ${audit.error}`, audit }
    : { started: true, reason: "Audit started. The crawl usually takes 10-20 minutes; ask for the audit again after that.", audit };
}

/**
 * Hourly cron: finish crawls whose pingback never came, and start one client's monthly audit.
 */
export async function auditsDue(baseUrl: string | null) {
  const stuck = await db.select({ id: schema.siteAudits.id }).from(schema.siteAudits)
    .where(and(eq(schema.siteAudits.status, "crawling"), lt(schema.siteAudits.createdAt, new Date(Date.now() - 20 * 60e3)))).limit(2);
  for (const s of stuck) await finishAudit(s.id);

  const recent = sql`exists (select 1 from ${schema.siteAudits} where ${schema.siteAudits.clientId} = ${schema.clients.id} and ${schema.siteAudits.createdAt} > ${new Date(Date.now() - AUDIT_EVERY_DAYS * DAY)})`;
  const hasSite = sql`(exists (select 1 from ${schema.sites} where ${schema.sites.clientId} = ${schema.clients.id}) or ${schema.clients.website} is not null)`;
  const [due] = await db.select({ id: schema.clients.id, website: schema.clients.website }).from(schema.clients).where(and(hasSite, sql`not ${recent}`)).limit(1);
  if (!due) return { finished: stuck.length, started: null };
  const domain = await clientDomain(due.id, due.website);
  if (!domain) return { finished: stuck.length, started: null };
  await startAudit({ clientId: due.id, domain, requestedBy: "schedule", baseUrl });
  return { finished: stuck.length, started: due.id };
}

/** Is the pingback genuine? */
export async function auditByToken(auditId: string, token: string | null) {
  const [a] = await db.select().from(schema.siteAudits).where(eq(schema.siteAudits.id, auditId)).limit(1);
  return a && token && a.token === token ? a : null;
}

