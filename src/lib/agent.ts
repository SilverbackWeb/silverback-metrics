/**
 * API for Silverback's own AI agents (e.g. the SEO agent): every client's latest SEO data from the
 * dashboard, so the agent never pays DataForSEO for a check the dashboard already ran, a way to ask for a
 * fresh check that goes through the dashboard's own limits, and the client work log (read and add entries).
 *
 * Auth: one secret key (Worker secret AGENT_API_KEY). Served two ways from the same tools:
 * an MCP server (/api/agent/mcp) and plain JSON (/api/agent/v1/...).
 * Never returns lead contact details or Silverback's own fees.
 */
import { and, desc, eq, gte, ilike, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { cleanDomain } from "./util";
import { allKeywords, clientDomain, rankedSummary, runRankCheck, runRankedSnapshot, trackedTable } from "./seo";
import { latestScans, scanStats } from "./heatmap";
import { aiChecks, aiOverviews, engineLabel, questionQueries, runAiCheck, shareOfVoice } from "./ai-visibility";
import { searchByMonth } from "./queries";
import { auditState, requestAudit } from "./site-audit";
import { hasDataForSeo } from "./dataforseo";
import { WORK_CATEGORIES, addEntry, listEntries, parseDay } from "./work-log";

type Client = typeof schema.clients.$inferSelect;
type Audit = typeof schema.siteAudits.$inferSelect;
const DAY = 864e5;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const ageDays = (d: Date | null | undefined) => (d ? Math.round(((Date.now() - d.getTime()) / DAY) * 10) / 10 : null);

/** Minimum age before the agent may trigger a paid re-check (the dashboard re-checks on its own schedule anyway). */
export const REFRESH_MIN_DAYS = { rankings: 1, keywords: 7, ai_visibility: 7, audit: 3 } as const;
export type RefreshKind = keyof typeof REFRESH_MIN_DAYS;

export class AgentError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

// ---------- auth ----------

export function agentKeyConfigured() { return Boolean(process.env.AGENT_API_KEY && process.env.AGENT_API_KEY.length >= 24); }

/** Constant-time compare of the presented key with AGENT_API_KEY. */
export function checkAgentKey(presented: string | null | undefined) {
  const key = process.env.AGENT_API_KEY;
  if (!key || key.length < 24 || !presented) return false;
  const a = new TextEncoder().encode(presented), b = new TextEncoder().encode(key);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

export function keyFromRequest(req: Request) {
  const h = req.headers.get("authorization");
  if (h?.toLowerCase().startsWith("bearer ")) return h.slice(7).trim();
  return req.headers.get("x-api-key") ?? new URL(req.url).searchParams.get("key");
}

// ---------- finding a client ----------

/** A client by id, name, or website ("exceptional electric", "exceptionalelectric.com"). */
export async function findClient(ref: string): Promise<Client | null> {
  const q = ref.trim();
  if (!q) return null;
  if (/^[0-9a-f-]{36}$/i.test(q)) {
    const [c] = await db.select().from(schema.clients).where(eq(schema.clients.id, q)).limit(1);
    if (c) return c;
  }
  const dom = cleanDomain(q);
  if (dom.includes(".")) {
    const [s] = await db.select({ clientId: schema.sites.clientId }).from(schema.sites).where(or(eq(schema.sites.domain, dom), eq(schema.sites.domain, `www.${dom}`))).limit(1);
    if (s) return (await db.select().from(schema.clients).where(eq(schema.clients.id, s.clientId)).limit(1))[0] ?? null;
    const [c] = await db.select().from(schema.clients).where(ilike(schema.clients.website, `%${dom}%`)).limit(1);
    if (c) return c;
  }
  const exact = await db.select().from(schema.clients).where(ilike(schema.clients.name, q)).limit(1);
  if (exact[0]) return exact[0];
  const like = await db.select().from(schema.clients).where(ilike(schema.clients.name, `%${q.replace(/[%_]/g, "")}%`)).limit(2);
  return like.length === 1 ? like[0] : null;
}

async function mustFindClient(ref: unknown) {
  const c = await findClient(String(ref ?? ""));
  if (!c) throw new AgentError(`No client matches "${String(ref ?? "")}". Call list_clients for the names and ids.`, 404);
  return c;
}

// ---------- reading ----------

async function lastSync(clientId: string) {
  const rows = await db.select({ kind: schema.integrations.kind, at: schema.integrations.lastSyncAt, error: schema.integrations.lastSyncError })
    .from(schema.integrations).where(eq(schema.integrations.clientId, clientId));
  const pick = (k: string) => rows.find((r) => r.kind === k);
  return { gsc: pick("gsc"), ga4: pick("ga4") };
}

async function lastHeatmap(clientId: string) {
  const [s] = await db.select({ at: schema.heatmapScans.createdAt }).from(schema.heatmapScans)
    .where(eq(schema.heatmapScans.clientId, clientId)).orderBy(desc(schema.heatmapScans.createdAt)).limit(1);
  return s?.at ?? null;
}

async function freshness(c: Client) {
  const [sync, heat, audit] = await Promise.all([lastSync(c.id), lastHeatmap(c.id), auditState({ clientId: c.id })]);
  const f = (at: Date | null | undefined, every: string, extra: Record<string, unknown> = {}) => ({ lastChecked: iso(at), ageDays: ageDays(at), schedule: every, ...extra });
  return {
    trackedRankings: f(c.rankCheckedAt, "weekly", { error: c.rankCheckError }),
    rankedKeywords: f(c.rankedSnapshotAt, "every 30 days"),
    searchConsole: f(sync.gsc?.at, "hourly sync", { connected: !!sync.gsc, error: sync.gsc?.error ?? null }),
    googleAnalytics: f(sync.ga4?.at, "hourly sync", { connected: !!sync.ga4, error: sync.ga4?.error ?? null }),
    mapsHeatmaps: f(heat, "monthly"),
    aiVisibility: f(c.aiCheckedAt, "monthly", { error: c.aiCheckError }),
    siteAudit: f(audit.done?.finishedAt, "monthly", { running: !!audit.running }),
  };
}

export async function listClients() {
  const clients = await db.select().from(schema.clients).orderBy(schema.clients.name);
  const sites = await db.select({ clientId: schema.sites.clientId, domain: schema.sites.domain }).from(schema.sites);
  const kw = await db.select({ clientId: schema.rankKeywords.clientId, n: sql<number>`count(*)::int` }).from(schema.rankKeywords).groupBy(schema.rankKeywords.clientId);
  const audits = await db.selectDistinctOn([schema.siteAudits.clientId], { clientId: schema.siteAudits.clientId, at: schema.siteAudits.finishedAt })
    .from(schema.siteAudits).where(eq(schema.siteAudits.status, "done")).orderBy(schema.siteAudits.clientId, desc(schema.siteAudits.finishedAt));
  return {
    clients: clients.map((c) => ({
      id: c.id, name: c.name,
      domain: sites.find((s) => s.clientId === c.id)?.domain ?? (c.website ? cleanDomain(c.website) : null),
      rankLocations: c.rankLocations, trackedKeywords: kw.find((k) => k.clientId === c.id)?.n ?? 0,
      lastChecked: { trackedRankings: iso(c.rankCheckedAt), rankedKeywords: iso(c.rankedSnapshotAt), aiVisibility: iso(c.aiCheckedAt), siteAudit: iso(audits.find((a) => a.clientId === c.id)?.at) },
    })),
    note: "Pass a client's id, name or domain to the other tools.",
  };
}

function auditOut(a: Audit | null, full = false) {
  if (!a) return null;
  return {
    id: a.id, domain: a.domain, status: a.status, requestedBy: a.requestedBy, started: iso(a.createdAt), finished: iso(a.finishedAt), error: a.error,
    maxPages: a.maxPages, summary: a.summary, pageSpeedMobile: a.speed,
    issues: (a.issues ?? []).map((i) => (full ? i : { ...i, urls: i.urls.slice(0, 3) })),
    ...(full ? { pagesWithIssues: a.pages ?? [], brokenLinks: a.brokenLinks ?? [] } : { brokenLinks: (a.brokenLinks ?? []).slice(0, 10) }),
  };
}

export async function siteAudit(args: { client?: string; domain?: string; full?: boolean }) {
  let where: { clientId?: string; domain?: string };
  let clientName: string | null = null;
  if (args.client) { const c = await mustFindClient(args.client); where = { clientId: c.id }; clientName = c.name; }
  else if (args.domain) {
    const c = await findClient(args.domain);
    where = c ? { clientId: c.id } : { domain: cleanDomain(args.domain) };
    clientName = c?.name ?? null;
  } else throw new AgentError("Pass client (id, name or domain) or domain.");
  const s = await auditState(where);
  return {
    client: clientName, domain: s.done?.domain ?? s.running?.domain ?? where.domain ?? null,
    latest: auditOut(s.done, args.full !== false),
    running: s.running ? { id: s.running.id, started: iso(s.running.createdAt), pagesCrawledSoFar: s.running.summary?.pagesCrawled ?? null } : null,
    lastAttemptFailed: s.lastFailed ? { error: s.lastFailed.error, at: iso(s.lastFailed.createdAt) } : null,
    note: s.done ? undefined : s.running ? "An audit is running; ask again in 10-20 minutes." : "No audit yet. Call request_refresh with what=audit to run one.",
  };
}

export async function rankedKeywords(args: { client: string; limit?: number; maxPosition?: number }) {
  const c = await mustFindClient(args.client);
  const all = await allKeywords(c.id);
  if (!all) return { client: c.name, snapshot: null, note: "No keyword snapshot yet. Call request_refresh with what=keywords." };
  const max = args.maxPosition ?? 100, limit = Math.min(Math.max(args.limit ?? 200, 1), 1000);
  const rows = all.rows.filter((r) => (r.position ?? 999) <= max).sort((a, b) => (b.searchVolume ?? 0) - (a.searchVolume ?? 0) || (a.position ?? 999) - (b.position ?? 999));
  return {
    client: c.name, snapshotDay: all.day, previousSnapshotDay: all.prevDay, source: "DataForSEO Labs, Google US, top 100",
    total: rows.length, returned: Math.min(rows.length, limit),
    keywords: rows.slice(0, limit).map((r) => ({ keyword: r.keyword, position: r.position, previousPosition: r.prev ?? null, change: r.change, url: r.url, searchVolume: r.searchVolume, estTrafficPerMonth: r.etv != null ? Math.round(r.etv) : null })),
    droppedOut: all.lost.slice(0, 50).map((r) => ({ keyword: r.keyword, previousPosition: r.prev, url: r.url, searchVolume: r.searchVolume })),
  };
}

async function leadsByChannel(clientId: string, days: number) {
  const since = new Date(Date.now() - days * DAY);
  const rows = await db.select({ channel: schema.leads.channel, type: schema.leads.type, n: sql<number>`count(*)::int`, value: sql<number>`coalesce(sum(coalesce(${schema.leads.saleCents}, ${schema.leads.valueCents})), 0)::int` })
    .from(schema.leads).where(and(eq(schema.leads.clientId, clientId), gte(schema.leads.createdAt, since), sql`${schema.leads.status} <> 'spam'`))
    .groupBy(schema.leads.channel, schema.leads.type);
  const by = new Map<string, { channel: string; leads: number; calls: number; forms: number; valueDollars: number }>();
  for (const r of rows) {
    const e = by.get(r.channel) ?? { channel: r.channel, leads: 0, calls: 0, forms: 0, valueDollars: 0 };
    e.leads += r.n; if (r.type === "call") e.calls += r.n; else if (r.type === "form") e.forms += r.n; e.valueDollars += Math.round(r.value / 100);
    by.set(r.channel, e);
  }
  const pages = await db.select({ page: sql<string>`coalesce(${schema.leads.landingPage}, ${schema.leads.pageUrl})`, n: sql<number>`count(*)::int` })
    .from(schema.leads).where(and(eq(schema.leads.clientId, clientId), gte(schema.leads.createdAt, since), sql`${schema.leads.status} <> 'spam'`,
      sql`${schema.leads.channel} in ('organic_search','gbp','ai_assistant')`, sql`coalesce(${schema.leads.landingPage}, ${schema.leads.pageUrl}) is not null`))
    .groupBy(sql`1`).orderBy(desc(sql`count(*)`)).limit(10);
  return { days, byChannel: [...by.values()].sort((a, b) => b.leads - a.leads), seoLandingPages: pages.map((p) => ({ url: p.page.split("?")[0], leads: p.n })) };
}

/** Everything the dashboard knows about a client's search presence, newest data, with when each part was checked. */
export async function seoReport(args: { client: string }) {
  const c = await mustFindClient(args.client);
  const domain = await clientDomain(c.id, c.website);
  const [fresh, tracked, ranked, gscMonths, top, questions, scans, ai, overviews, audit, leads, ga4] = await Promise.all([
    freshness(c), trackedTable(c.id), rankedSummary(c.id), searchByMonth(c.id, 13),
    db.select().from(schema.gscTop).where(eq(schema.gscTop.clientId, c.id)), questionQueries(c.id),
    latestScans(c.id), aiChecks(c.id), aiOverviews(c.id), auditState({ clientId: c.id }), leadsByChannel(c.id, 90),
    db.select({ channelGroup: schema.ga4Daily.channelGroup, sessions: sql<number>`sum(${schema.ga4Daily.sessions})::int`, engaged: sql<number>`sum(${schema.ga4Daily.engagedSessions})::int`, keyEvents: sql<number>`sum(${schema.ga4Daily.keyEvents})::float8` })
      .from(schema.ga4Daily).where(and(eq(schema.ga4Daily.clientId, c.id), gte(schema.ga4Daily.day, new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10))))
      .groupBy(schema.ga4Daily.channelGroup).orderBy(desc(sql`sum(${schema.ga4Daily.sessions})`)),
  ]);
  const ovBy = new Map(overviews.map((o) => [`${o.keyword}|${o.location}`, o]));
  const comps = c.aiCompetitors.map((x) => x.name);
  const promptText = new Map((ai?.prompts ?? []).map((p) => [p.id, p.prompt]));
  return {
    client: { id: c.id, name: c.name, domain, timezone: c.timezone, rankLocations: c.rankLocations, businessProfileName: c.gbpName, competitors: c.aiCompetitors },
    freshness: fresh,
    trackedRankings: {
      note: "Live Google checks (desktop, depth 30) and Google Maps (depth 20) from each rank location. position null = not found in the results checked.",
      rows: tracked.map((r) => {
        const ov = ovBy.get(`${r.keyword}|${r.location}`);
        return { keyword: r.keyword, location: r.location, googlePosition: r.organic, googlePrevious: r.organicPrev ?? null, rankingUrl: r.organicUrl,
          mapsPosition: r.maps, mapsPrevious: r.mapsPrev ?? null, checkedAt: iso(r.checkedAt),
          aiOverview: ov ? { shown: ov.shown, citesClient: ov.cited, citedUrl: ov.citedUrl, sitesCited: ov.sources } : null };
      }),
    },
    rankedKeywords: ranked ? {
      snapshotDay: ranked.day, previousSnapshotDay: ranked.prevDay, total: ranked.total, top3: ranked.top3, page1: ranked.page1, page2: ranked.page2,
      previousTop3: ranked.prevTop3, previousPage1: ranked.prevPage1,
      page1Keywords: ranked.page1Rows.slice(0, 40).map((r) => ({ keyword: r.keyword, position: r.position, url: r.url, searchVolume: r.searchVolume })),
      strikingDistance: ranked.almostRows.map((r) => ({ keyword: r.keyword, position: r.position, url: r.url, searchVolume: r.searchVolume })),
      more: "get_ranked_keywords returns the full list with changes since the previous snapshot.",
    } : null,
    searchConsole: {
      byMonth: gscMonths.map((m) => ({ month: m.month, clicks: m.clicks, impressions: m.impressions, avgPosition: m.position != null ? Math.round(m.position * 10) / 10 : null, searchesShownFor: m.searches, searchesOnPage1: m.page1, searchesInTop3: m.top3, daysOfData: m.days })),
      last28Days: {
        topQueries: top.filter((t) => t.kind === "query").sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 25).map((t) => ({ query: t.key, clicks: t.clicks, impressions: t.impressions, position: t.position != null ? Math.round(t.position * 10) / 10 : null })),
        topPages: top.filter((t) => t.kind === "page").sort((a, b) => b.clicks - a.clicks).slice(0, 15).map((t) => ({ page: t.key, clicks: t.clicks, impressions: t.impressions, position: t.position != null ? Math.round(t.position * 10) / 10 : null })),
        questionQueries: questions.map((t) => ({ query: t.key, clicks: t.clicks, impressions: t.impressions, position: t.position != null ? Math.round(t.position * 10) / 10 : null })),
      },
    },
    googleAnalyticsLast30Days: ga4.map((g) => ({ channelGroup: g.channelGroup, sessions: g.sessions, engagedSessions: g.engaged, keyEvents: Math.round(g.keyEvents) })),
    mapsHeatmaps: scans.map((s) => {
      const st = scanStats(s.points);
      const grid: (number | null)[][] = Array.from({ length: s.gridSize }, () => Array(s.gridSize).fill(null));
      for (const p of s.points) if (grid[p.row]) grid[p.row][p.col] = p.rank;
      return { keyword: s.keyword, location: s.location, scannedAt: iso(s.createdAt), status: s.status, gridSize: s.gridSize, radiusMiles: s.radiusMiles,
        averageRank: st.avg, top3SharePct: st.top3, pointsFound: st.found, points: s.points.length,
        grid, gridNote: "Rows north to south, columns west to east, centered on the Business Profile. Number = Maps rank at that point; null = not in the top 20." };
    }),
    aiVisibility: ai ? {
      checkedDay: ai.day, previousDay: ai.prevDay,
      shareOfVoice: shareOfVoice(ai.now, comps),
      answers: ai.now.map((r) => ({ question: promptText.get(r.promptId) ?? null, engine: engineLabel(r.engine), mentioned: r.mentioned, linkedSite: r.cited, rank: r.rank, competitorsMentioned: r.competitors, sitesCited: r.sources.slice(0, 8), error: r.error })),
    } : null,
    siteAudit: audit.done ? auditOut(audit.done, false) : null,
    siteAuditRunning: !!audit.running,
    leadsLast90Days: leads,
    dataSources: { dataForSeoConnected: hasDataForSeo() },
  };
}

