import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { makeTestDb } from "./pgdb";

const holder: { db: Awaited<ReturnType<typeof makeTestDb>> | null } = { db: null };
vi.mock("@/db", async () => {
  const schemaMod = await import("@/db/schema");
  return { schema: schemaMod, db: new Proxy({}, { get: (_t, p) => Reflect.get(holder.db!, p, holder.db) }) };
});

const VID = "22222222-2222-4222-8222-222222222222";
let site: typeof schema.sites.$inferSelect;

beforeAll(async () => {
  holder.db = await makeTestDb();
  const [c] = await holder.db.insert(schema.clients).values({ name: "Gateway Roofing", defaultFormValueCents: 15000 }).returning();
  [site] = await holder.db.insert(schema.sites).values({ clientId: c.id, domain: "gatewayroofingstl.com", siteKey: "gw7k2q", ingestToken: "secret-token" }).returning();
});

const beacon = (b: object, origin = "https://www.gatewayroofingstl.com") =>
  new Request("https://metrics.test/api/collect", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "text/plain", origin } });

describe("collect endpoint", () => {
  it("stores attribution arrivals, skips plain pageviews, and marks the site as seen", async () => {
    const { POST } = await import("@/app/api/collect/route");
    const touch = { ts: new Date().toISOString(), landing: "https://gatewayroofingstl.com/?gclid=G1&utm_source=google&utm_medium=cpc", gclid: "G1", utm_source: "google", utm_medium: "cpc" };
    expect((await POST(beacon({ k: "gw7k2q", type: "pageview", vid: VID, touch, ft: touch }))).status).toBe(204);
    expect((await POST(beacon({ k: "gw7k2q", type: "pageview", vid: VID }))).status).toBe(204);
    expect((await POST(beacon({ k: "gw7k2q", type: "field_found", vid: VID, data: { count: 1 } }))).status).toBe(204);
    // wrong origin is ignored
    await POST(beacon({ k: "gw7k2q", type: "tel_click", vid: VID }, "https://evil.example"));

    const db = holder.db!;
    const touches = await db.select().from(schema.touches);
    expect(touches).toHaveLength(1);
    expect(touches[0].channel).toBe("google_ads");
    const [v] = await db.select().from(schema.visitors).where(eq(schema.visitors.id, VID));
    expect(v.lastTouchId).toBe(touches[0].id);
    const events = await db.select().from(schema.events);
    expect(events.map((e) => e.type).sort()).toEqual(["field_found", "pageview"]);
    const [s] = await db.select().from(schema.sites);
    expect(s.lastSeenAt).toBeTruthy();
    expect(s.lastFieldSeenAt).toBeTruthy();
  });
});

describe("Elementor webhook", () => {
  const call = async (token: string, body: Record<string, string>) => {
    const { POST } = await import("@/app/api/ingest/elementor/[siteKey]/route");
    return POST(new Request(`https://metrics.test/api/ingest/elementor/gw7k2q?token=${token}`, {
      method: "POST", body: new URLSearchParams(body), headers: { "content-type": "application/x-www-form-urlencoded" },
    }), { params: Promise.resolve({ siteKey: "gw7k2q" }) });
  };

  it("rejects a bad token", async () => {
    expect((await call("nope", {})).status).toBe(401);
  });

  it("saves the lead with its source and the client's default value", async () => {
    const sb = JSON.stringify({ v: 1, vid: VID, ft: { referrer: "https://www.google.com/", landing: "https://gatewayroofingstl.com/" }, lt: { utm_source: "google", utm_medium: "cpc", utm_campaign: "21844", utm_term: "roof replacement", gclid: "G1", landing: "https://gatewayroofingstl.com/roof-replacement/" } });
    const res = await call("secret-token", {
      "form[name]": "Quote",
      "fields[name][id]": "name", "fields[name][type]": "text", "fields[name][title]": "Name", "fields[name][value]": "Jane Doe",
      "fields[email][id]": "email", "fields[email][type]": "email", "fields[email][title]": "Email", "fields[email][value]": "jane@example.com",
      "fields[sb_data][id]": "sb_data", "fields[sb_data][type]": "hidden", "fields[sb_data][value]": sb,
    });
    expect(res.status).toBe(200);
    const [lead] = await holder.db!.select().from(schema.leads);
    expect(lead).toMatchObject({ name: "Jane Doe", email: "jane@example.com", channel: "google_ads", firstChannel: "organic_search", utmTerm: "roof replacement", gclid: "G1", valueCents: 15000, status: "new", formName: "Quote" });
  });
});

