/** MCP server with the key in the URL, for connectors that can't send headers: /api/agent/mcp/KEY */
import { checkAgentKey, keyFromRequest } from "@/lib/agent";
import { handleMcp } from "@/lib/mcp";

async function handle(req: Request, ctx: { params: Promise<{ key: string }> }) {
  const { key } = await ctx.params;
  return handleMcp(req, req.method === "OPTIONS" || checkAgentKey(key) || checkAgentKey(keyFromRequest(req)));
}
export { handle as GET, handle as POST, handle as OPTIONS, handle as DELETE };
