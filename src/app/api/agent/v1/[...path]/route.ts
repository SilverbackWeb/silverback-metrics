/**
 * Plain JSON version of the agent tools, for agents that use HTTP actions instead of MCP.
 *   GET  /api/agent/v1/openapi.json             (no key needed: describes the API)
 *   POST /api/agent/v1/<tool>  {json arguments} (or GET with ?arg=value)
 * Key: "Authorization: Bearer KEY" or "X-API-Key: KEY".
 */
import { AgentError, TOOLS, checkAgentKey, keyFromRequest, runTool } from "@/lib/agent";

function openapi(base: string) {
  return {
    openapi: "3.1.0",
    info: { title: "Silverback Metrics agent API", version: "1.0.0", description: "Read Silverback clients' SEO data from the dashboard instead of running new DataForSEO checks. Use request_refresh only when data is too old. Record finished work with add_work_log." },
    servers: [{ url: `${base}/api/agent/v1` }],
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
    security: [{ bearer: [] }],
    paths: Object.fromEntries(TOOLS.map((t) => [`/${t.name}`, {
      post: {
        operationId: t.name, summary: t.description.split(". ")[0], description: t.description,
        requestBody: { required: false, content: { "application/json": { schema: t.inputSchema } } },
        responses: { "200": { description: "JSON result" }, "400": { description: "Bad arguments" }, "401": { description: "Missing or wrong key" }, "404": { description: "No such client" } },
      },
    }])),
  };
}

async function handle(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const name = path.join("/");
  const u = new URL(req.url);
  const base = (process.env.APP_URL ?? u.origin).replace(/\/$/, "");
  if (name === "openapi.json") return Response.json(openapi(base));
  if (!checkAgentKey(keyFromRequest(req))) return Response.json({ error: "Unauthorized: the agent key is missing or wrong." }, { status: 401, headers: { "www-authenticate": "Bearer" } });
  if (!TOOLS.some((t) => t.name === name)) return Response.json({ error: `Unknown endpoint. Tools: ${TOOLS.map((t) => t.name).join(", ")}` }, { status: 404 });
  let args: Record<string, unknown> = Object.fromEntries([...u.searchParams.entries()].filter(([k]) => k !== "key"));
  if (req.method === "POST") {
    const text = await req.text();
    if (text.trim()) {
      try { args = { ...args, ...(JSON.parse(text) as Record<string, unknown>) }; } catch { return Response.json({ error: "Body must be JSON" }, { status: 400 }); }
    }
  }
  try {
    return Response.json(await runTool(name, args, { baseUrl: base }));
  } catch (e) {
    if (e instanceof AgentError) return Response.json({ error: e.message }, { status: e.status });
    console.error("agent api failed", name, e);
    return Response.json({ error: "Server error" }, { status: 500 });
  }
}
export { handle as GET, handle as POST };
