import { afterEach, describe, expect, it, vi } from "vitest";
import { alertRecipients, buildAlert, parseEmailList, sendLeadAlert, type AlertLead } from "@/lib/alerts";

const client = { id: "c1", name: "Gateway Roofing", alertEmails: ["owner@gateway.com"] };
const lead: AlertLead = { id: "l1", type: "form", status: "new", name: "Jane <b>Doe</b>", email: "jane@example.com", phone: null, message: "Roof leak", formName: "Quote", pageUrl: null, channel: "google_ads", utmSource: "google", utmMedium: "cpc", utmCampaign: "brand", utmTerm: "roofer", landingPage: null, valueCents: 15000 };

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("lead alerts", () => {
  it("cleans email lists and merges the team list", () => {
    expect(parseEmailList("A@x.com, bad, b@y.com\nA@x.com")).toEqual(["a@x.com", "b@y.com"]);
    vi.stubEnv("ALERT_EMAILS", "team@silverbackweb.com");
    expect(alertRecipients(client)).toEqual(["team@silverbackweb.com", "owner@gateway.com"]);
  });

  it("builds an escaped email with the source and a link", () => {
    const m = buildAlert(client, lead, "https://app.test/");
    expect(m.subject).toContain("Gateway Roofing");
    expect(m.html).toContain("Jane &lt;b&gt;Doe&lt;/b&gt;");
    expect(m.text).toContain("https://app.test/c/c1/leads/l1");
    expect(m.text).toContain("$150");
    expect(m.replyTo).toBe("jane@example.com");
  });

  it("sends one email per person, and skips spam or a missing key", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendLeadAlert(client, lead, "https://app.test")).toBe(0); // no key
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("ALERT_EMAILS", "team@silverbackweb.com");
    expect(await sendLeadAlert(client, { ...lead, status: "spam" }, "https://app.test")).toBe(0);
    expect(await sendLeadAlert(client, lead, "https://app.test")).toBe(2);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.map((e: { to: string[] }) => e.to[0])).toEqual(["team@silverbackweb.com", "owner@gateway.com"]);
    fetchMock.mockImplementationOnce(async () => { throw new Error("down"); });
    expect(await sendLeadAlert(client, lead, "https://app.test")).toBe(0);
  });
});
