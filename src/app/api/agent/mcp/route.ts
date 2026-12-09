/** MCP server for Silverback's AI agents. Key in "Authorization: Bearer KEY" (or ?key=). */
import { checkAgentKey, keyFromRequest } from "@/lib/agent";
import { handleMcp } from "@/lib/mcp";

const handle = (req: Request) => handleMcp(req, req.method === "OPTIONS" || checkAgentKey(keyFromRequest(req)));
export { handle as GET, handle as POST, handle as OPTIONS, handle as DELETE };
