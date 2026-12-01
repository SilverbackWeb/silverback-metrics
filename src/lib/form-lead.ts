/** Save a parsed form submission as a lead (shared by the Elementor and generic form webhooks), then email the alert. */
import { db, schema } from "@/db";
import { classify } from "@/lib/attribution";
import { spamScore, type ParsedLead } from "@/lib/elementor";
import { withRetry } from "@/lib/background";
import { sendLeadAlert } from "@/lib/alerts";

type Site = typeof schema.sites.$inferSelect;

export function appBaseUrl(req: Request) {
  return (process.env.APP_URL || new URL(req.url).origin).replace(/\/$/, "");
}

export async function saveFormLead(site: Site, body: ParsedLead, source: string, appUrl: string) {
  const attr = body.attribution;
  const last = attr?.lt ?? attr?.ft ?? null;
  const spam = spamScore(body);

  const [client] = await withRetry(() => db.query.clients.findMany({ where: (c, { eq }) => eq(c.id, site.clientId), limit: 1 }));

  const [lead] = await withRetry(() => db.insert(schema.leads).values({
    clientId: site.clientId,
    siteId: site.id,
    visitorId: attr?.vid ?? null,
    type: "form",
    source,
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
  }).returning());

  if (client) await sendLeadAlert(client, lead, appUrl);
  return lead;
}