describe("generic form webhook", () => {
  const post = async (body: string, type: string, qs = "") => {
    const { POST } = await import("@/app/api/ingest/form/[siteKey]/route");
    return POST(new Request(`https://metrics.test/api/ingest/form/gw7k2q?token=secret-token${qs}`, { method: "POST", body, headers: { "content-type": type } }),
      { params: Promise.resolve({ siteKey: "gw7k2q" }) });
  };

  it("takes nested JSON (Zapier/Gravity style) with sb_data and a form name", async () => {
    const sb = { v: 1, vid: VID, lt: { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "spring", landing: "https://gatewayroofingstl.com/" } };
    const res = await post(JSON.stringify({ fields: { first_name: "Sam", last_name: "Lee", email: "sam@example.com", phone: "314-555-0101", message: "Need a quote" }, sb_data: sb, page_url: "https://gatewayroofingstl.com/contact/" }), "application/json", "&form=Contact");
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const [lead] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, id));
    expect(lead).toMatchObject({ source: "webhook", name: "Sam Lee", email: "sam@example.com", phone: "314-555-0101", message: "Need a quote", formName: "Contact", utmCampaign: "spring", pageUrl: "https://gatewayroofingstl.com/contact/", status: "new", valueCents: 15000 });
  });

  it("takes a plain form post and rejects a bad body", async () => {
    const res = await post(new URLSearchParams({ Name: "Pat", Email: "pat@example.com" }).toString(), "application/x-www-form-urlencoded");
    const { id } = await res.json();
    const [lead] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, id));
    expect(lead).toMatchObject({ name: "Pat", email: "pat@example.com", channel: "direct" });
    expect((await post("{not json", "application/json")).status).toBe(400);
  });
});

