/** Save a parsed form submission as a lead (shared by the Elementor and generic form webhooks), then email the alert. */
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { classify, parseSbData, type SbData, type Touch } from "@/lib/attribution";
import { spamScore, type ParsedLead } from "@/lib/elementor";
import { withRetry } from "@/lib/background";
import { sendLeadAlert } from "@/lib/alerts";

type Site = typeof schema.sites.$inferSelect;

export function appBaseUrl(req: Request) {
  return (process.env.APP_URL || new URL(req.url).origin).replace(/\/$/, "");
}

export async function saveFormLead(site: Site, body: ParsedLead, source: string, appUrl: string, opts: { externalId?: string } = {}) {
  // If the form's sb_data value didn't come through, fall back to the snippet's own copy of the submission.
  if (!body.attribution) body.attribution = await withRetry(() => attributionFromBeacon(site.id, body)).catch(() => null);
  const attr = body.attribution;
  const last = attr?.lt ?? attr?.ft ?? null;
  const spam = spamScore(body);

  const [client] = await withRetry(() => db.query.clients.findMany({ where: (c, { eq }) => eq(c.id, site.clientId), limit: 1 }));

  const [lead] = await withRetry(() => db.insert(schema.leads).values({
    clientId: site.clientId,
    siteId: site.id,
    visitorId: attr?.vid || null,
    type: "form",
    source,
    externalId: opts.externalId ?? null,
    status: spam.score >= 2 ? "spam" : "new",
    spamReasons: spam.reasons.length ? spam.reasons : null,
    name: body.name, email: body.email, phone: body.phone, message: body.message,
    formName: body.formName, pageUrl: body.pageUrl,
    channel: classify(last),
    firstChannel: attr?.ft ? classify(attr.ft) : null,
    utmSource: last?.utm_source, utmMedium: last?.utm_medium, utmCampaign: last?.utm_campaign,
    utmTerm: last?.utm_term, utmContent: last?.utm_content,
    landingPage: last?.landing, referrer: last?.referrer,
    gclid: last?.gclid ?? attr?.ft?.gclid,
    gaClientId: attr?.ga ?? null,
    firstTouch: attr?.ft ?? null,
    lastTouch: attr?.lt ?? null,
    valueCents: client?.defaultFormValueCents || null,
    raw: { fields: body.fields, remoteIp: body.remoteIp, userAgent: body.userAgent, formId: body.formId },
  }).onConflictDoNothing().returning());

  // lead is undefined when this externalId was already saved (a repeat delivery).
  if (lead && client) await sendLeadAlert(client, lead, appUrl);
  return lead;
}

const digitsOf = (v: string | undefined) => (v ?? "").replace(/\D/g, "");

type TouchRow = typeof schema.touches.$inferSelect;
function rowToTouch(r: TouchRow): Touch {
  const t: Touch = { ts: r.ts.toISOString() };
  const set = (k: keyof Touch, v: string | null) => { if (v) (t as Record<string, unknown>)[k] = v; };
  set("landing", r.landing); set("referrer", r.referrer);
  set("utm_source", r.utmSource); set("utm_medium", r.utmMedium); set("utm_campaign", r.utmCampaign);
  set("utm_term", r.utmTerm); set("utm_content", r.utmContent);
  set("gclid", r.gclid); set("gbraid", r.gbraid); set("wbraid", r.wbraid); set("fbclid", r.fbclid); set("msclkid", r.msclkid);
  return t;
}

/**
 * The snippet sends its own copy of every form submission (a "form_submit" beacon) as the visitor clicks Submit.
 * Find the one from the last 15 minutes with the same email or phone, and rebuild the attribution from it:
 * from its sb_data value if it has one, otherwise from that visitor's stored first and last touches.
 */
export async function attributionFromBeacon(siteId: string, lead: { email?: string; phone?: string }): Promise<SbData | null> {
  const email = (lead.email ?? "").trim().toLowerCase();
  const phone = digitsOf(lead.phone);
  if (!email && phone.length < 7) return null;

  const recent = await db.select().from(schema.events)
    .where(and(eq(schema.events.siteId, siteId), eq(schema.events.type, "form_submit"), gt(schema.events.ts, new Date(Date.now() - 15 * 60_000))))
    .orderBy(desc(schema.events.ts)).limit(50);

  const match = recent.find((e) => {
    const fields = ((e.data as { fields?: Record<string, string> } | null)?.fields) ?? {};
    return Object.values(fields).some((v) => {
      const val = String(v ?? "").trim();
      return (email && val.toLowerCase() === email) || (phone.length >= 7 && digitsOf(val).endsWith(phone.slice(-10)) && digitsOf(val).length >= 7);
    });
  });
  if (!match) return null;

  const fields = ((match.data as { fields?: Record<string, string> } | null)?.fields) ?? {};
  for (const [k, v] of Object.entries(fields)) {
    if (/sb_data|sb-data/.test(k)) { const d = parseSbData(v); if (d) return d; }
  }

  return attributionForVisitor(siteId, match.visitorId, match.sessionId ?? undefined);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Rebuild a visitor's attribution (first and last touch) from what the snippet stored for them. */
export async function attributionForVisitor(siteId: string, visitorId: string, sessionId?: string): Promise<SbData | null> {
  if (!UUID_RE.test(visitorId)) return null;
  const [visitor] = await db.select().from(schema.visitors)
    .where(and(eq(schema.visitors.id, visitorId), eq(schema.visitors.siteId, siteId))).limit(1);
  if (!visitor) return null;
  const ids = [visitor.firstTouchId, visitor.lastTouchId].filter(Boolean) as string[];
  const rows = ids.length ? await db.select().from(schema.touches).where(inArray(schema.touches.id, ids)) : [];
  const ft = rows.find((r) => r.id === visitor.firstTouchId), lt = rows.find((r) => r.id === visitor.lastTouchId);
  return { v: 1, vid: visitorId, sid: sessionId, ga: visitor.gaClientId ?? null, ft: ft ? rowToTouch(ft) : undefined, lt: lt ? rowToTouch(lt) : undefined };
}
