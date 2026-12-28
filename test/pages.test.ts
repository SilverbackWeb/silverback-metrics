/** Smoke-render the dashboard pages against a real (in-memory) Postgres, as agency and client users. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import * as schema from "@/db/schema";
import { makeTestDb } from "./pgdb";

process.env.AUTH_SECRET = "test-secret-at-least-16";
const holder: { db: Awaited<ReturnType<typeof makeTestDb>> | null; token: string | null } = { db: null, token: null };
vi.mock("@/db", async () => ({ schema: await import("@/db/schema"), db: new Proxy({}, { get: (_t, p) => Reflect.get(holder.db!, p, holder.db) }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "sbm_session" && holder.token ? { value: holder.token } : undefined), set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "metrics.test" }),
}));
vi.mock("next/navigation", () => ({
  redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
  useRouter: () => ({ push: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let gateway: string, other: string, leadId: string, agencyId: string, ownerId: string;

beforeAll(async () => {
  const db = (holder.db = await makeTestDb());
  const [a] = await db.insert(schema.users).values({ email: "mike@silverbackweb.com", name: "Mike", isAgency: true, agencyRole: "agency_admin" }).returning();
  const [o] = await db.insert(schema.users).values({ email: "owner@gateway.com", name: "Dana Keller" }).returning();
  agencyId = a.id; ownerId = o.id;
  const [c1] = await db.insert(schema.clients).values({ name: "Gateway Roofing", website: "https://gatewayroofingstl.com" }).returning();
  const [c2] = await db.insert(schema.clients).values({ name: "Other Client" }).returning();
  gateway = c1.id; other = c2.id;
  await db.insert(schema.memberships).values({ userId: o.id, clientId: c1.id, role: "client_owner" });
  await db.insert(schema.sites).values({ clientId: c1.id, domain: "gatewayroofingstl.com", siteKey: "gw7k2q", ingestToken: "tok", lastSeenAt: new Date() });
  const now = new Date();
  const [l] = await db.insert(schema.leads).values([
    { clientId: c1.id, type: "form", source: "elementor", channel: "google_ads", name: "Jane Doe", createdAt: now, valueCents: 15000, utmCampaign: "21844",
      lastTouch: { utm_source: "google", utm_medium: "cpc", gclid: "G1", landing: "https://gatewayroofingstl.com/roof-replacement/" }, landingPage: "https://gatewayroofingstl.com/roof-replacement/" },
    { clientId: c1.id, type: "call", source: "callrail", channel: "gbp", name: "Bob Smith", createdAt: now, status: "won", saleCents: 1400000, callDurationSec: 185 },
  ]).returning();
  leadId = l.id;
});

async function as(userId: string, name: string, agency: boolean) {
  const { signSession } = await import("@/lib/session");
  holder.token = await signSession({ userId, name, agency });
}
const render = async (el: Promise<React.ReactElement>) => renderToString(await el);

describe("pages as the Silverback team", () => {
  it("home lists every client with tracking health", async () => {
    await as(agencyId, "Mike", true);
    const { default: Home } = await import("@/app/page");
    const html = await render(Home());
    expect(html).toContain("Gateway Roofing");
    expect(html).toContain("Other Client");
    expect(html).toContain("No site added");
  });
  it("overview, leads, lead and setup render", async () => {
    await as(agencyId, "Mike", true);
    const p = { params: Promise.resolve({ clientId: gateway }), searchParams: Promise.resolve({}) };
    const ov = await render((await import("@/app/c/[clientId]/page")).default(p));
    expect(ov).toContain("Where leads came from");
    expect(ov).toContain("$14,000");
    const ls = await render((await import("@/app/c/[clientId]/leads/page")).default(p));
    expect(ls).toContain("Jane Doe");
    expect(ls).toContain("Call · 3m 5s");
    const ld = await render((await import("@/app/c/[clientId]/leads/[leadId]/page")).default({ params: Promise.resolve({ clientId: gateway, leadId }), searchParams: Promise.resolve({}) }));
    expect(ld).toContain("Arrived · Google Ads");
    expect(ld).toContain("Sale amount");
    const st = await render((await import("@/app/c/[clientId]/setup/page")).default(p));
    expect(st).toContain("/api/ingest/elementor/gw7k2q?token=tok");
    expect(st).toContain("Dana Keller");
  });
});

describe("date period", () => {
  it("a range shows on Overview and Leads, and the tab links keep it", async () => {
    await as(agencyId, "Mike", true);
    const p = { params: Promise.resolve({ clientId: gateway }), searchParams: Promise.resolve({ r: "ytd" }) };
    const ov = await render((await import("@/app/c/[clientId]/page")).default(p));
    expect(ov).toContain("This year at a glance");
    expect(ov).toContain("Leads by month");
    expect(ov).toContain(`href="/c/${gateway}/leads?r=ytd"`);
    const ls = await render((await import("@/app/c/[clientId]/leads/page")).default(p));
    expect(ls).toContain("Jane Doe");
    expect(ls).toContain("This year, Jan 1");
    expect(ls).toContain(`/leads/${leadId}?r=ytd`);
    const ads = await render((await import("@/app/c/[clientId]/ads/page")).default(p));
    expect(ads).toContain(`href="/c/${gateway}/leads?r=ytd"`);
    expect(ads).toContain(`leads?r=ytd&amp;ch=google_ads`);
    expect(ads).toContain('<option value="ytd" selected="">');
    const seo = await render((await import("@/app/c/[clientId]/seo/page")).default({ ...p, searchParams: Promise.resolve({ r: "ytd" }) }));
    expect(seo).toContain('<option value="ytd" selected="">');
    expect(seo).toContain(`leads?r=ytd&amp;ch=organic_search`);
    const local = await render((await import("@/app/c/[clientId]/local/page")).default({ ...p, searchParams: Promise.resolve({ r: "ly" }) }));
    expect(local).toContain(`Showing rankings as of Dec 31, ${new Date().getFullYear() - 1}`);
    const rep = await render((await import("@/app/c/[clientId]/report/page")).default(p));
    expect(rep).not.toContain('<option value="ytd" selected="">');
    expect(rep).toContain(`href="/c/${gateway}/leads?r=ytd"`);
  });
  it("a month picked on Overview carries to the other tabs", async () => {
    await as(agencyId, "Mike", true);
    const p = { params: Promise.resolve({ clientId: gateway }), searchParams: Promise.resolve({ m: "2026-10" }) };
    const ov = await render((await import("@/app/c/[clientId]/page")).default(p));
    expect(ov).toContain(`href="/c/${gateway}/leads?m=2026-10"`);
    expect(ov).toContain(`href="/c/${gateway}/report?m=2026-10"`);
    const ld = await render((await import("@/app/c/[clientId]/leads/[leadId]/page")).default({ params: Promise.resolve({ clientId: gateway, leadId }), searchParams: Promise.resolve({ m: "2026-10" }) }));
    expect(ld).toContain(`/c/${gateway}/leads?m=2026-10`);
  });
});

describe("cost and return", () => {
  it("overview shows cost per lead and return from ad spend plus monthly costs; setup lists the costs", async () => {
    await as(agencyId, "Mike", true);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    await holder.db!.insert(schema.adsDaily).values({ clientId: gateway, day, campaignId: "1", campaignName: "Roofing", clicks: 40, costMicros: 500_000_000 });
    await holder.db!.insert(schema.channelCosts).values({ clientId: gateway, channel: "gbp", fromMonth: "2020-01", monthlyCents: 30000, note: "GBP management" });
    await holder.db!.insert(schema.ga4Daily).values({ clientId: gateway, day, channelGroup: "Organic Search", sessions: 300, users: 250, engagedSessions: 200, keyEvents: 4 });
    const p = { params: Promise.resolve({ clientId: gateway }), searchParams: Promise.resolve({}) };
    const ov = await render((await import("@/app/c/[clientId]/page")).default(p));
    expect(ov).toContain("Cost per lead");
    expect(ov).toContain("$800"); // $500 Ads + $300 GBP
    expect(ov).toContain("+4,567%"); // GBP: ($14,000 - $300) / $300
    expect(ov).toContain("Website visits");
    expect(ov.replace(/<!-- -->/g, "")).toContain("1 lead per 150 visits");
    // A client login never sees the monthly costs, only Google ad spend.
    await as(ownerId, "Dana Keller", false);
    const cv = (await render((await import("@/app/c/[clientId]/page")).default(p))).replace(/<!-- -->/g, "");
    expect(cv).toContain("Ad spend");
    expect(cv).toContain("$500");
    expect(cv).not.toContain("$800");
    expect(cv).not.toContain("+4,567%");
    // The monthly report shows the team's summary and ad spend only, never the monthly costs.
    await holder.db!.insert(schema.reportNotes).values({ clientId: gateway, month: day.slice(0, 7), summary: "Calls doubled from GBP.\n\nNext: new service pages." });
    const rp = (await render((await import("@/app/c/[clientId]/report/page")).default(p))).replace(/<!-- -->/g, "");
    expect(rp).toContain("Calls doubled from GBP.");
    expect(rp).toContain("Monthly lead report");
    expect(rp).toContain("Roofing");
    expect(rp).not.toContain("Save summary");
    expect(rp).not.toContain("+4,567%");
    await as(agencyId, "Mike", true);
    const rt = (await render((await import("@/app/c/[clientId]/report/page")).default(p))).replace(/<!-- -->/g, "");
    expect(rt).toContain("Save summary");
    expect(rt).not.toContain("$800"); // team view of the report is still ad spend only
    const st = await render((await import("@/app/c/[clientId]/setup/page")).default(p));
    expect(st).toContain("Monthly costs");
    expect(st).toContain("GBP management");
  });
});

describe("work log", () => {
  it("the team adds, edits and prints entries; the PDF leaves out internal ones", async () => {
    await as(agencyId, "Mike", true);
    const db = holder.db!;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    await db.insert(schema.workLog).values([
      { clientId: gateway, day: today, title: "Fixed 3 broken links", category: "Technical", source: "agent", items: [{ text: "Redirected the old gutters page", why: "It returned a 404" }] },
      { clientId: gateway, day: today, title: "Older free-text entry", details: "Some context.\n- First bullet\n- Second bullet" },
      { clientId: gateway, day: today, title: "Internal: check retainer invoice", clientVisible: false },
      { clientId: other, day: today, title: "Other client's work" },
    ]);
    const p = { params: Promise.resolve({ clientId: gateway }), searchParams: Promise.resolve({}) };
    const page = (await render((await import("@/app/c/[clientId]/log/page")).default(p))).replace(/<!-- -->/g, "");
    expect(page).toContain("Fixed 3 broken links");
    expect(page).toContain("SEO agent");
    expect(page).toContain("Download PDF");
    expect(page).not.toContain("Other client's work");
    const pdf = (await render((await import("@/app/c/[clientId]/log/pdf/page")).default(p))).replace(/<!-- -->/g, "");
    expect(pdf).toContain("Work completed");
    expect(pdf).toContain("Fixed 3 broken links");
    expect(pdf).toContain("Redirected the old gutters page");
    expect(pdf).toContain("It returned a 404");
    expect(pdf).toContain("<li>"); // bullets from older free text become checklist items
    expect(pdf).toContain("Second bullet");
    expect(pdf).not.toContain("retainer");
    expect(pdf).not.toContain("SEO agent");
  });
});

describe("pages as a client owner", () => {
  it("goes straight to their own dashboard and cannot open another client", async () => {
    await as(ownerId, "Dana Keller", false);
    const { default: Home } = await import("@/app/page");
    await expect(render(Home())).rejects.toThrow(`REDIRECT /c/${gateway}`);
    const p = (id: string) => ({ params: Promise.resolve({ clientId: id }), searchParams: Promise.resolve({}) });
    await expect(render((await import("@/app/c/[clientId]/page")).default(p(other)))).rejects.toThrow("NOT_FOUND");
    await expect(render((await import("@/app/c/[clientId]/setup/page")).default(p(gateway)))).rejects.toThrow("NOT_FOUND");
    await expect(render((await import("@/app/c/[clientId]/log/page")).default(p(gateway)))).rejects.toThrow("NOT_FOUND");
    await expect(render((await import("@/app/c/[clientId]/log/pdf/page")).default(p(gateway)))).rejects.toThrow("NOT_FOUND");
    const ld = await render((await import("@/app/c/[clientId]/leads/[leadId]/page")).default({ params: Promise.resolve({ clientId: gateway, leadId }), searchParams: Promise.resolve({}) }));
    expect(ld).toContain('name="sale"');
    expect(ld).not.toContain("Setup");
    expect(ld).not.toContain("Work log");
  });
  it("cannot open a lead through another client's URL", async () => {
    await as(agencyId, "Mike", true);
    await expect(render((await import("@/app/c/[clientId]/leads/[leadId]/page")).default({ params: Promise.resolve({ clientId: other, leadId }), searchParams: Promise.resolve({}) }))).rejects.toThrow("NOT_FOUND");
  });
});

describe("editing a lead", () => {
  it("client owner sets a sale amount; status becomes won and both changes are logged", async () => {
    await as(ownerId, "Dana Keller", false);
    const { updateLead } = await import("@/app/c/[clientId]/leads/[leadId]/actions");
    const f = new FormData(); f.set("value", "150"); f.set("sale", "$18,500");
    await expect(updateLead(gateway, leadId, f)).rejects.toThrow("REDIRECT");
    const { eq } = await import("drizzle-orm");
    const [l] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, leadId));
    expect(l).toMatchObject({ status: "won", saleCents: 1850000, valueCents: 15000 });
    const log = await holder.db!.select().from(schema.leadEdits).where(eq(schema.leadEdits.leadId, leadId));
    expect(log.map((e) => [e.field, e.newValue, e.userName]).sort()).toEqual([["sale", "$18,500", "Dana Keller"], ["status", "won", "Dana Keller"]]);
  });
  it("a viewer cannot edit", async () => {
    const db = holder.db!;
    const [v] = await db.insert(schema.users).values({ email: "viewer@gateway.com", name: "Viewer" }).returning();
    await db.insert(schema.memberships).values({ userId: v.id, clientId: gateway, role: "client_viewer" });
    await as(v.id, "Viewer", false);
    const { updateLead } = await import("@/app/c/[clientId]/leads/[leadId]/actions");
    const f = new FormData(); f.set("status", "spam");
    await expect(updateLead(gateway, leadId, f)).rejects.toThrow("NOT_FOUND");
  });
});