describe("attribution fallbacks", () => {
  it("reads a slashed or HTML-encoded sb_data value", async () => {
    const { parseSbData } = await import("@/lib/attribution");
    const json = JSON.stringify({ v: 1, vid: VID, lt: { utm_source: "x" } });
    expect(parseSbData(json.replace(/"/g, '\\"'))?.lt?.utm_source).toBe("x");
    expect(parseSbData(json.replace(/"/g, "&quot;"))?.vid).toBe(VID);
    expect(parseSbData("")).toBeNull();
  });

  it("uses the snippet's form_submit copy when the webhook has no sb_data", async () => {
    const VID2 = "33333333-3333-4333-8333-333333333333";
    const { POST } = await import("@/app/api/collect/route");
    const touch = { ts: new Date().toISOString(), landing: "https://gatewayroofingstl.com/?utm_source=silverback&utm_medium=test&utm_campaign=setup-check", utm_source: "silverback", utm_medium: "test", utm_campaign: "setup-check" };
    await POST(beacon({ k: "gw7k2q", type: "pageview", vid: VID2, touch, ft: touch }));
    await POST(beacon({ k: "gw7k2q", type: "form_submit", vid: VID2, data: { fields: { "form_fields[name]": "Kim", "form_fields[email]": "Kim@Example.com" } } }));

    const { POST: hook } = await import("@/app/api/ingest/elementor/[siteKey]/route");
    const res = await hook(new Request("https://metrics.test/api/ingest/elementor/gw7k2q?token=secret-token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        "form[name]": "New Form",
        "fields[name][id]": "name", "fields[name][type]": "text", "fields[name][title]": "Name", "fields[name][value]": "Kim",
        "fields[email][id]": "email", "fields[email][type]": "email", "fields[email][title]": "Email", "fields[email][value]": "kim@example.com",
      }),
    }), { params: Promise.resolve({ siteKey: "gw7k2q" }) });
    const { id } = await res.json();
    const [lead] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, id));
    expect(lead).toMatchObject({ visitorId: VID2, channel: "other_campaign", utmSource: "silverback", utmCampaign: "setup-check", status: "new" });
  });
});

describe("Jotform webhook", () => {
  const post = async (fd: FormData) => {
    const { POST } = await import("@/app/api/ingest/form/[siteKey]/route");
    // Build the request the way Jotform sends it: multipart/form-data.
    const req = new Request("https://metrics.test/api/ingest/form/gw7k2q?token=secret-token", { method: "POST", body: fd });
    return POST(req, { params: Promise.resolve({ siteKey: "gw7k2q" }) });
  };
  const raw = (extra: object) => JSON.stringify({
    slug: "submit/260186587514060", q3_name: { first: "Ann", last: "Lee" }, q4_email: "ann@example.com",
    q5_phoneNumber: { full: "(314) 555-0100" }, q8_address: { addr_line1: "1 Main St", city: "Wentzville", state: "MO", postal: "63385" },
    q6_typeA: "Finish our basement with a bar", ...extra,
  });

  it("reads Jotform answers and its own UTM fields", async () => {
    const fd = new FormData();
    fd.set("formID", "260186587514060"); fd.set("formTitle", "Contact Us"); fd.set("submissionID", "1");
    fd.set("rawRequest", raw({ q9_utm_source: "google", q10_utm_medium: "cpc", q11_utm_campaign: "basements", q14_gclid: "GJ1", q15_landing_page: "https://basementsandbars.com/?gclid=GJ1" }));
    const res = await post(fd);
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const [lead] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, id));
    expect(lead).toMatchObject({ name: "Ann Lee", email: "ann@example.com", phone: "(314) 555-0100", message: "Finish our basement with a bar",
      formName: "Contact Us", utmSource: "google", gclid: "GJ1", channel: "google_ads", visitorId: null, status: "new" });
  });

  it("uses the visitor ID the snippet passed in for full attribution", async () => {
    const fd = new FormData();
    fd.set("formTitle", "Contact Us");
    fd.set("rawRequest", raw({ q17_sb_vid: VID }));
    const { id } = await (await post(fd)).json();
    const [lead] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, id));
    expect(lead).toMatchObject({ visitorId: VID, channel: "google_ads", gclid: "G1" });
  });
});