// ---------- refreshing ----------

export async function requestRefresh(args: { client?: string; domain?: string; what: string; baseUrl?: string | null }) {
  const what = String(args.what ?? "") as RefreshKind;
  if (!(what in REFRESH_MIN_DAYS)) throw new AgentError(`what must be one of: ${Object.keys(REFRESH_MIN_DAYS).join(", ")}`);
  if (what === "audit" && !args.client && args.domain && !(await findClient(args.domain))) {
    // A site that isn't a client (a prospect): audits only.
    const r = await requestAudit({ clientId: null, domain: cleanDomain(args.domain), requestedBy: "agent", baseUrl: args.baseUrl });
    return { what, client: null, domain: cleanDomain(args.domain), started: r.started, message: r.reason, auditId: r.audit?.id ?? null };
  }
  const c = await mustFindClient(args.client ?? args.domain);
  const min = REFRESH_MIN_DAYS[what];
  const tooSoon = (at: Date | null) => at && Date.now() - at.getTime() < min * DAY;
  if (what === "audit") {
    const domain = await clientDomain(c.id, c.website);
    if (!domain) throw new AgentError(`${c.name} has no website on file.`);
    const r = await requestAudit({ clientId: c.id, domain, requestedBy: "agent", minDays: min, baseUrl: args.baseUrl });
    return { what, client: c.name, started: r.started, message: r.reason, auditId: r.audit?.id ?? null };
  }
  if (what === "rankings") {
    if (tooSoon(c.rankCheckedAt) && !c.rankCheckError) return { what, client: c.name, started: false, message: `Rankings were checked ${iso(c.rankCheckedAt)}, less than ${min} day ago. Use get_seo_report.` };
    await runRankCheck(c.id);
    const [after] = await db.select().from(schema.clients).where(eq(schema.clients.id, c.id)).limit(1);
    return { what, client: c.name, started: true, done: true, error: after?.rankCheckError ?? null, message: after?.rankCheckError ? `The check failed: ${after.rankCheckError}` : "Rankings re-checked. get_seo_report has the new positions." };
  }
  if (what === "keywords") {
    if (tooSoon(c.rankedSnapshotAt)) return { what, client: c.name, started: false, message: `The ranked-keyword snapshot is from ${iso(c.rankedSnapshotAt)}, less than ${min} days ago. Use get_ranked_keywords.` };
    await runRankedSnapshot(c.id);
    return { what, client: c.name, started: true, done: true, message: "New keyword snapshot saved. get_ranked_keywords has it." };
  }
  // ai_visibility
  if (tooSoon(c.aiCheckedAt)) return { what, client: c.name, started: false, message: `AI answers were checked ${iso(c.aiCheckedAt)}, less than ${min} days ago. Use get_seo_report.` };
  const r = await runAiCheck(c.id);
  if (!r) return { what, client: c.name, started: false, message: "No AI questions are set up for this client (Setup tab, AI visibility)." };
  return { what, client: c.name, started: true, done: true, answers: r.answers, failed: r.failed, message: "AI answers re-checked. get_seo_report has them." };
}

