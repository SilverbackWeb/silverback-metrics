import { describe, expect, it } from "vitest";
import { parseCsv, parseSheetDate, sheetRowsToLeads, formNameFromFile } from "@/lib/sheet-import";
import { classify } from "@/lib/attribution";

const H = "Lead ID,Received At,Client,Form Name,First Name,Last Name,Email,Phone,Street Address,City,State,ZIP Code,Message,Lead Source,Lead Channel,First Source,First Medium,First Campaign,First Keyword,First Content,First Landing Page,First Referrer,First Touch Date,Last Source,Last Medium,Last Campaign,Last Keyword,Last Content,Last Landing Page,Last Referrer,Last Touch Date,Campaign ID,Ad Group ID,Creative ID,Match Type,Device,Network,GCLID,GBRAID,WBRAID,Form Page,Status,Notes,Raw Payload";
const row = (o: Record<string, string>) => H.split(",").map((k) => `"${(o[k] ?? "").replace(/"/g, '""')}"`).join(",");

describe("sheet import", () => {
  it("parses quoted CSV with commas, quotes and newlines", () => {
    expect(parseCsv('a,b\r\n"x, y","he said ""hi""\nbye"\n')).toEqual([["a", "b"], ["x, y", 'he said "hi"\nbye']]);
  });

  it("reads sheet dates in the client's time zone", () => {
    expect(parseSheetDate("12/1/2026 10:46 AM", "America/Chicago")?.toISOString()).toBe("2026-12-01T16:46:00.000Z");
    expect(parseSheetDate("6/18/2026 12:05 PM", "America/Chicago")?.toISOString()).toBe("2026-06-18T17:05:00.000Z");
  });

  it("old gmb links count as Business Profile", () => {
    expect(classify({ utm_source: "google", utm_medium: "organic", utm_campaign: "gmb" })).toBe("gbp");
  });

  it("carries over UTMs, gclid, referrer and dates; falls back to the sheet's channel", () => {
    const csv = [H,
      row({ "Lead ID": "A1", "Received At": "11/30/2026 8:13 AM", "First Name": "Jake", "Last Name": "C", Email: "j@x.com", Message: "Roof leak", "Street Address": "45 Elk", "ZIP Code": "63025",
        "First Landing Page": "https://utzroof.com/?utm_source=google&utm_medium=organic&utm_campaign=gmb", "Last Landing Page": "https://utzroof.com/?utm_source=google&utm_medium=organic&utm_campaign=gmb",
        "Last Referrer": "https://utzroof.com/?utm_source=google&utm_medium=organic&utm_campaign=gmb", "Last Touch Date": "11/30/2026 8:02 AM", "Form Page": "https://utzroof.com/contact-us/", Status: "New", "Raw Payload": '{"big":"json"}' }),
      row({ "Lead ID": "A2", "Received At": "11/6/2026 10:45 AM", "First Name": "Ann",
        "First Landing Page": "https://utzroof.com/contact-us/?utm_source=google&utm_medium=cpc&utm_term=roofers&gclid=G1", "First Referrer": "https://www.google.com/",
        "Last Landing Page": "https://utzroof.com/washington/", "Last Referrer": "https://www.google.com/", GCLID: "G1" }),
      row({ "Lead ID": "A3", "Received At": "6/17/2026 2:30 PM", "Lead Channel": "Organic Search", "First Name": "Old", Notes: "Imported from JotForm" }),
      row({ "Lead ID": "", "Received At": "" , "First Name": "x"}),
    ].join("\n");
    const { leads, skipped } = sheetRowsToLeads(parseCsv(csv), "America/Chicago");
    expect(skipped).toBe(1);
    const [a, b, c] = leads;
    expect(a).toMatchObject({ externalId: "A1", channel: "gbp", firstChannel: "gbp", utmCampaign: "gmb", name: "Jake C", pageUrl: "https://utzroof.com/contact-us/" });
    expect(a.referrer).toBeUndefined();
    expect(a.lastTouch?.ts).toBe("2026-11-30T14:02:00.000Z");
    expect(a.message).toContain("Address: 45 Elk, 63025");
    expect(a.raw["Raw Payload"]).toBeUndefined();
    expect(b).toMatchObject({ channel: "google_ads", firstChannel: "google_ads", utmTerm: undefined, gclid: "G1", referrer: "https://www.google.com/" });
    expect(b.firstTouch?.utm_term).toBe("roofers");
    expect(c).toMatchObject({ channel: "organic_search", firstChannel: null });
  });

  it("refuses a file without the lead columns", () => {
    expect(sheetRowsToLeads(parseCsv("Name,Email\nx,y"), "America/Chicago").missing).toEqual(["Lead ID", "Received At"]);
  });
});

