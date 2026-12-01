/**
 * Generic form webhook, for any form tool that isn't Elementor (Gravity Forms, WPForms, Contact Form 7 add-ons,
 * Zapier, Make, a custom site...).
 * URL: /api/ingest/form/SITE_KEY?token=INGEST_TOKEN[&form=Form+name]
 * Body: JSON (flat or nested) or a normal form post. Field names are matched loosely:
 * "name"/"first_name"/"last_name", "email", "phone", "message". For attribution, include the
 * snippet's hidden field value as "sb_data" (any field whose value is the snippet's data also works).
 */
import { parseElementor } from "@/lib/elementor";
import { siteByKeyAndToken } from "@/lib/touches";
import { respondWithin, withRetry } from "@/lib/background";
import { appBaseUrl, saveFormLead } from "@/lib/form-lead";

async function handle(req: Request, ctx: { params: Promise<{ siteKey: string }> }) {
  const { siteKey } = await ctx.params;
  const url = new URL(req.url);
  const site = await withRetry(() => siteByKeyAndToken(siteKey, url.searchParams.get("token")));
  if (!site) return Response.json({ ok: false, error: "unknown site or bad token" }, { status: 401 });

  const text = await req.text();
  let input: Record<string, unknown> | URLSearchParams;
  try {
    input = (req.headers.get("content-type") ?? "").includes("json") || /^\s*[{[]/.test(text)
      ? JSON.parse(text)
      : new URLSearchParams(text);
  } catch {
    return Response.json({ ok: false, error: "unreadable body" }, { status: 400 });
  }
  if (Array.isArray(input)) input = (input[0] ?? {}) as Record<string, unknown>;
  if (!(input instanceof URLSearchParams) && (typeof input !== "object" || input === null)) {
    return Response.json({ ok: false, error: "unreadable body" }, { status: 400 });
  }

  // Flatten to simple "label → value" pairs (nested JSON keeps each value's own key), then reuse the
  // Elementor parser's simple mode, which finds name, email, phone, message and sb_data by label.
  const flat: Record<string, string> = {};
  const add = (k: string, v: string) => { if (!(k in flat) && !/^(token|form)$/i.test(k)) flat[k] = v; };
  if (input instanceof URLSearchParams) input.forEach((v, k) => add(k.replace(/^.*\[([^\]]+)\]$/, "$1"), v));
  else flattenLeaves(input, add);
  const body = parseElementor(flat);
  body.formName = url.searchParams.get("form") || flat.form_name || flat.formName || undefined;
  body.pageUrl = Object.entries(flat).find(([k]) => /^(page_?url|url|referer|referrer|source_url)$/i.test(k))?.[1];

  const lead = await saveFormLead(site, body, "webhook", appBaseUrl(req));
  return Response.json({ ok: true, id: lead.id });
}

function flattenLeaves(obj: unknown, add: (k: string, v: string) => void, key = "") {
  if (obj === null || obj === undefined) return;
  if (typeof obj !== "object" || key === "sb_data") { if (key) add(key, typeof obj === "object" ? JSON.stringify(obj) : String(obj)); return; }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flattenLeaves(v, add, Array.isArray(obj) ? key : k);
}

export async function POST(req: Request, ctx: { params: Promise<{ siteKey: string }> }) {
  const copy = new Request(req.url, { method: "POST", headers: req.headers, body: await req.text() });
  return respondWithin(4000, handle(copy, ctx));
}
