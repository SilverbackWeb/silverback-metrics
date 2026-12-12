/**
 * Elementor Pro Forms "Webhook" action target.
 * URL: /api/ingest/elementor/SITE_KEY?token=INGEST_TOKEN   (turn on "Advanced Data")
 */
import { parseElementor } from "@/lib/elementor";
import { siteByKeyAndToken } from "@/lib/touches";
import { respondWithin, withRetry } from "@/lib/background";
import { appBaseUrl, saveFormLead } from "@/lib/form-lead";

async function handle(req: Request, ctx: { params: Promise<{ siteKey: string }> }) {
  const { siteKey } = await ctx.params;
  const token = new URL(req.url).searchParams.get("token");
  const site = await withRetry(() => siteByKeyAndToken(siteKey, token));
  if (!site) return Response.json({ ok: false, error: "unknown site or bad token" }, { status: 401 });

  const ct = req.headers.get("content-type") ?? "";
  const body = ct.includes("application/json")
    ? parseElementor(await req.json())
    : parseElementor(new URLSearchParams(await req.text()));

  const lead = await saveFormLead(site, body, "elementor", appBaseUrl(req));
  return Response.json({ ok: true, id: lead?.id ?? null });
}

export async function POST(req: Request, ctx: { params: Promise<{ siteKey: string }> }) {
  // Read the body now: it can't be read after we've answered the sender.
  const copy = new Request(req.url, { method: "POST", headers: req.headers, body: await req.text() });
  return respondWithin(4000, handle(copy, ctx));
}
