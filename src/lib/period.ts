/**
 * The date period a dashboard page shows. It is one setting for the whole client dashboard: the tab links
 * carry it (?m=YYYY-MM for one month, ?r=KEY for a range), so switching tabs keeps it.
 * The Monthly report only works month by month: it shows the current month for a range.
 */
import { currentMonth, monthLabel, shiftMonth, zonedMidnight } from "./reports";

export const RANGES = [
  { key: "30d", label: "Last 30 days" },
  { key: "60d", label: "Last 60 days" },
  { key: "90d", label: "Last 90 days" },
  { key: "3m", label: "Last 3 months" },
  { key: "6m", label: "Last 6 months" },
  { key: "12m", label: "Last 12 months" },
  { key: "ytd", label: "This year" },
  { key: "ly", label: "Last year" },
] as const;
export type RangeKey = (typeof RANGES)[number]["key"];

type Base = {
  /** The month that month-by-month panels use: the chosen month, or the current month for a range. */
  ym: string;
  start: Date; end: Date; prevStart: Date; prevEnd: Date;
  /** "December 2026" or "Last 90 days". */
  label: string;
  /** How comparisons name the earlier period: "November", "the 90 days before". */
  vs: string;
  /** Query string that keeps this period, without "?". */
  query: string;
};
export type Period =
  | (Base & { kind: "month"; prev: string; next: string | null })
  | (Base & { kind: "range"; key: RangeKey; /** "Sep 30 – Dec 28, 2026" */ dates: string });

/** Today's date in the client's time zone. */
export function localToday(tz: string, now = new Date()) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return { y: g("year"), m: g("month") - 1, d: g("day") };
}

const monthStart = (ym: string, tz: string) => { const [y, m] = ym.split("-").map(Number); return zonedMidnight(y, m - 1, 1, tz); };

export function resolvePeriod(sp: { m?: string; r?: string }, tz: string, opts: { allowRange?: boolean; now?: Date } = {}): Period {
  const now = opts.now ?? new Date();
  const cur = currentMonth(tz, now);
  const range = RANGES.find((x) => x.key === sp.r);
  if (range && opts.allowRange !== false) return rangePeriod(range.key, range.label, tz, now);
  const ym = sp.m && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.m) && sp.m <= cur ? sp.m : cur;
  const prev = shiftMonth(ym, -1);
  return {
    kind: "month", ym, prev, next: ym < cur ? shiftMonth(ym, 1) : null,
    start: monthStart(ym, tz), end: monthStart(shiftMonth(ym, 1), tz), prevStart: monthStart(prev, tz), prevEnd: monthStart(ym, tz),
    label: monthLabel(ym), vs: monthLabel(prev).split(" ")[0],
    // A range picked on another tab stays in the tab links when this page can't show it.
    query: range ? `r=${range.key}` : `m=${ym}`,
  };
}

function rangePeriod(key: RangeKey, label: string, tz: string, now: Date): Period {
  const t = localToday(tz, now);
  const end = zonedMidnight(t.y, t.m, t.d + 1, tz); // through the end of today
  let start: Date, prevStart: Date, prevEnd: Date, vs: string, last = end;
  const days = /^(\d+)d$/.exec(key), months = /^(\d+)m$/.exec(key);
  if (days) {
    const n = Number(days[1]);
    start = zonedMidnight(t.y, t.m, t.d - n + 1, tz);
    prevStart = zonedMidnight(t.y, t.m, t.d - 2 * n + 1, tz); prevEnd = start;
    vs = `the ${n} days before`;
  } else if (months) {
    const n = Number(months[1]);
    start = zonedMidnight(t.y, t.m - n + 1, 1, tz);
    // Same length just before, so a month that is still under way isn't compared with whole months.
    prevEnd = start; prevStart = new Date(start.getTime() - (end.getTime() - start.getTime()));
    vs = "the same length of time before";
  } else if (key === "ytd") {
    start = zonedMidnight(t.y, 0, 1, tz);
    prevStart = zonedMidnight(t.y - 1, 0, 1, tz); prevEnd = zonedMidnight(t.y - 1, t.m, t.d + 1, tz);
    vs = "the same time last year";
  } else { // "ly": last calendar year
    start = zonedMidnight(t.y - 1, 0, 1, tz); last = zonedMidnight(t.y, 0, 1, tz);
    prevStart = zonedMidnight(t.y - 2, 0, 1, tz); prevEnd = start;
    label = `${label} (${t.y - 1})`; vs = String(t.y - 2);
  }
  const lastDay = new Date(last.getTime() - 1);
  const fmt = (d: Date, year: boolean) => d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
  return {
    kind: "range", key, ym: key === "ly" ? `${t.y - 1}-12` : currentMonth(tz, now),
    start, end: last, prevStart, prevEnd, label, vs, query: `r=${key}`,
    dates: `${fmt(start, yearOf(start, tz) !== yearOf(lastDay, tz))} – ${fmt(lastDay, true)}`,
  };
}

const yearOf = (d: Date, tz: string) => localToday(tz, d).y;

/** Buckets for a "leads over time" chart: 7-day weeks for up to 31 days, otherwise calendar months. */
export function periodBuckets(p: Period, tz: string) {
  const out: { label: string; start: Date; end: Date }[] = [];
  const short = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", { timeZone: tz, ...o });
  const spanDays = (p.end.getTime() - p.start.getTime()) / 86_400_000;
  if (spanDays <= 32) {
    for (let s = p.start; s < p.end;) {
      const t = localToday(tz, s);
      const e = new Date(Math.min(zonedMidnight(t.y, t.m, t.d + 7, tz).getTime(), p.end.getTime()));
      const a = short(s, { month: "short", day: "numeric" }), lastDay = new Date(e.getTime() - 1);
      const b = short(lastDay, localToday(tz, lastDay).m === t.m ? { day: "numeric" } : { month: "short", day: "numeric" });
      out.push({ label: `${a}–${b}`, start: s, end: e });
      s = e;
    }
    return { unit: "week" as const, buckets: out };
  }
  for (let s = p.start; s < p.end;) {
    const t = localToday(tz, s);
    const e = new Date(Math.min(zonedMidnight(t.y, t.m + 1, 1, tz).getTime(), p.end.getTime()));
    out.push({ label: short(s, { month: "short" }), start: s, end: e });
    s = e;
  }
  return { unit: "month" as const, buckets: out };
}

export type MonthPeriod = Extract<Period, { kind: "month" }>;
/** For pages that only work month by month: a range from another tab shows as the current month. */
export const resolveMonthPeriod = (sp: { m?: string; r?: string }, tz: string) => resolvePeriod(sp, tz, { allowRange: false }) as MonthPeriod;

/** The period query from a URL or form ("m=2026-10" or "r=90d"), only if it is a valid one. */
export function periodQuery(sp: { m?: unknown; r?: unknown }) {
  if (typeof sp.r === "string" && RANGES.some((x) => x.key === sp.r)) return `r=${sp.r}`;
  if (typeof sp.m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.m)) return `m=${sp.m}`;
  return undefined;
}

/** The period for "No leads in …" sentences: "December 2026" or "Sep 30 – Dec 28, 2026". */
export const periodText = (p: Period) => (p.kind === "month" ? p.label : p.dates);
