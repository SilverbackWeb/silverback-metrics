/**
 * Parse a Google Ads lead form webhook (Assets → Lead form → Lead delivery → Webhook integration).
 * Format: https://developers.google.com/google-ads/webhook/docs/implementation
 *
 * {
 *   "lead_id": "...", "api_version": "1.0", "form_id": 123, "campaign_id": 456, "adgroup_id": 0, "creative_id": 0,
 *   "asset_group_id": 0, "gcl_id": "...", "google_key": "...", "is_test": true, "lead_submit_time": "2026-12-03T12:30:00Z",
 *   "user_column_data": [{ "column_id": "FULL_NAME", "column_name": "Full Name", "string_value": "Jane Doe" }, ...]
 * }
 *
 * Google may deliver a lead more than once, so leads are deduped on lead_id. Unknown fields are ignored.
 */
import type { Touch } from "./attribution";

export type ParsedAdsLead = {
  leadId: string | null;
  googleKey: string | null;
  isTest: boolean;
  name: string | null;
  email: string | null;
  phone: string | null;
  /** The other answers (zip code, service, custom questions), as "Question: answer" lines. */
  message: string | null;
  answers: Record<string, string>;
  formId: string | null;
  campaignId: string | null;
  adGroupId: string | null;
  creativeId: string | null;
  assetGroupId: string | null;
  gclid: string | null;
  submittedAt: Date | null;
  touch: Touch | null;
};

type Obj = Record<string, unknown>;

/** Read a top-level field whatever its casing (Google's own samples use both "google_key" and "Google_key"). */
function field(o: Obj, key: string): unknown {
  if (key in o) return o[key];
  const k = Object.keys(o).find((x) => x.toLowerCase() === key.toLowerCase());
  return k ? o[k] : undefined;
}

function str(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s && s !== "null" ? s : null;
}

/** IDs Google sends as 0 when they don't apply (adgroup_id and creative_id outside video/discovery ads). */
function id(v: unknown): string | null {
  const s = str(v);
  return s && s !== "0" ? s : null;
}

const NAME_ID: Record<string, string> = {
  POSTAL_CODE: "Zip code", COMPANY_NAME: "Company", JOB_TITLE: "Job title", WORK_EMAIL: "Work email", WORK_PHONE: "Work phone",
  STREET_ADDRESS: "Street address", CITY: "City", REGION: "State", COUNTRY: "Country", PRODUCT: "Product", SERVICE: "Service",
  OFFER: "Offer", CATEGORY: "Category", PREFERRED_CONTACT_METHOD: "Preferred contact method", PREFERRED_LOCATION: "Preferred location",
  PREFERRED_CONTACT_TIME: "Best time to contact", PURCHASE_TIMELINE: "Timeline", PHONE_NUMBER_VERIFIED: "Phone verified",
};

function labelFor(columnId: string, columnName: string | null) {
  if (columnName) return columnName;
  if (NAME_ID[columnId]) return NAME_ID[columnId];
  const words = columnId.toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function parseGoogleAdsLead(input: Obj): ParsedAdsLead {
  const cols = Array.isArray(field(input, "user_column_data")) ? (field(input, "user_column_data") as Obj[]) : [];
  const byId: Record<string, string> = {};
  const answers: Record<string, string> = {};
  for (const c of cols) {
    if (!c || typeof c !== "object") continue;
    const colId = (str(c.column_id) ?? "").toUpperCase();
    const value = str(c.string_value);
    if (!value) continue;
    if (colId && !(colId in byId)) byId[colId] = value;
    answers[labelFor(colId || "ANSWER", str(c.column_name))] = value;
  }

  const first = byId.FIRST_NAME, last = byId.LAST_NAME;
  const name = byId.FULL_NAME ?? ([first, last].filter(Boolean).join(" ") || null);
  const email = byId.EMAIL ?? byId.WORK_EMAIL ?? null;
  const phone = byId.PHONE_NUMBER ?? byId.WORK_PHONE ?? null;

  const contactIds = new Set(["FULL_NAME", "FIRST_NAME", "LAST_NAME", "EMAIL", "PHONE_NUMBER"]);
  const extra = cols
    .filter((c) => c && typeof c === "object" && str(c.string_value) && !contactIds.has((str(c.column_id) ?? "").toUpperCase()))
    .map((c) => `${labelFor((str(c.column_id) ?? "ANSWER").toUpperCase(), str(c.column_name))}: ${str(c.string_value)}`);

  const testRaw = field(input, "is_test");
  const isTest = testRaw === true || ["true", "1"].includes(String(testRaw ?? "").toLowerCase());
  const submitted = str(field(input, "lead_submit_time"));
  const submittedAt = submitted ? new Date(submitted) : null;
  const gclid = str(field(input, "gcl_id")) ?? str(field(input, "gclid"));

  return {
    leadId: str(field(input, "lead_id")),
    googleKey: str(field(input, "google_key")),
    isTest,
    name, email, phone,
    message: extra.length ? extra.join("\n") : null,
    answers,
    formId: id(field(input, "form_id")),
    campaignId: id(field(input, "campaign_id")),
    adGroupId: id(field(input, "adgroup_id")),
    creativeId: id(field(input, "creative_id")),
    assetGroupId: id(field(input, "asset_group_id")),
    gclid,
    submittedAt: submittedAt && !Number.isNaN(submittedAt.getTime()) ? submittedAt : null,
    touch: gclid ? { ts: submittedAt && !Number.isNaN(submittedAt.getTime()) ? submittedAt.toISOString() : undefined, gclid } : null,
  };
}
