/**
 * Beacon endpoint for public/t.js. Body is JSON sent as text/plain (no CORS preflight).
 * Always answers 204 so a bad request never breaks the client's site.
 */
import { and, eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { recordTouch, siteByKey } from "@/lib/touches";
import type { Touch } from "@/lib/attribution";
import { appBaseUrl, attributionForVisitor, saveFormLead } from "@/lib/form-lead";
import { MHD_SOURCE, parseMhelpdeskLead, type EmbedLeadData } from "@/lib/mhelpdesk";
import { withRetry } from "@/lib/background";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = new Set(["pageview", "tel_click", "form_submit", "field_found", "embed_lead"]);
const EMBED_LEADS_PER_VISITOR_PER_HOUR = 5;

type Beacon = {
  k?: string; type?: string; vid?: string; sid?: string; url?: string; title?: string;
  ga?: string | null; touch?: Touch | null; ft?: Touch | null; data?: unknown;
};

const noContent = () => new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*" } });

export async function POST(req: Request) {
  let b: Beacon;
  try {
    const text = await req.text();
    if (text.length > 64_000) return noContent();
    b = JSON.parse(text);
  } catch {
    return noContent();
  }
  if (!b.k || !b.vid || !UUID.test(b.vid) || !b.type || !TYPES.has(b.type)) return noContent();

  const site = await siteByKey(b.k);
  if (!site) return noContent();

  // Optional: reject beacons from domains that aren't this site's.
  const origin = req.headers.get("origin");
  if (origin && !hostMatches(origin, site.domain)) return noContent();

  if (b.type === "embed_lead") {
    // Creates a lead straight from the browser, so it must come from the client's own site.
    if (!origin) return noContent();
    await saveEmbedLead(req, site, b);
    return noContent();
  }

  if (b.type === "pageview" && b.touch) {
    await recordTouch(site.id, b.vid, b.touch, { isFirst: !!b.ft, gaClientId: b.ga });
  }

  // Keep the database small: a plain pageview (no new touch) is not stored as a row.
  // GA4 already counts pageviews; we only keep what attribution and lead capture need.
  const store = b.type !== "pageview" || !!b.touch;

  if (store) await db.insert(schema.events).values({
    siteId: site.id,
    visitorId: b.vid,
    sessionId: b.sid && UUID.test(b.sid) ? b.sid : null,
    type: b.type,
    url: b.url?.slice(0, 2000),
    title: b.title?.slice(0, 300),
    data: b.data ?? null,
  });

  const now = new Date();
  await db.update(schema.sites)
    .set(b.type === "field_found" ? { lastSeenAt: now, lastFieldSeenAt: now } : { lastSeenAt: now })
    .where(eq(schema.sites.id, site.id));

  // TODO(phase 1): form_submit backups become leads after a delay if no webhook lead
  // arrives for the same visitor (dedupe window ~2 minutes). Handled by the nightly cron job.

  return noContent();
}

/**
 * A form inside a third-party iframe with no webhook (mHelpDesk): t.js relays the submitted answers.
 * Deduped on the submission ID the iframe script made, and capped per visitor to blunt abuse.
 */
async function saveEmbedLead(req: Request, site: NonNullable<Awaited<ReturnType<typeof siteByKey>>>, b: Beacon) {
  const parsed = parseMhelpdeskLead(b.data as EmbedLeadData);
  if (!parsed) return;
  const vid = b.vid!;
  const recent = await db.select({ n: sql<number>`count(*)::int` }).from(schema.leads)
    .where(and(eq(schema.leads.siteId, site.id), eq(schema.leads.visitorId, vid), eq(schema.leads.source, MHD_SOURCE),
      gt(schema.leads.createdAt, new Date(Date.now() - 3600_000))));
  if ((recent[0]?.n ?? 0) >= EMBED_LEADS_PER_VISITOR_PER_HOUR) return;

  const { lead } = parsed;
  lead.pageUrl = b.url?.slice(0, 2000);
  lead.userAgent = req.headers.get("user-agent")?.slice(0, 500) ?? undefined;
  lead.remoteIp = req.headers.get("cf-connecting-ip") ?? undefined;
  lead.attribution = await withRetry(() => attributionForVisitor(site.id, vid, b.sid && UUID.test(b.sid) ? b.sid : undefined)).catch(() => null);
  await withRetry(() => db.insert(schema.events).values({
    siteId: site.id, visitorId: vid, sessionId: b.sid && UUID.test(b.sid) ? b.sid : null,
    type: "form_submit", url: b.url?.slice(0, 2000), title: b.title?.slice(0, 300),
    data: { provider: MHD_SOURCE, id: parsed.id },
  }));
  await saveFormLead(site, lead, MHD_SOURCE, appBaseUrl(req), { externalId: `mhelpdesk:${parsed.id}` });
  await db.update(schema.sites).set({ lastSeenAt: new Date() }).where(eq(schema.sites.id, site.id));
}

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" },
  });
}

function hostMatches(origin: string, domain: string) {
  try {
    const h = new URL(origin).hostname.replace(/^www\./, "");
    const d = domain.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    return h === d || h.endsWith("." + d) || h === "localhost";
  } catch {
    return false;
  }
}
