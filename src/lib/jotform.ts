/**
 * Jotform webhooks, and attribution from plain hidden fields (utm_source, gclid, landing_page...).
 *
 * Jotform posts multipart/form-data with formID, formTitle, submissionID, pretty and rawRequest, where rawRequest
 * is a JSON string of the answers keyed by "q<N>_<uniqueName>", e.g.
 *   { "q3_name": { "first": "Ann", "last": "Lee" }, "q4_email": "ann@x.com", "q5_phoneNumber": { "full": "(314) 555-0100" },
 *     "q6_typeA": "Finish our basement", "q9_utm_source": "google", "q15_landing_page": "https://...", "sb_vid": "..." }
 * A Jotform embedded as an iframe can't be filled by the snippet directly, so the snippet passes the visitor's
 * UTMs, landing page, referrer and visitor ID ("sb_vid") into the iframe URL, which Jotform uses to prefill
 * hidden fields with those unique names.
 */
import type { SbData, Touch } from "./attribution";

/** Turn a Jotform rawRequest object into simple "label → value" pairs the generic form parser understands. */
export function flattenJotform(raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const messages: string[] = [];
  for (const [rawKey, v] of Object.entries(raw)) {
    if (v === null || v === undefined || v === "") continue;
    if (/^(slug|jsExecutionTracker|submitSource|submitDate|buildDate|uploadServerUrl|eventObserver|event_id|timeToSubmit|validatedNewRequiredFieldIDs|path|website)$/.test(rawKey)) continue;
    const key = rawKey.replace(/^q\d+_/, "");
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      if ("first" in o || "last" in o) {
        if (o.first) out.first_name = String(o.first);
        if (o.last) out.last_name = String(o.last);
      } else if ("full" in o) {
        out[/phone/i.test(key) ? "phone" : key] = String(o.full);
      } else if ("addr_line1" in o || "city" in o) {
        out.address = [o.addr_line1, o.addr_line2, o.city, o.state, o.postal].filter(Boolean).join(", ");
      } else {
        out[key] = Object.values(o).filter((x) => x !== "" && x !== null).join(" ");
      }
      continue;
    }
    const val = Array.isArray(v) ? v.join(", ") : String(v);
    // Long-text answers ("typeA", "typeA7", ...) have no readable unique name; treat them as the message.
    if (/^typeA\d*$/i.test(key) || /^(input|textarea)\d*$/i.test(key)) { messages.push(val); continue; }
    // Two fields can share a unique name once the "q<N>_" is dropped (e.g. street and ZIP both "address"): keep both.
    out[key] = out[key] ? `${out[key]}, ${val}` : val;
  }
  // A name asked with a plain short-text field ("Type a question") arrives as the first typeA answer.
  const nameLike = (v: string) => v.length <= 60 && !/[\d@\n]/.test(v) && v.trim().split(/\s+/).length <= 5;
  if (!out.first_name && !out.last_name && !out.name && messages.length >= 2 && nameLike(messages[0])) out.name = messages.shift()!;
  if (messages.length && !out.message) out.message = messages.join("\n\n");
  return out;
}

const PARAM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "fbclid", "msclkid"] as const;

/**
 * Attribution from individual hidden fields (utm_source, gclid, landing_page, referrer), for forms that can't
 * carry the snippet's sb_data value. Returns null when none of those fields has a value.
 */
export function attributionFromFields(fields: Record<string, string>): SbData | null {
  const get = (name: string) => {
    for (const [k, v] of Object.entries(fields)) {
      if (k.toLowerCase().replace(/[\s-]+/g, "_").replace(/^q\d+_/, "") === name && v.trim()) return v.trim().slice(0, 500);
    }
    return undefined;
  };
  const t: Touch = {};
  let has = false;
  for (const p of PARAM_KEYS) { const v = get(p); if (v) { (t as Record<string, string>)[p] = v; has = true; } }
  const landing = get("landing_page") ?? get("landing");
  const referrer = get("referrer") ?? get("referer");
  if (landing) t.landing = landing;
  if (referrer) {
    // Only an outside referrer counts as a source.
    let external = true;
    try { external = !landing || new URL(referrer).hostname.replace(/^www\./, "") !== new URL(landing).hostname.replace(/^www\./, ""); } catch { /* keep */ }
    if (external) { t.referrer = referrer; has = true; }
  }
  if (!has) return null;
  return { v: 1, vid: "", lt: t };
}
