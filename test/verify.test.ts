import { describe, expect, it } from "vitest";
import { verifyChecks, type VerifyFacts } from "@/lib/verify";
import { adsAccountSettings } from "@/lib/google-sync";

const now = new Date("2026-12-02T18:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600e3);
const base: VerifyFacts = {
  now, site: { lastSeenAt: hoursAgo(1), lastFieldSeenAt: hoursAgo(5) },
  lastLeadAt: hoursAgo(3), leadsWithSource: 4, lastTestLeadAt: null, lastCallAt: hoursAgo(2),
  ads: { connected: true, lastSyncAt: hoursAgo(6), error: null, lastSpendDay: "2026-12-01", autoTagging: true, finalUrlSuffix: "utm_source=google&utm_medium=cpc" },
  gsc: { connected: true, lastSyncAt: hoursAgo(6), error: null, lastDay: "2026-11-29" },
  ga4: { connected: true, lastSyncAt: hoursAgo(6), error: null, lastDay: "2026-12-01", needsReconnect: false },
  lastGbpVisitAt: hoursAgo(48), gbpLinkExample: "https://x.com/?utm_source=google&utm_medium=organic&utm_campaign=gbp",
};
const status = (f: VerifyFacts) => Object.fromEntries(verifyChecks(f).map((c) => [c.title, c.status]));

describe("verify checks", () => {
  it("all green on a healthy client", () => {
    expect(Object.values(status(base)).every((s) => s === "good")).toBe(true);
    expect(verifyChecks(base)).toHaveLength(10);
  });
  it("flags broken tracking, auto-tagging off and a failing sync", () => {
    const s = status({ ...base, site: { lastSeenAt: null, lastFieldSeenAt: null }, leadsWithSource: 0,
      ads: { ...base.ads!, autoTagging: false, finalUrlSuffix: null, error: "PERMISSION_DENIED" }, gsc: null, lastGbpVisitAt: null,
      ga4: { connected: false, lastSyncAt: null, error: null, lastDay: null, needsReconnect: true } });
    expect(verifyChecks({ ...base, ga4: { ...base.ga4!, connected: false, needsReconnect: true } }).find((c) => c.title.startsWith("Google Analytics"))?.detail).toContain("Reconnect Google");
    expect(s["Tracking code is on the site"]).toBe("bad");
    expect(s["Tracking field found on a form"]).toBe("bad");
    expect(s["Leads arriving with their source"]).toBe("warn");
    expect(s["Google Ads returning data"]).toBe("bad");
    expect(s["Ads auto-tagging is on"]).toBe("bad");
    expect(s["Ads final URL suffix has UTMs"]).toBe("warn");
    expect(s["Search Console returning data"]).toBe("warn");
    expect(s["Google Business Profile link has our UTMs"]).toBe("warn");
    expect(s["Google Analytics returning data"]).toBe("warn");
  });
  it("treats a Jotform embed as found only once an sb_vid entry arrives", () => {
    const noField = { lastSeenAt: hoursAgo(1), lastFieldSeenAt: null };
    const title = "Tracking field found on a form";
    expect(status({ ...base, site: noField, jotform: { lastEmbedSeenAt: hoursAgo(1), lastVidLeadAt: null } })[title]).toBe("warn");
    expect(status({ ...base, site: noField, jotform: { lastEmbedSeenAt: hoursAgo(1), lastVidLeadAt: hoursAgo(2) } })[title]).toBe("good");
    expect(status({ ...base, site: noField, jotform: null })[title]).toBe("bad");
  });
  it("names GoHighLevel when that's the iframe form on the site", () => {
    const c = verifyChecks({ ...base, site: { lastSeenAt: hoursAgo(1), lastFieldSeenAt: null }, jotform: { lastEmbedSeenAt: hoursAgo(1), lastVidLeadAt: null, label: "GoHighLevel" } });
    expect(c.find((x) => x.title === "Tracking field found on a form")?.detail).toMatch(/^GoHighLevel embed found.*step 2b/);
  });
  it("credits a ?utm_source=test lead and skips Ads lines when Ads isn't used", () => {
    const c = verifyChecks({ ...base, lastTestLeadAt: hoursAgo(1), ads: null });
    expect(c.find((x) => x.title === "Test lead arrived with its source")?.status).toBe("good");
    expect(c.filter((x) => x.title.startsWith("Ads "))).toHaveLength(0);
    expect(c.find((x) => x.title === "Google Ads connected")?.status).toBe("warn");
  });
  it("reads Ads account settings (Google omits false booleans)", () => {
    expect(adsAccountSettings([{ customer: { autoTaggingEnabled: true, finalUrlSuffix: "utm_source=google" } }])).toEqual({ autoTagging: true, finalUrlSuffix: "utm_source=google" });
    expect(adsAccountSettings([{ customer: {} }])).toEqual({ autoTagging: false, finalUrlSuffix: null });
  });
});