describe("GoHighLevel webhook", () => {
  const post = async (body: object) => {
    const { POST } = await import("@/app/api/ingest/form/[siteKey]/route");
    const req = new Request("https://metrics.test/api/ingest/form/gw7k2q?token=secret-token", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    return POST(req, { params: Promise.resolve({ siteKey: "gw7k2q" }) });
  };
  // The shape GHL's standard workflow Webhook action posts for a "Form Submitted" trigger.
  const ghl = (extra: object = {}, contactExtra: object = {}) => ({
    contact_id: "c123", first_name: "Dana", last_name: "Hardy", full_name: "Dana Hardy", email: "dana@example.com", phone: "+13145550199",
    tags: "website lead", country: "US", timezone: "America/Chicago", date_created: "2026-12-12T17:00:00.000Z", contact_source: "Contact Us",
    full_address: "", contact_type: "lead", "Project Details": "Need a structural inspection", "Property Type": "Residential",
    location: { name: "Hardy Engineers", address: "1 Oak St", city: "St. Louis", state: "MO", id: "loc1" },
    workflow: { id: "wf1", name: "All forms to Silverback Metrics" }, triggerData: {}, customData: {},
    contact: {
      attributionSource: { sessionSource: "Paid Search", url: "https://hardyengineers.test/contact?gclid=GHL1&utm_source=google&utm_medium=cpc", utmSource: "google", utmMedium: "cpc", gclid: "GHL1" },
      lastAttributionSource: { sessionSource: "Paid Search", url: "https://hardyengineers.test/contact?gclid=GHL1&utm_source=google&utm_medium=cpc", utmSource: "google", utmMedium: "cpc", gclid: "GHL1" },
      ...contactExtra,
    },
    ...extra,
  });

  it("reads the contact, its answers and GHL's own attribution", async () => {
    const res = await post(ghl());
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const [lead] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, id));
    expect(lead).toMatchObject({ name: "Dana Hardy", email: "dana@example.com", phone: "+13145550199", message: "Need a structural inspection",
      formName: "GoHighLevel form (/contact)", pageUrl: "https://hardyengineers.test/contact?gclid=GHL1&utm_source=google&utm_medium=cpc",
      channel: "google_ads", gclid: "GHL1", visitorId: null, status: "new" });
    const labels = ((lead.raw as { fields: { label: string }[] }).fields).map((f) => f.label);
    expect(labels).toContain("Property Type");
    expect(labels).not.toContain("contact_id");
    expect(labels).not.toContain("name"); // the location's name must not leak in as the lead's name
  });

  it("prefers the visitor ID the snippet passed into the iframe", async () => {
    const { id } = await (await post(ghl({ sb_vid: VID }, { attributionSource: {}, lastAttributionSource: { url: "https://hardyengineers.test/contact", sessionSource: "Direct traffic" } }))).json();
    const [lead] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, id));
    expect(lead).toMatchObject({ visitorId: VID, channel: "google_ads", gclid: "G1" });
  });

  it("finds sb_vid by a looser field name and from Custom Data", async () => {
    const { parseGoHighLevel } = await import("@/lib/gohighlevel");
    expect(parseGoHighLevel(ghl({ "SB VID": VID })).fields.sb_vid).toBe(VID);
    expect(parseGoHighLevel(ghl({ customData: { sb_vid: VID, form: "Free Quote" } }))).toMatchObject({ fields: { sb_vid: VID }, formName: "Free Quote" });
  });

  it("labels a calendar booking by its calendar", async () => {
    const { parseGoHighLevel } = await import("@/lib/gohighlevel");
    const out = parseGoHighLevel(ghl({ calendar: { calendarName: "Book a call with Mike", startTime: "2027-01-05T15:00:00", selectedTimezone: "America/Chicago", notes: "Talk about SEO" } }));
    expect(out.formName).toBe("Booking: Book a call with Mike");
    expect(out.fields).toMatchObject({ appointment: "2027-01-05T15:00:00 America/Chicago" });
  });

  it("does not mistake other JSON posts for GoHighLevel", async () => {
    const { isGoHighLevel } = await import("@/lib/gohighlevel");
    expect(isGoHighLevel({ name: "A", email: "a@b.co", sb_data: "{}" })).toBe(false);
    expect(isGoHighLevel(ghl())).toBe(true);
  });
});

describe("phone clicks", () => {
  it("counts a visitor's taps once a day, by their latest source", async () => {
    const { POST } = await import("@/app/api/collect/route");
    await POST(beacon({ k: "gw7k2q", type: "tel_click", vid: VID, data: { number: "3145550100" } }));
    await POST(beacon({ k: "gw7k2q", type: "tel_click", vid: VID, data: { number: "3145550100" } }));
    const { phoneClicksInMonth } = await import("@/lib/queries");
    const { currentMonth } = await import("@/lib/reports");
    const rows = await phoneClicksInMonth(site.clientId, currentMonth("America/Chicago"), "America/Chicago");
    expect(rows).toEqual([{ channel: "google_ads", clicks: 1 }]);
  });
});

