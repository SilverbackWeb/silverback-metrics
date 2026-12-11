import { beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { makeTestDb } from "./pgdb";

const holder: { db: Awaited<ReturnType<typeof makeTestDb>> | null } = { db: null };
vi.mock("@/db", async () => {
  const schemaMod = await import("@/db/schema");
  return { schema: schemaMod, db: new Proxy({}, { get: (_t, p) => Reflect.get(holder.db!, p, holder.db) }) };
});

const KEY = "test-agent-key-0123456789abcdef";
let clientId = "";

beforeAll(async () => {
  process.env.AGENT_API_KEY = KEY;
  process.env.APP_URL = "https://metrics.test";
  delete process.env.DATAFORSEO_LOGIN;
  holder.db = await makeTestDb();
  const db = holder.db;
  const [c] = await db.insert(schema.clients).values({ name: "Gateway Roofing", website: "https://gatewayroofingstl.com", rankLocations: ["Kirkwood,Missouri,United States"],
    rankCheckedAt: new Date(), rankedSnapshotAt: new Date() }).returning();
  clientId = c.id;
  await db.insert(schema.sites).values({ clientId: c.id, domain: "gatewayroofingstl.com", siteKey: "gw7k2q", ingestToken: "secret" });
  const [k] = await db.insert(schema.rankKeywords).values({ clientId: c.id, keyword: "roofer kirkwood mo" }).returning();
  const today = new Date().toISOString().slice(0, 10);
  await db.insert(schema.rankResults).values([
    { keywordId: k.id, day: today, engine: "organic", location: "Kirkwood,Missouri,United States", position: 4, url: "https://gatewayroofingstl.com/", aiOverview: true, aiCited: false, aiSources: ["yelp.com"] },
    { keywordId: k.id, day: today, engine: "maps", location: "Kirkwood,Missouri,United States", position: 2 },
  ]);
  await db.insert(schema.rankedKeywords).values([
    { clientId: c.id, day: today, keyword: "roof repair kirkwood", position: 3, searchVolume: 90, url: "https://gatewayroofingstl.com/repair" },
    { clientId: c.id, day: today, keyword: "roofing contractor st louis", position: 14, searchVolume: 900, url: "https://gatewayroofingstl.com/" },
  ]);
  await db.insert(schema.leads).values([
    { clientId: c.id, type: "call", source: "callrail", channel: "organic_search", valueCents: 50000, landingPage: "https://gatewayroofingstl.com/repair?x=1", name: "Pat Doe", phone: "3145550100" },
    { clientId: c.id, type: "form", source: "elementor", channel: "google_ads", valueCents: 20000 },
    { clientId: c.id, type: "form", source: "elementor", channel: "organic_search", status: "spam" },
  ]);
  await db.insert(schema.siteAudits).values({ clientId: c.id, domain: "gatewayroofingstl.com", token: "t", status: "done", maxPages: 250, requestedBy: "schedule",
    summary: { score: 88, pagesCrawled: 40 } as never, issues: [{ check: "no_title", label: "Missing title tag", severity: "high", count: 2, urls: ["a", "b", "c", "d"] }],
    pages: [], brokenLinks: [], finishedAt: new Date() });
});

const rpc = async (body: object, path = `/api/agent/mcp/${KEY}`) => {
  const { POST } = await import("@/app/api/agent/mcp/[key]/route");
  const key = path.split("/").pop()!;
  return POST(new Request(`https://metrics.test${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ key }) });
};
const call = async (name: string, args: object = {}) => {
  const res = await rpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } });
  const j = await res.json() as { result: { isError: boolean; structuredContent: any; content: { text: string }[] } }; // eslint-disable-line @typescript-eslint/no-explicit-any
  return j.result;
};

describe("agent MCP server", () => {
  it("refuses a wrong key", async () => {
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "/api/agent/mcp/wrong-key-wrong-key-wrong-key");
    expect(res.status).toBe(401);
    const { POST } = await import("@/app/api/agent/mcp/route");
    expect((await POST(new Request("https://metrics.test/api/agent/mcp", { method: "POST", body: "{}" }))).status).toBe(401);
  });

  it("initializes, ignores notifications, and lists tools", async () => {
    const init = await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "grok" } } })).json();
    expect(init.result.protocolVersion).toBe("2025-03-26");
    expect(init.result.capabilities.tools).toBeTruthy();
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(["list_clients", "get_seo_report", "get_ranked_keywords", "get_site_audit", "request_refresh", "add_work_log", "get_work_log"]);
    const hint = (n: string) => list.result.tools.find((t: { name: string }) => t.name === n).annotations.readOnlyHint;
    expect([hint("get_work_log"), hint("add_work_log"), hint("request_refresh")]).toEqual([true, false, false]);
  });

  it("lists clients and finds one by name or domain", async () => {
    const r = await call("list_clients");
    expect(r.structuredContent.clients[0]).toMatchObject({ id: clientId, name: "Gateway Roofing", domain: "gatewayroofingstl.com", trackedKeywords: 1 });
    const byDomain = await call("get_ranked_keywords", { client: "https://www.gatewayroofingstl.com/" });
    expect(byDomain.structuredContent.keywords.map((k: { keyword: string }) => k.keyword)).toEqual(["roofing contractor st louis", "roof repair kirkwood"]);
    const top10 = await call("get_ranked_keywords", { client: "gateway", max_position: 10 });
    expect(top10.structuredContent.total).toBe(1);
    const nope = await call("get_seo_report", { client: "Nobody Plumbing" });
    expect(nope.isError).toBe(true);
    expect(nope.content[0].text).toMatch(/list_clients/);
  });

  it("returns the SEO report without lead contact details", async () => {
    const r = await call("get_seo_report", { client: clientId });
    expect(r.isError).toBe(false);
    const s = r.structuredContent;
    expect(s.trackedRankings.rows[0]).toMatchObject({ keyword: "roofer kirkwood mo", googlePosition: 4, mapsPosition: 2, aiOverview: { shown: true, citesClient: false } });
    expect(s.rankedKeywords).toMatchObject({ top3: 1, page1: 1, page2: 1 });
    expect(s.siteAudit.summary.score).toBe(88);
    expect(s.siteAudit.issues[0].urls).toHaveLength(3); // trimmed in the overview
    expect(s.leadsLast90Days.byChannel.find((c: { channel: string }) => c.channel === "organic_search")).toMatchObject({ leads: 1, calls: 1, valueDollars: 500 });
    expect(s.leadsLast90Days.seoLandingPages[0]).toEqual({ url: "https://gatewayroofingstl.com/repair", leads: 1 });
    const text = JSON.stringify(s);
    expect(text).not.toContain("Pat Doe");
    expect(text).not.toContain("3145550100");
  });

  it("returns the full audit, and won't pay for checks that are still fresh", async () => {
    const a = await call("get_site_audit", { client: "gatewayroofingstl.com" });
    expect(a.structuredContent.latest.issues[0].urls).toHaveLength(4);
    for (const what of ["rankings", "keywords", "audit"]) {
      const r = await call("request_refresh", { client: "Gateway Roofing", what });
      expect(r.structuredContent.started).toBe(false);
    }
    const bad = await call("request_refresh", { client: "Gateway Roofing", what: "everything" });
    expect(bad.isError).toBe(true);
  });

  it("serves the same tools over plain HTTP with an OpenAPI spec", async () => {
    const { GET, POST } = await import("@/app/api/agent/v1/[...path]/route");
    const ctx = (p: string[]) => ({ params: Promise.resolve({ path: p }) });
    const spec = await (await GET(new Request("https://metrics.test/api/agent/v1/openapi.json"), ctx(["openapi.json"]))).json();
    expect(Object.keys(spec.paths)).toContain("/get_seo_report");
    expect((await POST(new Request("https://metrics.test/api/agent/v1/list_clients", { method: "POST" }), ctx(["list_clients"]))).status).toBe(401);
    const ok = await POST(new Request("https://metrics.test/api/agent/v1/get_site_audit", { method: "POST", headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify({ client: "gateway" }) }), ctx(["get_site_audit"]));
    expect(ok.status).toBe(200);
    expect((await ok.json()).latest.summary.score).toBe(88);
  });

  it("adds work log entries without duplicates and reads them back", async () => {
    const a = await call("add_work_log", { client: "gatewayroofingstl.com", title: "Rewrote title tags on 12 service pages", details: "Added city names.", date: "2026-12-09", category: "on-page seo" });
    expect(a.isError).toBe(false);
    expect(a.structuredContent).toMatchObject({ client: "Gateway Roofing", updatedExisting: false, entry: { date: "2026-12-09", category: "SEO", showToClient: true, addedBy: "agent" } });
    const again = await call("add_work_log", { client: "Gateway Roofing", title: "rewrote title tags on 12 service pages", details: "Added city names to 12 pages.", date: "2026-12-09" });
    expect(again.structuredContent.updatedExisting).toBe(true);
    await call("add_work_log", { client: "Gateway Roofing", title: "Checked GBP categories", category: "gbp", show_to_client: false });
    const bad = await call("add_work_log", { client: "Gateway Roofing", title: "Future work", date: "2999-01-01" });
    expect(bad.isError).toBe(true);
    expect((await call("add_work_log", { client: "Gateway Roofing", title: "" })).isError).toBe(true);
    const log = await call("get_work_log", { client: "Gateway Roofing" });
    expect(log.structuredContent.returned).toBe(2);
    expect(log.structuredContent.entries[1]).toMatchObject({ title: "rewrote title tags on 12 service pages", summary: "Added city names to 12 pages." });
    expect(log.structuredContent.entries[0]).toMatchObject({ category: "Google Business Profile", showToClient: false });
    const ranged = await call("get_work_log", { client: "Gateway Roofing", from: "2026-12-01", to: "2026-12-09" });
    expect(ranged.structuredContent.returned).toBe(1);
  });

  it("saves a title with checklist items, and turns bullet text into items", async () => {
    const r = await call("add_work_log", { client: "Gateway Roofing", title: "Rebuilt the town pages", summary: "To rank in Kirkwood.", date: "2026-12-08",
      items: [{ what: "Fixed the map labels", why: "A dot was in the wrong town" }, { what: "  Added a 10-question FAQ " }, { what: "" }] });
    expect(r.structuredContent.entry).toMatchObject({ summary: "To rank in Kirkwood.", items: [{ text: "Fixed the map labels", why: "A dot was in the wrong town" }, { text: "Added a 10-question FAQ" }] });
    const b = await call("add_work_log", { client: "Gateway Roofing", title: "Cleaned up listings", date: "2026-12-08", details: "Fixed directory listings.\n\n- Bing Places verified\n- Yelp claimed" });
    expect(b.structuredContent.entry).toMatchObject({ summary: "Fixed directory listings.", items: [{ text: "Bing Places verified" }, { text: "Yelp claimed" }] });
  });
});
