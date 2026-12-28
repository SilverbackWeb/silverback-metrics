import { describe, expect, it } from "vitest";
import { filterLeads, listFilters, listQuery, neighbours } from "../src/lib/lead-list";

const L = (id: string, day: number, status = "new") => ({ id, createdAt: new Date(Date.UTC(2026, 11, day)), channel: "google_ads", type: "form", status, raw: null, name: id });
const list = [L("e", 5), L("d", 4, "spam"), L("c", 3), L("b", 2), L("a", 1)];

describe("lead list", () => {
  it("keeps the period and the filters, drops junk", () => {
    expect(listQuery({ r: "90d", status: "real", q: "  ", foo: "x" })).toBe("r=90d&status=real");
    expect(listQuery({ m: "2026-13", ch: "seo" })).toBe("ch=seo");
    expect(listFilters({ status: ["spam", "won"] })).toEqual({ status: "spam" });
  });
  it("filters like the Leads tab", () => {
    expect(filterLeads(list, { status: "real" }).map((l) => l.id)).toEqual(["e", "c", "b", "a"]);
  });
  it("finds the neighbours of a lead in the list", () => {
    const n = neighbours(list, list[2]);
    expect([n.prev?.id, n.next?.id, n.position, n.total]).toEqual(["d", "b", 3, 5]);
    expect(neighbours(list, list[0]).prev).toBeNull();
  });
  it("still goes on down the list when the lead just dropped out of it", () => {
    const real = filterLeads(list, { status: "real" });
    const n = neighbours(real, L("d", 4, "spam"));
    expect([n.prev?.id, n.next?.id, n.position]).toEqual(["e", "c", null]);
    expect(neighbours(real, L("z", 9)).next?.id).toBe("e");
  });
});
