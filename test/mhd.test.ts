// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const code = fs.readFileSync(path.resolve(__dirname, "../public/mhd.js"), "utf8");
const FORM = `<div id="panel"><label for="fn">First Name</label><input id="fn" name="ucTicketForm$ctlFirstname">
  <label for="em">Email</label><input id="em" type="email" name="ucTicketForm$ctlEmail">
  <label for="ty">Request Type</label><select id="ty" name="ucTicketForm$ddlTicketType"><option value="1">1. Residential</option></select>
  <input type="hidden" name="__VIEWSTATE" value="x">
  <a id="ucTicketForm_cmdAdd" href="#">Submit</a></div>`;

function run(origin = "https://liftritemudjacking.com") {
  delete (window as any).__sbMhd;
  const s = document.createElement("script");
  s.setAttribute("data-origin", origin);
  Object.defineProperty(s, "src", { value: "https://metrics.example.com/mhd.js" });
  Object.defineProperty(document, "currentScript", { value: s, configurable: true });
  new Function(code)();
}

describe("mhd.js (inside the mHelpDesk iframe)", () => {
  let posts: { msg: any; origin: string }[];
  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = FORM;
    posts = [];
    const parent = { postMessage: vi.fn((msg: any, origin: string) => posts.push({ msg, origin })) };
    Object.defineProperty(window, "parent", { value: parent, configurable: true });
  });

  it("does nothing without a data-origin", () => {
    run("");
    expect(posts).toHaveLength(0);
  });
  // One load per test file: each load adds document listeners that a later test can't remove.
  it("says ready on load, then posts the answers only once the form is replaced by the confirmation", async () => {
    run();
    expect(posts.map((p) => p.msg.type)).toEqual(["ready", "ready"]);
    expect(posts.map((p) => p.origin)).toEqual(["https://liftritemudjacking.com", "https://www.liftritemudjacking.com"]);
    posts = [];
    (document.querySelector("#fn") as HTMLInputElement).value = "Pat";
    (document.querySelector("#em") as HTMLInputElement).value = "pat@example.com";
    document.getElementById("ucTicketForm_cmdAdd")!.click();
    expect(posts).toHaveLength(0); // not yet: the request may still fail validation
    document.getElementById("panel")!.innerHTML = "<p>Thank you, your request was received.</p>";
    await new Promise((r) => setTimeout(r, 500));
    expect(posts).toHaveLength(2);
    const m = posts[0].msg;
    expect(m).toMatchObject({ source: "sb-mhd", type: "submit", event: "mhelpdesk_form_submit" });
    expect(m.fields).toEqual([
      { id: "ctlFirstname", label: "First Name", type: "text", value: "Pat" },
      { id: "ctlEmail", label: "Email", type: "email", value: "pat@example.com" },
      { id: "ddlTicketType", label: "Request Type", type: "select", value: "1. Residential" },
    ]);
    // mHelpDesk may re-run the script after the postback: it isn't sent twice.
    (window as any).__sbMhd.check();
    new Function(code)();
    expect(posts).toHaveLength(2);
  });
});