// ---------- work log ----------

const entryOut = (e: typeof schema.workLog.$inferSelect) => ({
  id: e.id, date: e.day, title: e.title, summary: e.details, items: e.items, category: e.category, url: e.url,
  showToClient: e.clientVisible, addedBy: e.source === "agent" ? "agent" : "team",
});

export async function addWorkLog(args: Record<string, unknown>) {
  const c = await mustFindClient(args.client);
  try {
    const r = await addEntry(c.id, c.timezone, { day: args.date, title: args.title, details: args.summary ?? args.details, items: args.items, category: args.category, url: args.url, clientVisible: args.show_to_client }, { source: "agent" });
    return { client: c.name, saved: true, updatedExisting: r.updated, entry: entryOut(r.entry),
      message: r.updated ? "An entry with the same date and title already existed, so it was updated." : "Saved to the client's work log." };
  } catch (e) {
    throw new AgentError(e instanceof Error ? e.message : "Couldn't save the entry.");
  }
}

export async function getWorkLog(args: Record<string, unknown>) {
  const c = await mustFindClient(args.client);
  const from = args.from ? parseDay(args.from) : null, to = args.to ? parseDay(args.to) : null;
  if ((args.from && !from) || (args.to && !to)) throw new AgentError("from and to must look like 2026-12-01.");
  const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 500);
  const rows = await listEntries(c.id, { from, to, limit });
  return { client: c.name, from, to, returned: rows.length, entries: rows.map(entryOut) };
}

