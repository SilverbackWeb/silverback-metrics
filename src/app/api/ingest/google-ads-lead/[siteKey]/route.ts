/**
 * Google Ads lead form webhook (Google Ads → Assets → Lead form → Lead delivery → Webhook integration).
 * Webhook URL: /api/ingest/google-ads-lead/SITE_KEY?token=INGEST_TOKEN   Key: INGEST_TOKEN
 * Google sends the key as "google_key" in the body. Either that or the URL token must match the site's ingest token.
 *
 * Each submission becomes a form lead on the Google Ads channel. Google can deliver a lead twice, so repeats of
 * the same lead_id are ignored. Leads sent with Google's "Send test data" button are saved as spam (so they never
 * email the client or count in reports) with the reason "Google Ads test lead", so the test can still be seen.
 * Google expects a 200 for success, 4xx for "don't retry" and 5xx for "retry".
 */
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { parseGoogleAdsLead } from "@/lib/google-ads-lead";
import { siteByKeyAndToken } from "@/lib/touches";
import { respondWithin, withRetry } from "@/lib/background";
import { sendLeadAlert } from "@/lib/alerts";
import { appBaseUrl } from "@/lib/form-lead";

const SOURCE = "google_ads_lead_form";
const TEST_REASON = "Google Ads test lead";

async function handle(req: Request, ctx: { params: Promise<{ siteKey: string }> }) {
  const { siteKey } = await ctx.params;
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(await req.text());
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("not an object");
  } catch {
    return Response.json({ message: "Body must be the Google Ads lead form JSON." }, { status: 400 });
  }
  const p = parseGoogleAdsLead(input);

  const urlToken = new URL(req.url).searchParams.get("token");
  const site = (p.googleKey ? await withRetry(() => siteByKeyAndToken(siteKey, p.googleKey)) : null)
    ?? (urlToken ? await withRetry(() => siteByKeyAndToken(siteKey, urlToken)) : null);
  if (!site) return Response.json({ message: "Unknown site or wrong key. Paste the key from the Setup tab into Google Ads." }, { status: 401 });

  if (!p.leadId && !p.name && !p.email && !p.phone) {
    return Response.json({ message: "This is the Google Ads lead form webhook, and this body has no lead in it." }, { status: 400 });
  }

  const [client] = await withRetry(() => db.query.clients.findMany({ where: (c, { eq }) => eq(c.id, site.clientId), limit: 1 }));

  // Name the campaign from the synced Google Ads spend, when we have it.
  let campaignName: string | null = null;
  if (p.campaignId) {
    const [row] = await withRetry(() => db.select({ name: schema.adsDaily.campaignName }).from(schema.adsDaily)
      .where(and(eq(schema.adsDaily.clientId, site.clientId), eq(schema.adsDaily.campaignId, p.campaignId!), isNotNull(schema.adsDaily.campaignName)))
      .orderBy(desc(schema.adsDaily.day)).limit(1)).catch(() => []);
    campaignName = row?.name ?? null;
  }

  const [lead] = await withRetry(() => db.insert(schema.leads).values({
    clientId: site.clientId,
    siteId: site.id,
    type: "form",
    source: SOURCE,
    // Test leads all share Google's sample lead_id; leave them undeduped so every "Send test data" shows up.
    externalId: p.isTest ? null : p.leadId,
    status: p.isTest ? "spam" : "new",
    spamReasons: p.isTest ? [TEST_REASON] : null,
    name: p.name, email: p.email, phone: p.phone, message: p.message,
    formName: "Google Ads lead",
    channel: "google_ads",
    gclid: p.gclid,
    lastTouch: p.touch,
    adsCampaignId: p.campaignId,
    adsCampaignName: campaignName ?? (p.campaignId ? `Campaign ${p.campaignId}` : null),
    valueCents: p.isTest ? null : client?.defaultFormValueCents || null,
    raw: { googleAdsLeadId: p.leadId, formId: p.formId, campaignId: p.campaignId, adGroupId: p.adGroupId, creativeId: p.creativeId,
      assetGroupId: p.assetGroupId, isTest: p.isTest, answers: p.answers },
    ...(p.submittedAt ? { createdAt: p.submittedAt } : {}),
  }).onConflictDoNothing().returning());

  if (lead && client) await sendLeadAlert(client, lead, appBaseUrl(req));

  return Response.json({ ok: true, id: lead?.id ?? null, duplicate: !lead, test: p.isTest });
}

export async function POST(req: Request, ctx: { params: Promise<{ siteKey: string }> }) {
  const copy = new Request(req.url, { method: "POST", headers: req.headers, body: await req.text() });
  // Google only counts a 200 as delivered, so a slow (still saving) answer is a 200 too.
  return respondWithin(4000, handle(copy, ctx), 200);
}
