// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const code = fs.readFileSync(path.resolve(__dirname, "../public/t.js"), "utf8");

function runSnippet(url: string, referrer = "", src = "https://metrics.example.com/t.js", attr = true) {
  delete (window as any).__sbmLoaded;
  window.history.replaceState(null, "", url);
  Object.defineProperty(document, "referrer", { value: referrer, configurable: true });
  const s = document.createElement("script");
  if (attr) s.setAttribute("data-site", "KEY123");
  Object.defineProperty(s, "src", { value: src });
  Object.defineProperty(document, "currentScript", { value: s, configurable: true });
  new Function(code)();
}

describe("t.js", () => {
  let beacons: any[];
  beforeEach(() => {
    localStorage.clear();
    document.cookie.split(";").forEach((c) => (document.cookie = c.split("=")[0] + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/"));
    document.body.innerHTML = `<form id="f"><input name="form_fields[name]" value="Jane"><input type="hidden" name="form_fields[sb_data]"><input type="hidden" name="form_fields[utm_source]"></form>`;
    beacons = [];
    (navigator as any).sendBeacon = vi.fn((_u: string, blob: Blob) => { beacons.push(blob); return true; });
  });

  it("captures UTMs, fills sb_data, keeps first touch and last non-direct touch", async () => {
    runSnippet("/?utm_source=google&utm_medium=gbp&utm_campaign=gbp-listing", "https://www.google.com/");
    const field = document.querySelector<HTMLInputElement>('input[name="form_fields[sb_data]"]')!;
    const d1 = JSON.parse(field.value);
    expect(d1.ft.utm_campaign).toBe("gbp-listing");
    expect(d1.lt.utm_campaign).toBe("gbp-listing");
    expect(document.querySelector<HTMLInputElement>('input[name="form_fields[utm_source]"]')!.value).toBe("google");

    // Second visit via an ad
    runSnippet("/services/?gclid=ABC", "https://www.google.com/");
    const d2 = JSON.parse(field.value);
    expect(d2.vid).toBe(d1.vid);
    expect(d2.ft.utm_campaign).toBe("gbp-listing");
    expect(d2.lt.gclid).toBe("ABC");

    // Third visit, direct: last touch stays the ad
    runSnippet("/about/", "");
    const d3 = JSON.parse(field.value);
    expect(d3.lt.gclid).toBe("ABC");

    const sent = await Promise.all(beacons.map((b) => new Promise<string>((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result as string); fr.readAsText(b); })));
    const types = sent.map((t) => JSON.parse(t).type);
    expect(types).toContain("pageview");
    expect(types).toContain("field_found");
  });

  it("reads the site key from ?site= when data-site is missing (Tag Manager installs)", () => {
    runSnippet("/?utm_source=test&utm_medium=test", "", "https://metrics.example.com/t.js?site=KEY9", false);
    const field = document.querySelector<HTMLInputElement>('input[name="form_fields[sb_data]"]')!;
    expect(JSON.parse(field.value).lt.utm_source).toBe("test");
  });

  it("relays an mHelpDesk iframe submission as an embed_lead beacon, once", async () => {
    runSnippet("/book-now/");
    beacons.length = 0;
    const fields = [{ id: "ctlEmail", label: "Email", type: "email", value: "pat@example.com" }];
    const fire = (origin: string, data: object) => window.dispatchEvent(new MessageEvent("message", { origin, data }));
    fire("https://secure1.mhelpdesk.com", { source: "sb-mhd", type: "ready" });
    fire("https://secure1.mhelpdesk.com", { source: "sb-mhd", type: "submit", id: "sub-1234-abcd", fields });
    fire("https://secure1.mhelpdesk.com", { source: "sb-mhd", type: "submit", id: "sub-1234-abcd", fields });
    fire("https://evil.example", { source: "sb-mhd", type: "submit", id: "sub-9999-abcd", fields });
    fire("https://secure1.mhelpdesk.com", { event: "mhelpdesk_form_submit" }); // the old analytics code fired this on every load
    const sent = await Promise.all(beacons.map((b) => new Promise<string>((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result as string); fr.readAsText(b); })));
    const parsed = sent.map((t) => JSON.parse(t));
    // Earlier tests in this file loaded the snippet too (each adds a listener), so compare per load.
    const loads = parsed.filter((p) => p.type === "field_found").length;
    const leads = parsed.filter((p) => p.type === "embed_lead");
    expect(leads).toHaveLength(loads);
    expect(leads.every((p) => JSON.stringify(p.data) === JSON.stringify({ provider: "mhelpdesk", id: "sub-1234-abcd", fields }))).toBe(true);
  });
});