describe("Jotform export", () => {
  const csv = [
    "Last Update Date,Submission Date,Name - First Name,Name - Last Name,Phone Number,Email,Address - Street Address,Address - Postal / Zip Code,Tell us about your project.,utm_source,utm_medium,gclid,landing_page,referrer,Submission ID",
    ',11/26/2026 15:29:11,Erin,Watkins,(314) 737-1047,erin@example.com,402 Avalon Chase Dr,63026,"Finish the other half.",,,Cj0KCQ,,,111',
    ',11/30/2026 0:08:02,Jen,Pitch,(949) 755-7782,jen@vendor.com,-,92618,"We built an AI agent for you. Unsubscribe: x",,,,https://site.com/contact-us/,,222',
    ',5/21/2026 15:44:08,Michael,Satterfield,(636) 317-0814,mike@silverbackweb.com,,63304,TEST,gorilla,banana,,https://site.com/contact-us/,,333',
    ',,No,Date,,x@example.com,,,,,,,,,444',
  ].join("\n");

  it("reads Jotform rows: gclid as Google Ads, pitches and Silverback tests as spam", () => {
    const { leads, skipped, missing } = sheetRowsToLeads(parseCsv(csv), "America/Chicago");
    expect(missing).toEqual([]);
    expect(skipped).toBe(1);
    expect(leads.map((l) => [l.externalId, l.status, l.channel])).toEqual([
      ["jotform:111", "new", "google_ads"],
      ["jotform:222", "spam", "direct"],
      ["jotform:333", "spam", "other_campaign"],
    ]);
    expect(leads[0]).toMatchObject({ name: "Erin Watkins", phone: "(314) 737-1047", message: "Finish the other half.\n\nAddress: 402 Avalon Chase Dr, 63026", gclid: "Cj0KCQ" });
    expect(leads[0].createdAt.toISOString()).toBe("2026-11-26T21:29:11.000Z");
  });
});

describe("Jotform Tables download (no Submission ID, unlabeled fields)", () => {
  const csv = [
    '\uFEFF"Submission Date","Type a question",E-mail,"Phone Number","No Label","No Label","Which Service Do You Need","No Label",utm_source,gclid,landing_page,sb_vid,referrer',
    '"Dec 28, 2026",Ann Lee,ann@example.com,"(314) 555-0100","12 Main St",63304,"AC Services","AC not cooling",google,Cj0K,https://site.com/,abc,',
    '"Nov 24, 2026","Reddit Promotion",casey@x.site,"(800) 581-1766","100 SE 2nd St",33101,,"Hi there, using Reddit I generate ROI",,,,,',
    '"Oct 3, 2026",Jeff K,jeff@att.net,"(314) 724-4302","816 Dumont Pl",63125,,"I am inquiring about a position with your company",,,,,',
  ].join("\n");

  it("reads the name, address, message and a stable ID", () => {
    const a = sheetRowsToLeads(parseCsv(csv), "America/Chicago", "Short Form");
    const b = sheetRowsToLeads(parseCsv(csv), "America/Chicago");
    expect(a.missing).toEqual([]);
    expect(a.leads.map((l) => l.status)).toEqual(["new", "spam", "spam"]);
    expect(a.leads[0]).toMatchObject({
      name: "Ann Lee", email: "ann@example.com", phone: "(314) 555-0100", channel: "google_ads", formName: "Short Form",
      message: "Which Service Do You Need: AC Services\n\nAC not cooling\n\nAddress: 12 Main St, 63304",
    });
    expect(a.leads[0].createdAt.toISOString()).toBe("2026-12-28T18:00:00.000Z");
    expect(a.leads[0].externalId).toMatch(/^jotform:/);
    expect(a.leads.map((l) => l.externalId)).toEqual(b.leads.map((l) => l.externalId));
    expect(a.leads[2].spamReasons).toContain("job application");
  });

  it("names the form after the downloaded file", () => {
    expect(formNameFromFile("Arch_Air_Services_Short_Form2026-12-28_13_35_47.csv")).toBe("Arch Air Services Short Form");
  });
});
