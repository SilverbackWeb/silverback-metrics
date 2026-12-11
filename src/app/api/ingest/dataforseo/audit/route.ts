/** DataForSEO pingback when a site audit crawl finishes: GET /api/ingest/dataforseo/audit?audit=ID&token=AUDIT_TOKEN */
import { auditByToken, finishAudit } from "@/lib/site-audit";
import { respondWithin } from "@/lib/background";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const id = u.searchParams.get("audit") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("bad audit", { status: 400 });
  const audit = await auditByToken(id, u.searchParams.get("token"));
  if (!audit) return new Response("unknown audit", { status: 404 });
  // Reading the results (and the Lighthouse run) takes a while: answer now, finish in the background.
  return respondWithin(2000, finishAudit(audit.id).then((a) => Response.json({ ok: true, status: a?.status ?? null })));
}
