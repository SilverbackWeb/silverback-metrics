/**
 * Generic form webhook, for any form tool that isn't Elementor (Gravity Forms, WPForms, Contact Form 7 add-ons,
 * Zapier, Make, a custom site...).
 * URL: /api/ingest/form/SITE_KEY?token=INGEST_TOKEN[&form=Form+name]
 * Body: JSON (flat or nested), a normal form post, or multipart (Jotform webhooks are recognized by "rawRequest",
 * GoHighLevel workflow webhooks by their contact_id / attribution objects). Field names are matched loosely:
 * "name"/"first_name"/"last_name", "email", "phone", "message". For attribution, include the
 * snippet's hidden field value as "sb_data" (any field whose value is the snippet's data also works).
 */
import { parseElementor } from "@/lib/elementor";
import { siteByKeyAndToken } from "@/lib/touches";
import { respondWithin, withRetry } from "@/lib/background";
import { appBaseUrl, attributionForVisitor, attributionFromBeacon, saveFormLead } from "@/lib/form-lead";
import { attributionFromFields, flattenJotform } from "@/lib/jotform";
import { isGoHighLevel, parseGoHighLevel, type GhlParsed } from "@/lib/gohighlevel";

async function handle(req: Request, ctx: { params: Promise<{ siteKey: string }> }) {
  const { siteKey } = await ctx.params;
  const url = new URL(req.url);
  const site = await withRetry(() => siteByKeyAndToken(siteKey, url.searchParams.get("token")));
  if (!site) return Response.json({ ok: false, error: "unknown site or bad token" }, { status: 401 });

  const contentType = req.headers.get("content-type") ?? "";
  let input: Record<string, unknown> | URLSearchParams;
  let jotform: { title?: string; raw: Record<string, unknown> } | null = null;
  try {
    if (contentType.includes("multipart/form-data")) {
      // Jotform (and some other tools) post multipart. Jotform's answers are a JSON string in "rawRequest".
      const fd = await req.formData();
      const params = new URLSearchParams();
      fd.forEach((v, k) => { if (typeof v === "string") params.append(k, v); });
      const rawRequest = params.get("rawRequest");
      if (rawRequest) jotform = { title: params.get("formTitle") ?? undefined, raw: JSON.parse(rawRequest) };
      input = params;
    } else {
      const text = await req.text();
      input = contentType.includes("json") || /^\s*[{[]/.test(text) ? JSON.parse(text) : new URLSearchParams(text);
      // Jotform can also arrive url-encoded.
      if (input instanceof URLSearchParams && input.get("rawRequest")) {
        jotform = { title: input.get("formTitle") ?? undefined, raw: JSON.parse(input.get("rawRequest")!) };
      }
    }
  } catch {
    return Response.json({ ok: false, error: "unreadable body" }, { status: 400 });
  }
  if (Array.isArray(input)) input = (input[0] ?? {}) as Record<string, unknown>;
  if (!(input instanceof URLSearchParams) && (typeof input !== "object" || input === null)) {
    return Response.json({ ok: false, error: "unreadable body" }, { status: 400 });
  }

  // Flatten to simple "label → value" pairs (nested JSON keeps each value's own key), then reuse the
  // Elementor parser's simple mode, which finds name, email, phone, message and sb_data by label.
  let flat: Record<string, string> = {};
  const add = (k: string, v: string) => { if (!(k in flat) && !/^(token|form)$/i.test(k)) flat[k] = v; };
  let ghl: GhlParsed | null = null;
  if (jotform) flat = flattenJotform(jotform.raw);
  else if (!(input instanceof URLSearchParams) && isGoHighLevel(input)) { ghl = parseGoHighLevel(input); flat = ghl.fields; }
  else if (input instanceof URLSearchParams) input.forEach((v, k) => add(k.replace(/^.*\[([^\]]+)\]$/, "$1"), v));
  else flattenLeaves(input, add);
  const body = parseElementor(flat);
  body.formName = url.searchParams.get("form") || jotform?.title || ghl?.formName || flat.form_name || flat.formName
    || (ghl ? ghlFormLabel(ghl.pageUrl) : undefined) || undefined;
  body.pageUrl = ghl?.pageUrl ?? Object.entries(flat).find(([k]) => /^(page_?url|url|source_url|landing_page)$/i.test(k))?.[1]
    ?? Object.entries(flat).find(([k]) => /^(referer|referrer)$/i.test(k))?.[1];

  // Attribution when the form couldn't carry sb_data: the visitor ID the snippet passed in ("sb_vid"),
  // else the form's own utm_* / gclid / landing_page / referrer hidden fields.
  if (!body.attribution) {
    const vid = Object.entries(flat).find(([k]) => /^sb_?vid$/i.test(k))?.[1]?.trim();
    if (vid) body.attribution = await withRetry(() => attributionForVisitor(site.id, vid)).catch(() => null);
  }
  if (!body.attribution) body.attribution = await withRetry(() => attributionFromBeacon(site.id, body)).catch(() => null);
  if (!body.attribution) body.attribution = ghl?.attribution ?? attributionFromFields(flat);

  const lead = await saveFormLead(site, body, "webhook", appBaseUrl(req));
  return Response.json({ ok: true, id: lead.id });
}

/** GHL doesn't send the form's name; label it by the page it was on, e.g. "GoHighLevel form (/contact)". */
function ghlFormLabel(pageUrl?: string) {
  let path = "";
  try { path = pageUrl ? (new URL(pageUrl).pathname.replace(/\/$/, "") || "/") : ""; } catch { /* none */ }
  return path ? `GoHighLevel form (${path})` : "GoHighLevel form";
}

function flattenLeaves(obj: unknown, add: (k: string, v: string) => void, key = "") {
  if (obj === null || obj === undefined) return;
  if (typeof obj !== "object" || key === "sb_data") { if (key) add(key, typeof obj === "object" ? JSON.stringify(obj) : String(obj)); return; }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flattenLeaves(v, add, Array.isArray(obj) ? key : k);
}

export async function POST(req: Request, ctx: { params: Promise<{ siteKey: string }> }) {
  const copy = new Request(req.url, { method: "POST", headers: req.headers, body: await req.arrayBuffer() });
  return respondWithin(4000, handle(copy, ctx));
}
