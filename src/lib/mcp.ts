/**
 * A small stateless MCP server (Streamable HTTP transport, JSON responses, no sessions) over the agent tools.
 * Spec: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
 */
import { AgentError, TOOLS, WRITE_TOOLS, runTool } from "./agent";

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const INSTRUCTIONS = "Silverback Metrics: the SEO data Silverback already collects for its clients (rankings, ranked keywords, Search Console, GA4, Maps heat maps, AI visibility, technical site audits). " +
  "Read existing data first (list_clients, get_seo_report, get_ranked_keywords, get_site_audit) and only call request_refresh when the data is too old for the task, so nothing is paid for twice. " +
  "After you finish work for a client, record it with add_work_log (one entry per piece of work, written for the client); get_work_log shows what was already done.";

async function handleOne(msg: Rpc, baseUrl: string): Promise<object | null> {
  const id = msg.id ?? null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (!msg.method) return fail(-32600, "Invalid request");
  if (msg.id === undefined || msg.method.startsWith("notifications/")) return null; // notifications get no reply
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      return ok({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "silverback-metrics", title: "Silverback Metrics", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping": return ok({});
    case "tools/list":
      return ok({ tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: !WRITE_TOOLS.includes(t.name), openWorldHint: false } })) });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
      try {
        const data = await runTool(name, (msg.params?.arguments ?? {}) as Record<string, unknown>, { baseUrl });
        return ok({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false });
      } catch (e) {
        const message = e instanceof AgentError ? e.message : "Server error";
        if (!(e instanceof AgentError)) console.error("agent tool failed", name, e);
        return ok({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    case "resources/list": return ok({ resources: [] });
    case "prompts/list": return ok({ prompts: [] });
    default: return fail(-32601, `Method not found: ${msg.method}`);
  }
}

export async function handleMcp(req: Request, authorized: boolean) {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, x-api-key", "access-control-allow-methods": "POST, GET, OPTIONS" };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (!authorized) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized: the agent key is missing or wrong." } }, { status: 401, headers: { ...cors, "www-authenticate": "Bearer" } });
  // No server-to-client stream: GET is not offered (allowed by the spec).
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...cors, allow: "POST" } });
  let body: Rpc | Rpc[];
  try { body = await req.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers: cors }); }
  const u = new URL(req.url);
  const baseUrl = (process.env.APP_URL ?? u.origin).replace(/\/$/, "");
  const msgs = Array.isArray(body) ? body : [body];
  const replies = (await Promise.all(msgs.map((m) => handleOne(m, baseUrl)))).filter(Boolean);
  if (!replies.length) return new Response(null, { status: 202, headers: cors });
  return Response.json(Array.isArray(body) ? replies : replies[0], { headers: cors });
}