describe("Google Ads lead form webhook", () => {
  const post = async (body: object, qs = "") => {
    const { POST } = await import("@/app/api/ingest/google-ads-lead/[siteKey]/route");
    return POST(new Request(`https://metrics.test/api/ingest/google-ads-lead/gw7k2q${qs}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      { params: Promise.resolve({ siteKey: "gw7k2q" }) });
  };
  const lead = (extra: object = {}) => ({
    lead_id: "LEAD-123", api_version: "1.0", form_id: 987654321, campaign_id: 555, adgroup_id: 0, creative_id: 0,
    gcl_id: "GADS1", google_key: "secret-token", lead_submit_time: "2026-12-03T15:00:00Z",
    user_column_data: [
      { column_name: "Full Name", string_value: "Pat Smith", column_id: "FULL_NAME" },
      { column_name: "User Email", string_value: "pat@example.com", column_id: "EMAIL" },
      { column_name: "User Phone", string_value: "+13145550123", column_id: "PHONE_NUMBER" },
      { string_value: "63385", column_id: "POSTAL_CODE" },
      { column_name: "What do you need help with?", string_value: "Panel upgrade", column_id: "SERVICE" },
    ],
    ...extra,
  });

  it("rejects a wrong key", async () => {
    expect((await post(lead({ google_key: "nope" }))).status).toBe(401);
  });

  it("saves the lead on Google Ads with the campaign, and ignores a repeat delivery", async () => {
    await holder.db!.insert(schema.adsDaily).values({ clientId: site.clientId, day: "2026-12-01", campaignId: "555", campaignName: "Electrical - Search" });
    const res = await post(lead());
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const [l] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, id));
    expect(l).toMatchObject({ type: "form", source: "google_ads_lead_form", channel: "google_ads", status: "new", name: "Pat Smith", email: "pat@example.com",
      phone: "+13145550123", gclid: "GADS1", adsCampaignId: "555", adsCampaignName: "Electrical - Search", externalId: "LEAD-123", valueCents: 15000,
      message: "Zip code: 63385\nWhat do you need help with?: Panel upgrade", formName: "Google Ads lead" });
    expect(l.createdAt.toISOString()).toBe("2026-12-03T15:00:00.000Z");
    expect((l.raw as { formId: string; adGroupId: string | null }).formId).toBe("987654321");
    expect((l.raw as { adGroupId: string | null }).adGroupId).toBeNull();

    const again = await (await post(lead())).json();
    expect(again).toMatchObject({ ok: true, duplicate: true });
  });

  it("saves Google's test data as a spam test lead each time, accepting the URL token when the key is Google's sample", async () => {
    const test = lead({ lead_id: "SAMPLE", google_key: "testkey", is_test: true, campaign_id: 123456 });
    const a = await (await post(test, "?token=secret-token")).json();
    const b = await (await post(test, "?token=secret-token")).json();
    expect(a.id).toBeTruthy(); expect(b.id).toBeTruthy(); expect(a.id).not.toBe(b.id);
    const [l] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, a.id));
    expect(l).toMatchObject({ status: "spam", spamReasons: ["Google Ads test lead"], valueCents: null, adsCampaignName: "Campaign 123456" });
  });

  it("reads first and last name and a capitalized Google_key", async () => {
    const { google_key: _k, ...rest } = lead({ lead_id: "LEAD-456", user_column_data: [
      { string_value: "Ann", column_id: "FIRST_NAME" }, { string_value: "Lee", column_id: "LAST_NAME" }, { string_value: "ann@x.com", column_id: "EMAIL" },
    ] });
    const res = await post({ ...rest, Google_key: "secret-token" });
    expect(res.status).toBe(200);
    const [l] = await holder.db!.select().from(schema.leads).where(eq(schema.leads.id, (await res.json()).id));
    expect(l).toMatchObject({ name: "Ann Lee", email: "ann@x.com", message: null });
  });
});
