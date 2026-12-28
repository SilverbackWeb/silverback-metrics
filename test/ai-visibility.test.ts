/** AI visibility: AI assistant detection, DataForSEO parsing, scoring, the GA4 rows, and the pages. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import * as schema from "@/db/schema";
import { makeTestDb } from "./pgdb";
import { aiAssistant, aiSourcePattern } from "@/lib/ai-sources";
import { classify, sourceMedium } from "@/lib/attribution";
import { channelFromSourceName } from "@/lib/callrail";
import { findAiOverview, organicTask } from "@/lib/dataforseo";
import { ga4AiRows, QUESTION_PATTERN } from "@/lib/google-sync";
import { pickModel, analyzeAnswer, brandNames, parseCompetitors, parseLlmAnswer, parsePrompts, shareOfVoice, suggestPrompts, type Brand } from "@/lib/ai-visibility";

process.env.AUTH_SECRET = "test-secret-at-least-16";
const holder: { db: Awaited<ReturnType<typeof makeTestDb>> | null; token: string | null } = { db: null, token: null };
vi.mock("@/db", async () => ({ schema: await import("@/db/schema"), db: new Proxy({}, { get: (_t, p) => Reflect.get(holder.db!, p, holder.db) }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "sbm_session" && holder.token ? { value: holder.token } : undefined), set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "metrics.test" }),
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ push: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

describe("recognising AI assistants", () => {
  it("matches referrer hosts, URLs and utm_source values", () => {
    expect(aiAssistant("chatgpt.com")).toBe("chatgpt");
    expect(aiAssistant("https://chat.openai.com/c/123")).toBe("chatgpt");
    expect(aiAssistant("www.perplexity.ai")).toBe("perplexity");
    expect(aiAssistant("gemini.google.com")).toBe("gemini");
    expect(aiAssistant("copilot.microsoft.com")).toBe("copilot");
    expect(aiAssistant("claude.ai")).toBe("claude");
    expect(aiAssistant("ChatGPT")).toBe("chatgpt");
    expect(aiAssistant("google.com")).toBeNull();
    expect(aiAssistant("notchatgpt.com")).toBeNull();
    expect(aiAssistant("")).toBeNull();
  });
  it("classifies AI visits as their own channel, ahead of search and tagged links", () => {
    expect(classify({ utm_source: "chatgpt.com" })).toBe("ai_assistant");
    expect(classify({ referrer: "https://gemini.google.com/" })).toBe("ai_assistant");
    expect(classify({ referrer: "https://www.perplexity.ai/search?q=x" })).toBe("ai_assistant");
    expect(classify({ referrer: "https://www.google.com/" })).toBe("organic_search");
    expect(classify({ utm_source: "chatgpt.com", gclid: "x" })).toBe("google_ads");
    expect(sourceMedium({ referrer: "https://claude.ai/chat/1" })).toBe("claude.ai / ai");
    expect(channelFromSourceName("ChatGPT")).toBe("ai_assistant");
  });
  it("the shared pattern matches the same sources in Postgres (backfill) and GA4", async () => {
    const re = new RegExp(aiSourcePattern());
    for (const s of ["chatgpt.com", "perplexity.ai", "gemini.google.com", "copilot", "claude.ai"]) expect(re.test(s)).toBe(true);
    for (const s of ["google", "bing.com", "facebook.com"]) expect(re.test(s)).toBe(false);
  });
});

describe("DataForSEO parsing", () => {
  it("asks for on-demand AI Overviews in organic checks", () => {
    expect(organicTask("electrician", "Kirkwood,Missouri,United States")).toMatchObject({ load_async_ai_overview: true });
  });
  it("finds an AI Overview and whether it cites the client", () => {
    const serp = { items: [
      { type: "ai_overview", references: [{ domain: "angi.com", url: "https://angi.com/x" }, { domain: "www.exceptionalelectric.com", url: "https://www.exceptionalelectric.com/panel/#:~:text=abc" }],
        items: [{ references: [{ domain: "yelp.com", url: "https://yelp.com/y" }] }] },
      { type: "organic", domain: "exceptionalelectric.com", rank_group: 3 },
    ] };
    expect(findAiOverview(serp, "exceptionalelectric.com")).toEqual({ shown: true, cited: true, citedUrl: "https://www.exceptionalelectric.com/panel/", sources: ["angi.com", "exceptionalelectric.com", "yelp.com"] });
    expect(findAiOverview({ items: [{ type: "organic" }] }, "x.com")).toEqual({ shown: false, cited: false, citedUrl: null, sources: [] });
  });
  it("reads an LLM answer's text and cited URLs", () => {
    const res = { items: [{ type: "reasoning", sections: [{ text: "thinking" }] }, { type: "message", sections: [
      { type: "text", text: "Try Exceptional Electric (https://exceptionalelectric.com) or Acme.", annotations: [{ url: "https://vertex/redirect", direct_url: "https://acme.com/about" }] },
    ] }] };
    const a = parseLlmAnswer(res);
    expect(a.text).toBe("Try Exceptional Electric (https://exceptionalelectric.com) or Acme.");
    expect(a.urls).toEqual(["https://acme.com/about", "https://exceptionalelectric.com"]);
  });
});

describe("scoring AI answers", () => {
  const me: Brand = { name: "Exceptional Electric", names: brandNames(["Exceptional Electric LLC", null], "exceptionalelectric.com"), domain: "exceptionalelectric.com" };
  const comps: Brand[] = [
    { name: "Acme Electric", names: brandNames(["Acme Electric"], "acme.com"), domain: "acme.com" },
    { name: "Bright & Co", names: brandNames(["Bright & Co"], null), domain: null },
  ];
  it("finds who is named, in what order, and who is linked", () => {
    const r = analyzeAnswer({ text: "1. Acme Electric - great.\n2. Exceptional Electric, LLC - fast.\n", urls: ["https://www.exceptionalelectric.com/"] }, me, comps);
    expect(r).toMatchObject({ mentioned: true, cited: true, rank: 2, competitors: ["Acme Electric"] });
    const r2 = analyzeAnswer({ text: "Bright and Co is good.", urls: [] }, me, comps);
    expect(r2).toMatchObject({ mentioned: false, cited: false, rank: null, competitors: ["Bright & Co"] });
    const r3 = analyzeAnswer({ text: "See ExceptionalElectric.com for panels.", urls: [] }, me, comps);
    expect(r3.mentioned).toBe(true);
    // "Exceptional" alone is not the business.
    expect(analyzeAnswer({ text: "An exceptional electrician.", urls: [] }, me, comps).mentioned).toBe(false);
  });
  it("share of voice counts mentions across all answers, skipping errors", () => {
    const rows = [
      { promptId: "a", engine: "chatgpt", mentioned: true, cited: false, rank: 1, competitors: ["Acme Electric"], error: null },
      { promptId: "a", engine: "gemini", mentioned: false, cited: false, rank: null, competitors: ["Acme Electric"], error: null },
      { promptId: "a", engine: "perplexity", mentioned: false, cited: false, rank: null, competitors: [], error: "HTTP 500" },
    ];
    const s = shareOfVoice(rows, ["Acme Electric", "Bright & Co"]);
    expect(s).toMatchObject({ answers: 2, mentioned: 1, mentionRate: 0.5 });
    expect(s.share).toBeCloseTo(1 / 3);
    expect(s.competitors[0]).toMatchObject({ name: "Acme Electric", mentions: 2 });
    expect(shareOfVoice(rows, []).share).toBeNull();
  });
  it("parses the Setup tab's lists", () => {
    expect(parseCompetitors("Acme Electric | https://www.acme.com/\nbright.com\n\nAcme Electric | dup.com")).toEqual([{ name: "Acme Electric", domain: "acme.com" }, { name: "bright.com", domain: "bright.com" }]);
    expect(parsePrompts("  best  electrician  \n\nhi\nbest electrician")).toEqual(["best electrician"]);
    expect(suggestPrompts(["electrician near me"], ["Kirkwood,Missouri,United States"])).toEqual(["Who is the best electrician in Kirkwood, Missouri? Recommend a few companies."]);
  });
});

describe("retired model names", () => {
  it("picks a current web-search model from DataForSEO's list", () => {
    const gem = [
      { model_name: "gemini-3-pro", reasoning: true, web_search_supported: true },
      { model_name: "gemini-3-flash-preview-11-01", web_search_supported: true },
      { model_name: "gemini-3-flash-lite", web_search_supported: true },
      { model_name: "gemini-3-flash", web_search_supported: true },
      { model_name: "gemini-2.5-flash", web_search_supported: true },
      { model_name: "gemini-3.5-flash-nosearch", web_search_supported: false },
    ];
    expect(pickModel(gem, "gemini")).toBe("gemini-3-flash");
    // Current Gemini models are all reasoning models: still pick one.
    expect(pickModel([{ model_name: "gemini-3-flash", reasoning: true, web_search_supported: true }, { model_name: "gemini-3-pro", reasoning: true, web_search_supported: true }], "gemini")).toBe("gemini-3-flash");
    expect(pickModel([{ model_name: "gpt-5", web_search_supported: true }, { model_name: "gpt-5-mini", web_search_supported: true }, { model_name: "gpt-5-mini-2025-08-07", web_search_supported: true }], "chatgpt")).toBe("gpt-5-mini");
    expect(pickModel([], "perplexity")).toBeNull();
  });
});

describe("Google syncs", () => {
  it("GA4 AI rows merge sources per assistant and drop non-AI rows", () => {
    const report = { rows: [
      { dimensionValues: [{ value: "20261201" }, { value: "chatgpt.com" }, { value: "/panel" }], metricValues: [{ value: "3" }, { value: "2" }, { value: "1" }] },
      { dimensionValues: [{ value: "20261201" }, { value: "chat.openai.com" }, { value: "/panel" }], metricValues: [{ value: "1" }, { value: "1" }, { value: "0" }] },
      { dimensionValues: [{ value: "20261201" }, { value: "google" }, { value: "/" }], metricValues: [{ value: "9" }, { value: "9" }, { value: "9" }] },
    ] };
    expect(ga4AiRows("c1", report)).toEqual([{ clientId: "c1", day: "2026-12-01", assistant: "chatgpt", landingPage: "/panel", sessions: 4, engagedSessions: 3, keyEvents: 1 }]);
  });
  it("question pattern catches questions and long searches", () => {
    const re = new RegExp(QUESTION_PATTERN);
    expect(re.test("how much does a panel upgrade cost")).toBe(true);
    expect(re.test("electrician kirkwood")).toBe(false);
    expect(re.test("best rated licensed electrician in kirkwood mo")).toBe(true);
  });
});

describe("AI visibility on the pages", () => {
  let clientId: string, agencyId: string, ownerId: string;
  beforeAll(async () => {
    const db = (holder.db = await makeTestDb());
    const [a] = await db.insert(schema.users).values({ email: "team@silverbackweb.com", name: "Team", isAgency: true, agencyRole: "agency_admin" }).returning();
    const [o] = await db.insert(schema.users).values({ email: "owner@ee.com", name: "Owner" }).returning();
    agencyId = a.id; ownerId = o.id;
    const [c] = await db.insert(schema.clients).values({ name: "Exceptional Electric", website: "https://exceptionalelectric.com", aiCompetitors: [{ name: "Acme Electric", domain: "acme.com" }] }).returning();
    clientId = c.id;
    await db.insert(schema.memberships).values({ userId: o.id, clientId, role: "client_owner" });
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    await db.insert(schema.leads).values({ clientId, type: "form", source: "elementor", channel: classify({ utm_source: "chatgpt.com" }), utmSource: "chatgpt.com", name: "AI Lead", status: "won", saleCents: 420000 });
    await db.insert(schema.ga4AiDaily).values({ clientId, day, assistant: "perplexity", landingPage: "/ev-chargers", sessions: 12, engagedSessions: 9, keyEvents: 2 });
    const [p] = await db.insert(schema.aiPrompts).values({ clientId, prompt: "Best electrician in Kirkwood, MO?" }).returning();
    await db.insert(schema.aiAnswers).values([
      { promptId: p.id, clientId, day, engine: "chatgpt", mentioned: true, cited: true, rank: 1, competitors: ["Acme Electric"], answer: "Exceptional Electric is great." },
      { promptId: p.id, clientId, day, engine: "gemini", mentioned: false, competitors: ["Acme Electric"], answer: "Acme Electric." },
      { promptId: p.id, clientId, day, engine: "perplexity", error: "HTTP 500" },
    ]);
    const [k] = await db.insert(schema.rankKeywords).values({ clientId, keyword: "electrician kirkwood" }).returning();
    await db.insert(schema.rankResults).values({ keywordId: k.id, day, engine: "organic", location: "Kirkwood,Missouri,United States", position: 4, aiOverview: true, aiCited: true, aiSources: ["angi.com", "exceptionalelectric.com"] });
    await db.insert(schema.gscTop).values({ clientId, kind: "question", key: "how much to install an ev charger", clicks: 3, impressions: 140, position: 6.2 });
  });
  const as = async (userId: string, agency: boolean) => { const { signSession } = await import("@/lib/session"); holder.token = await signSession({ userId, name: "x", agency }); };
  const render = async (el: Promise<React.ReactElement>) => renderToString(await el).replace(/<!-- -->/g, "");
  const p = () => ({ params: Promise.resolve({ clientId }), searchParams: Promise.resolve({}) });

  it("overview and report show visits, leads, AI answers, share of voice, AI Overviews and questions to a client login", async () => {
    await as(ownerId, false);
    const ov = await render((await import("@/app/c/[clientId]/page")).default(p()));
    expect(ov).toContain("AI visibility");
    expect(ov).toContain("AI Assistants"); // lead source row
    expect(ov).toContain("Perplexity");
    expect(ov).toContain("$4,200 won");
    expect(ov).toContain("1 of 2"); // named in 1 of 2 answers (the error is skipped)
    expect(ov).toContain("Best electrician in Kirkwood, MO?");
    expect(ov).toContain("✓ #1 🔗");
    expect(ov).toContain("50%"); // share of voice: 1 of 2 mentions
    expect(ov).toContain("electrician kirkwood");
    expect(ov).toContain("how much to install an ev charger");
    expect(ov).toContain("/ev-chargers");
    expect(ov).toContain("Read the answers");
    const rp = await render((await import("@/app/c/[clientId]/report/page")).default(p()));
    expect(rp).toContain("AI visibility");
    expect(rp).not.toContain("Read the answers");
  });
  it("setup saves prompts and competitors and runs a check through DataForSEO", async () => {
    await as(agencyId, true);
    const st = await render((await import("@/app/c/[clientId]/setup/page")).default(p()));
    expect(st).toContain('id="ai"');
    expect(st).toContain('name="cname" value="Acme Electric"');
    expect(st).toContain('name="csite" value="acme.com"');
    expect(st).toContain('name="prompt" value="Best electrician in Kirkwood, MO?"');
    if (process.env.SNAP) require("node:fs").writeFileSync(process.env.SNAP, st);
    process.env.DATAFORSEO_LOGIN = "l"; process.env.DATAFORSEO_PASSWORD = "p";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith("gemini/llm_responses/models")) return Response.json({ tasks: [{ status_code: 20000, result: [{ model_name: "gemini-9-flash", web_search_supported: true }] }] });
      if (url.includes("gemini") && !String(init?.body).includes("gemini-9-flash")) return Response.json({ tasks: [{ status_code: 40501, status_message: "Invalid Field: 'model_name'." }] });
      return Response.json({ tasks: [{ status_code: 20000, result: [{ items: [{ type: "message", sections: [{ text: url.includes("gemini") ? "Call Acme Electric." : "Exceptional Electric and Acme Electric." }] }] }] }] });
    });
    const { runAiCheck } = await import("@/lib/ai-visibility");
    const r = await runAiCheck(clientId);
    vi.unstubAllGlobals();
    expect(r).toEqual({ answers: 3, failed: 0 });
    expect(calls.filter((u) => u.includes("llm_responses/live"))).toHaveLength(4); // Gemini retried once with a current model
    expect(calls.filter((u) => u.endsWith("/models"))).toHaveLength(1);
    const { eq } = await import("drizzle-orm");
    const rows = await holder.db!.select().from(schema.aiAnswers).where(eq(schema.aiAnswers.clientId, clientId));
    expect(rows.find((x) => x.engine === "gemini")).toMatchObject({ mentioned: false, competitors: ["Acme Electric"], error: null });
    expect(rows.find((x) => x.engine === "perplexity")).toMatchObject({ mentioned: true, rank: 1, error: null });
  });
});
