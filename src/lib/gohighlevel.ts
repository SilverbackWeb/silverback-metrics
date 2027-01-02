/**
 * GoHighLevel (HighLevel / LeadConnector) form webhooks.
 *
 * One workflow per client: trigger "Form Submitted" (any form) → action "Webhook" (POST) to /api/ingest/form/SITE_KEY?token=...
 * The standard Webhook action posts the contact as JSON, e.g.
 *   { contact_id, first_name, last_name, full_name, email, phone, tags, gclid, "Project Details": "...", sb_vid: "...",
 *     location: { name, ... }, workflow: { id, name }, triggerData: {}, customData: { ... },
 *     contact: { attributionSource: { url, utmSource, ... }, lastAttributionSource: { ... } } }
 * Contact custom fields arrive as top-level keys named after the field. GHL forms are iframes, so the snippet puts
 * the visitor's ID ("sb_vid") and UTMs in the iframe URL, and a hidden custom field with query key sb_vid catches it.
 * GHL's own attribution (from its form_embed.js, which sees the parent page) is the fallback.
 */
import type { SbData, Touch } from "./attribution";
import { attributionFromFields } from "./jotform";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** True when a JSON webhook body looks like a GoHighLevel workflow webhook. */
export function isGoHighLevel(body: unknown): body is Obj {
  if (!isObj(body)) return false;
  const hasContact = "contact_id" in body || (isObj(body.contact) && ("attributionSource" in body.contact || "lastAttributionSource" in body.contact));
  return hasContact && (isObj(body.location) || isObj(body.workflow) || "triggerData" in body || "attributionSource" in body || isObj(body.contact));
}

// Contact and workflow metadata that isn't an answer the visitor typed.
const SKIP = new Set([
  "contact_id", "id", "full_name", "tags", "country", "timezone", "date_created", "contact_source", "full_address", "contact_type",
  "location", "workflow", "triggerData", "contact", "attributionSource", "lastAttributionSource", "customData", "user", "campaign",
  "opportunity_name", "status", "lead_value", "opportunity_source", "source", "pipleline_stage", "pipeline_stage", "pipeline_id", "pipeline_name",
  "calendar", "note", "task", "order", "invoice", "company_name", "website", "date_of_birth", "address1", "city", "state",
  "postal_code", "gclid", "fbclid",
]);

export type GhlParsed = {
  /** Simple "label → value" pairs for the generic form parser (name, email, phone, message, custom answers, sb_vid). */
  fields: Record<string, string>;
  formName?: string;
  pageUrl?: string;
  /** GHL's own first and last touch, used when the snippet's visitor ID didn't come through. */
  attribution: SbData | null;
};

const str = (v: unknown) => (v === null || v === undefined ? "" : Array.isArray(v) ? v.filter((x) => x !== "" && x != null).join(", ") : typeof v === "object" ? "" : String(v)).trim();

export function parseGoHighLevel(body: Obj): GhlParsed {
  const fields: Record<string, string> = {};
  const put = (k: string, v: unknown) => { const s = str(v); if (s && !(k in fields)) fields[k] = s.slice(0, 5000); };

  put("first_name", body.first_name);
  put("last_name", body.last_name);
  if (!body.first_name && !body.last_name) put("name", body.full_name);
  put("email", body.email);
  put("phone", body.phone);
  const address = str(body.full_address) || [body.address1, body.city, body.state, body.postal_code].map(str).filter(Boolean).join(", ");
  if (address) fields.address = address;
  put("company", body.company_name);
  // Custom fields (the form's own questions, hidden fields like sb_vid) are top-level keys named after the field.
  for (const [k, v] of Object.entries(body)) {
    if (SKIP.has(k) || isObj(v)) continue;
    put(k, v);
  }
  // Values the workflow's Webhook action adds under "Custom Data".
  if (isObj(body.customData)) for (const [k, v] of Object.entries(body.customData)) if (!/^(token|form)$/i.test(k)) put(k, v);
  // A custom field named "SB VID" or "contact.sb_vid" should still be found as sb_vid.
  for (const k of Object.keys(fields)) {
    if (k !== "sb_vid" && /^(contact\.)?sb[\s_-]?vid$/i.test(k)) { fields.sb_vid ??= fields[k]; delete fields[k]; }
  }

  const contact = isObj(body.contact) ? body.contact : {};
  const first = (isObj(contact.attributionSource) ? contact.attributionSource : isObj(body.attributionSource) ? body.attributionSource : null) as Obj | null;
  const last = (isObj(contact.lastAttributionSource) ? contact.lastAttributionSource : isObj(body.lastAttributionSource) ? body.lastAttributionSource : null) as Obj | null;
  const ft = touchFrom(first);
  const lt = touchFrom(last);
  let attribution: SbData | null = ft || lt ? { v: 1, vid: "", ft: ft ?? undefined, lt: lt ?? ft ?? undefined } : null;
  // The contact's own gclid field, when GHL recorded no attribution object.
  if (!attribution && str(body.gclid)) attribution = attributionFromFields({ gclid: str(body.gclid) });

  const custom = isObj(body.customData) ? body.customData : {};
  // A calendar booking ("Customer Booked Appointment" trigger) carries a calendar object instead of a form.
  const cal = isObj(body.calendar) ? body.calendar : null;
  if (cal) {
    put("appointment", [str(cal.startTime), str(cal.selectedTimezone)].filter(Boolean).join(" "));
    if (str(cal.notes)) put("message", cal.notes);
  }
  const bookingName = cal ? `Booking: ${str(cal.calendarName) || str(cal.title) || "calendar"}` : "";
  const formName = str(custom.form) || str(custom.form_name) || str(last?.formName) || str(first?.formName) || bookingName || undefined;
  const pageUrl = str(custom.page_url) || str(last?.url) || str(first?.url) || undefined;
  return { fields, formName, pageUrl, attribution };
}

/** One GHL attribution object (utmSource, utmMedium, campaign, url, referrer, gclid...) as a touch. */
function touchFrom(a: Obj | null): Touch | null {
  if (!a) return null;
  const pick = (...keys: string[]) => { for (const k of keys) { const v = str(a[k]); if (v) return v; } return ""; };
  const pairs: Record<string, string> = {
    utm_source: pick("utmSource", "utm_source"),
    utm_medium: pick("utmMedium", "utm_medium"),
    utm_campaign: pick("utmCampaign", "utm_campaign", "campaign"),
    utm_term: pick("utmTerm", "utm_term", "utmKeyword"),
    utm_content: pick("utmContent", "utm_content"),
    gclid: pick("gclid"),
    gbraid: pick("gbraid"), wbraid: pick("wbraid"),
    fbclid: pick("fbclid"), msclkid: pick("msclkid"),
    landing_page: pick("url", "landingPage", "pageUrl"),
    referrer: pick("referrer", "referer"),
  };
  const t = attributionFromFields(pairs)?.lt ?? null;
  if (t && a.createdAt && typeof a.createdAt === "string") t.ts = a.createdAt;
  return t;
}
