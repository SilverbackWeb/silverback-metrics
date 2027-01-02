import { describe, expect, it } from "vitest";
import { periodBuckets, periodQuery, resolvePeriod } from "@/lib/period";

const tz = "America/Chicago";
const now = new Date("2026-12-28T18:00:00Z"); // Dec 28, 12pm in Chicago
const local = (d: Date) => d.toLocaleString("en-US", { timeZone: tz, dateStyle: "short", timeStyle: "short" });

describe("resolvePeriod", () => {
  it("defaults to the current month and never goes past it", () => {
    const p = resolvePeriod({}, tz, { now });
    expect(p.kind).toBe("month");
    expect(p.ym).toBe("2026-12");
    expect(resolvePeriod({ m: "2027-01" }, tz, { now }).ym).toBe("2026-12");
    const oct = resolvePeriod({ m: "2026-10" }, tz, { now });
    expect(oct.query).toBe("m=2026-10");
    expect(local(oct.start)).toBe("10/1/26, 12:00 AM");
    expect(local(oct.end)).toBe("11/1/26, 12:00 AM");
    expect(oct.vs).toBe("September");
  });
  it("last 90 days runs through today, compared with the 90 days before", () => {
    const p = resolvePeriod({ r: "90d" }, tz, { now });
    if (p.kind !== "range") throw new Error("range expected");
    expect(local(p.start)).toBe("9/30/26, 12:00 AM");
    expect(local(p.end)).toBe("12/29/26, 12:00 AM");
    expect(local(p.prevStart)).toBe("7/2/26, 12:00 AM");
    expect(p.prevEnd).toEqual(p.start);
    expect(p.dates).toBe("Sep 30 – Dec 28, 2026");
    expect(p.query).toBe("r=90d");
  });
  it("this year, last 3 months and last year", () => {
    const ytd = resolvePeriod({ r: "ytd" }, tz, { now });
    expect(local(ytd.start)).toBe("1/1/26, 12:00 AM");
    expect(local(ytd.prevEnd)).toBe("12/29/25, 12:00 AM");
    const m3 = resolvePeriod({ r: "3m" }, tz, { now });
    expect(local(m3.start)).toBe("10/1/26, 12:00 AM");
    const ly = resolvePeriod({ r: "ly" }, tz, { now });
    if (ly.kind !== "range") throw new Error("range expected");
    expect(ly.label).toBe("Last year (2025)");
    expect(local(ly.end)).toBe("1/1/26, 12:00 AM");
    expect(ly.dates).toBe("Jan 1 – Dec 31, 2025");
  });
  it("month-only pages show the current month for a range but keep the range in the links", () => {
    const p = resolvePeriod({ r: "6m" }, tz, { now, allowRange: false });
    expect(p.kind).toBe("month");
    expect(p.ym).toBe("2026-12");
    expect(p.query).toBe("r=6m");
  });
  it("ignores unknown values", () => {
    expect(resolvePeriod({ r: "5y", m: "nope" }, tz, { now }).kind).toBe("month");
    expect(periodQuery({ r: "5y" })).toBeUndefined();
    expect(periodQuery({ m: "2026-13" })).toBeUndefined();
    expect(periodQuery({ m: "2026-10" })).toBe("m=2026-10");
  });
});

describe("periodBuckets", () => {
  it("weeks for 30 days, months for longer", () => {
    const w = periodBuckets(resolvePeriod({ r: "30d" }, tz, { now }), tz);
    expect(w.unit).toBe("week");
    expect(w.buckets.map((b) => b.label)).toEqual(["Nov 29–Dec 5", "Dec 6–12", "Dec 13–19", "Dec 20–26", "Dec 27–28"]);
    const m = periodBuckets(resolvePeriod({ r: "ytd" }, tz, { now }), tz);
    expect(m.unit).toBe("month");
    expect(m.buckets).toHaveLength(12);
    expect(m.buckets[0].label).toBe("Jan");
    expect(periodBuckets(resolvePeriod({ r: "90d" }, tz, { now }), tz).buckets.map((b) => b.label)).toEqual(["Sep", "Oct", "Nov", "Dec"]);
  });
});
