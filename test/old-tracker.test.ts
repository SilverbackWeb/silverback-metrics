/** Old-tracker leads with no source show as "Unattributed (old tracker)"; the organic estimate is kept separate. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import * as schema from "@/db/schema";
import { displayChannel, estimateOrganic } from "@/lib/reports";
import { journeySteps } from "@/lib/journey";
import { makeTestDb } from "./pgdb";

describe("displayChannel", () => {
  it("only relabels imported leads that classified as direct", () => {
    expect(displayChannel({ channel: "direct", source: "sheet_import" })).toBe("unattributed");
    expect(displayChannel({ channel: "organic_search", source: "sheet_import" })).toBe("organic_search");
    expect(displayChannel({ channel: "direct", source: "elementor" })).toBe("direct");
  });
});

describe("estimateOrganic", () => {
  it("applies GA4's organic share of visits to the unattributed leads", () => {
    const e = estimateOrganic(10, [{ channelGroup: "Organic Search", sessions: 600 }, { channelGroup: "Direct", sessions: 300 }, { channelGroup: "Paid Search", sessions: 100 }]);
    expect(e).toMatchObject({ leads: 6, of: 10, sharePct: 60, sessions: 1000 });
  });
  it("is null without unattributed leads or without visits", () => {
    expect(estimateOrganic(0, [{ channelGroup: "Organic Search", sessions: 5 }])).toBeNull();
    expect(estimateOrganic(4, [])).toBeNull();
  });
});

describe("journey for an old-tracker lead", () => {
  it("says the source wasn't recorded instead of 'typed the address'", () => {
    const steps = journeySteps(null, { landing: "https://utzroof.com/" }, { type: "form", createdAt: new Date(), callDurationSec: null, formName: null, channel: "unattributed" });
    expect(steps[0].title).toBe("Arrived · Source not recorded (old tracker)");
  });
});

process.env.AUTH_SECRET = "test-secret-at-least-16";
const holder: { db: Awaited<ReturnType<typeof makeTestDb>> | null; token: string | null } = { db: null, token: null };
vi.mock("@/db", async () => ({ schema: await import("@/db/schema"), db: new Proxy({}, { get: (_t, p) => Reflect.get(holder.db!, p, holder.db) }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "sbm_session" && holder.token ? { value: holder.token } : undefined), set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "metrics.test" }),
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ push: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let clientId: string, ownerId: string;
beforeAll(async () => {
  const db = (holder.db = await makeTestDb());
  const [o] = await db.insert(schema.users).values({ email: "owner@utz.test", name: "Owner" }).returning();
  const [c] = await db.insert(schema.clients).values({ name: "Utz Test" }).returning();
  ownerId = o.id; clientId = c.id;
  await db.insert(schema.memberships).values({ userId: o.id, clientId: c.id, role: "client_owner" });
  const now = new Date();
  await db.insert(schema.leads).values([
    ...Array.from({ length: 4 }, (_, i) => ({ clientId: c.id, type: "form" as const, source: "sheet_import", externalId: `old${i}`, channel: "direct", createdAt: now })),
    { clientId: c.id, type: "form", source: "sheet_import", externalId: "old-org", channel: "organic_search", createdAt: now },
  ]);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(now);
  await db.insert(schema.ga4Daily).values([
    { clientId: c.id, day, channelGroup: "Organic Search", sessions: 750 },
    { clientId: c.id, day, channelGroup: "Direct", sessions: 250 },
  ]);
  await db.insert(schema.gscDaily).values({ clientId: c.id, day, clicks: 123, impressions: 4567, avgPosition: 8.4 });
  await db.insert(schema.gscMonthly).values({ clientId: c.id, month: day.slice(0, 7), searches: 1234, page1: 87, top3: 20 });
  const { signSession } = await import("@/lib/session");
  holder.token = await signSession({ userId: ownerId, name: "Owner", agency: false });
});

describe("client views", () => {
  const p = () => ({ params: Promise.resolve({ clientId }), searchParams: Promise.resolve({}) });
  const clean = (h: string) => h.replace(/<!-- -->/g, "").replace(/&#x27;|&apos;/g, "'");
  it("overview: unattributed row, note, estimate apart from Organic Search, and Search Console", async () => {
    const ov = clean(renderToString(await (await import("@/app/c/[clientId]/page")).default(p())));
    expect(ov).toContain("Unattributed (old tracker)");
    expect(ov).not.toContain("</i>Direct</span>"); // no Direct row in the sources table
    expect(ov).toContain("Tracking was upgraded in December 2026");
    expect(ov).toContain("about 3 of 4"); // 75% organic share x 4 unattributed
    expect(ov).toContain("not counted in the Organic Search row");
    expect(ov).toContain("Clicks from Google");
    expect(ov).toContain("4,567");
    expect(ov).toContain("Searches you show up for");
    expect(ov).toContain("1,234");
    expect(ov).not.toContain("Average position");
  });
  it("report and SEO tab show the same, still marked as an estimate", async () => {
    const rp = clean(renderToString(await (await import("@/app/c/[clientId]/report/page")).default(p())));
    expect(rp).toContain("Unattributed (old tracker)");
    expect(rp).toContain("about 3 of 4");
    expect(rp).toContain("Searches on page 1");
    expect(rp).toContain("87");
    expect(rp).not.toContain("Average position");
    const seo = clean(renderToString(await (await import("@/app/c/[clientId]/seo/page")).default({ ...p(), searchParams: Promise.resolve({}) })));
    expect(seo).toContain("about 3 more");
    expect(seo).toContain("Not included in the count above");
  });
});