// ---------- tool catalog (MCP and REST share it) ----------

const clientArg = { type: "string", description: "Client id, name, or website domain (e.g. \"exceptionalelectric.com\"). list_clients shows them." };

export const TOOLS = [
  {
    name: "list_clients",
    description: "List Silverback's clients with their domain, tracked keyword count and when each kind of SEO data was last checked. Start here.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: () => listClients(),
  },
  {
    name: "get_seo_report",
    description: "Everything the Silverback Metrics dashboard has on one client's search presence: tracked Google and Maps rankings (with AI Overview citations), ranked-keyword snapshot (page 1 and striking distance), Search Console by month and top queries/pages, GA4 channels, Maps heat map grids, AI assistant visibility (ChatGPT, Gemini, Perplexity), the latest technical site audit summary, and SEO-sourced leads. Each part says when it was last checked. Use this instead of running new DataForSEO checks.",
    inputSchema: { type: "object", properties: { client: clientArg }, required: ["client"], additionalProperties: false },
    run: (a: Record<string, unknown>) => seoReport({ client: String(a.client ?? "") }),
  },
  {
    name: "get_ranked_keywords",
    description: "Every keyword the client's site ranks for in Google's top 100 (DataForSEO Labs snapshot), with position, change since the previous snapshot, URL, search volume and estimated traffic, plus keywords that dropped out.",
    inputSchema: { type: "object", properties: { client: clientArg, limit: { type: "integer", description: "Max keywords (default 200, up to 1000), highest search volume first." }, max_position: { type: "integer", description: "Only keywords at this position or better (e.g. 20)." } }, required: ["client"], additionalProperties: false },
    run: (a: Record<string, unknown>) => rankedKeywords({ client: String(a.client ?? ""), limit: Number(a.limit) || undefined, maxPosition: Number(a.max_position) || undefined }),
  },
  {
    name: "get_site_audit",
    description: "The latest technical SEO audit of a site (DataForSEO On-Page crawl of up to 250 pages plus a mobile Lighthouse run on the home page): on-page score, issues by severity with example URLs, pages with problems, broken links, page speed and Core Web Vitals, sitemap/robots/SSL checks. Works for clients and for prospects audited earlier.",
    inputSchema: { type: "object", properties: { client: clientArg, domain: { type: "string", description: "Any site's domain, for a site that isn't a client." }, full: { type: "boolean", description: "Include every page with issues and all broken links (default true)." } }, additionalProperties: false },
    run: (a: Record<string, unknown>) => siteAudit({ client: a.client ? String(a.client) : undefined, domain: a.domain ? String(a.domain) : undefined, full: a.full === undefined ? true : Boolean(a.full) }),
  },
  {
    name: "request_refresh",
    description: `Ask the dashboard for fresh data when what it has is too old for the task. what: rankings (live Google + Maps check of tracked keywords, allowed if older than ${REFRESH_MIN_DAYS.rankings} day), keywords (new ranked-keyword snapshot, older than ${REFRESH_MIN_DAYS.keywords} days), ai_visibility (re-ask the AI assistants, older than ${REFRESH_MIN_DAYS.ai_visibility} days), audit (new site crawl, older than ${REFRESH_MIN_DAYS.audit} days; takes 10-20 minutes; also works for a prospect's domain, up to 5 a day). If the data is newer than that, nothing is run and the reply says to use what's there. Rankings, keywords and AI checks finish before this returns.`,
    inputSchema: { type: "object", properties: { client: clientArg, domain: { type: "string", description: "For what=audit on a site that isn't a client." }, what: { type: "string", enum: Object.keys(REFRESH_MIN_DAYS) } }, required: ["what"], additionalProperties: false },
    run: (a: Record<string, unknown>, ctx?: { baseUrl?: string | null }) => requestRefresh({ client: a.client ? String(a.client) : undefined, domain: a.domain ? String(a.domain) : undefined, what: String(a.what ?? ""), baseUrl: ctx?.baseUrl }),
  },
  {
    name: "add_work_log",
    description: `Record something you (or Silverback) did for a client in the client's work log, so the team has a dated record and can send the client a PDF of it. One entry per piece of work, written for the client to read. The client sees each entry as a title with a checklist under it, so keep it scannable: a short title for the job (e.g. "Rebuilt the Washington and Union town pages"), an optional one-sentence summary of why, and items: 2-8 checklist lines, each a short "what we did" (under ~12 words, starts with a past-tense verb) with an optional short "why". No paragraphs, no long lists of URLs (put the main page in url). Never include fees, prices Silverback charges, or lead names/phone numbers. category is one of: ${WORK_CATEGORIES.join(", ")}. date defaults to today in the client's time zone. Saving the same date and title again updates the earlier entry instead of adding a duplicate. Set show_to_client=false for internal notes that shouldn't go in the client's PDF.`,
    inputSchema: { type: "object", properties: {
      client: clientArg,
      title: { type: "string", description: "What was done, one line (under 200 characters), plain English for the client." },
      summary: { type: "string", description: "Optional: one sentence on why this work was done or what it achieves." },
      items: { type: "array", maxItems: 25, description: "Checklist of what was done, 2-8 items.", items: { type: "object", properties: {
        what: { type: "string", description: "What we did, short, e.g. \"Fixed the service-area map labels\"." },
        why: { type: "string", description: "Optional: short reason or result, e.g. \"A dot labeled Washington was actually Union\"." },
      }, required: ["what"], additionalProperties: false } },
      date: { type: "string", description: "YYYY-MM-DD the work was done. Defaults to today." },
      category: { type: "string", enum: [...WORK_CATEGORIES] },
      url: { type: "string", description: "Optional: the page or item the work was on." },
      show_to_client: { type: "boolean", description: "Include in the client's PDF (default true)." },
    }, required: ["client", "title"], additionalProperties: false },
    run: (a: Record<string, unknown>) => addWorkLog(a),
  },
  {
    name: "get_work_log",
    description: "Read a client's work log (what Silverback has already done and when, newest first), e.g. to avoid repeating work or to summarize a month. Optional from/to dates (YYYY-MM-DD, inclusive).",
    inputSchema: { type: "object", properties: { client: clientArg, from: { type: "string" }, to: { type: "string" }, limit: { type: "integer", description: "Max entries (default 100, up to 500)." } }, required: ["client"], additionalProperties: false },
    run: (a: Record<string, unknown>) => getWorkLog(a),
  },
] as const;

/** Tools that change something (everything else only reads). */
export const WRITE_TOOLS: readonly string[] = ["request_refresh", "add_work_log"];

export type ToolName = (typeof TOOLS)[number]["name"];

export async function runTool(name: string, args: Record<string, unknown>, ctx?: { baseUrl?: string | null }) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) throw new AgentError(`Unknown tool ${name}`, 404);
  return (t.run as (a: Record<string, unknown>, c?: { baseUrl?: string | null }) => Promise<unknown>)(args ?? {}, ctx);
}
