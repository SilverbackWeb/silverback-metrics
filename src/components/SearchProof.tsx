/** Panels that put old-tracker leads in context: the "unattributed" note, the organic estimate, and Search Console by month. */
import { TRACKING_UPGRADE_LABEL, monthLabel, pctChange, shiftMonth, type estimateOrganic } from "@/lib/reports";
import { Delta } from "@/components/ui";

export type SearchMonth = { month: string; clicks: number; impressions: number; days: number; searches: number | null; page1: number | null };
type Estimate = ReturnType<typeof estimateOrganic>;

const n = (v: number) => v.toLocaleString("en-US");
const short = (ym: string) => monthLabel(ym).split(" ")[0];

/** Explains the "Unattributed (old tracker)" leads, and gives the GA4-based organic estimate when there is one. */
/** label/query: for a date range instead of one month ("last 90 days", "r=90d"). */
export function UnattributedNote({ count, estimate, ym, base, label, query }: { count: number; estimate: Estimate; ym: string; base?: string; label?: string; query?: string }) {
  if (!count) return null;
  const when = label ?? short(ym);
  return (
    <section className="panel"><div className="ph"><h2>About the unattributed leads</h2><span>{count} lead{count === 1 ? "" : "s"} in {when}</span></div>
      <p className="note">
        These are real leads, but the old tracker didn&apos;t record how the person found the website.
        Tracking was upgraded in {TRACKING_UPGRADE_LABEL}, and leads since then keep their original source.
        {base && <> <a href={`${base}/leads?${query ?? `m=${ym}`}&ch=unattributed`}>See these leads →</a></>}
      </p>
      {estimate && (
        <div className="estimate">
          <span className="l">Estimated from Google search <em>estimate</em></span>
          <span className="v">about {estimate.leads} of {estimate.of}</span>
          <span className="d">Google search (Organic Search) brought {estimate.sharePct}% of the {n(estimate.sessions)} website visits in {when}, per Google Analytics.
            If the unattributed leads arrived in the same mix, about {estimate.leads} came from Google search. This is an estimate and is not counted in the Organic Search row.</span>
        </div>
      )}
    </section>
  );
}

/** A count vs last month, as "+12 vs Nov". */
function CountChange({ cur, prev, prevName }: { cur: number | null; prev: number | null | undefined; prevName: string }) {
  if (cur == null) return <>Counting this month&apos;s searches</>;
  if (prev == null) return <>No count for {prevName} yet</>;
  const d = cur - prev;
  return <><span className={d >= 0 ? "up" : "down"}>{d > 0 ? "▲" : d < 0 ? "▼" : "■"} {n(Math.abs(d))}</span> vs {prevName}</>;
}

/**
 * Search Console for the month vs the month before, plus recent months: clicks, times shown, and how many different
 * searches the site shows up for and is on page 1 for. Counts replace average position, which rises (looks worse)
 * whenever the site starts showing for more searches, so it punished growth.
 */
export function SearchProof({ rows, ym, months = 6 }: { rows: SearchMonth[]; ym: string; months?: number }) {
  const upto = rows.filter((r) => r.month <= ym);
  const cur = upto.find((r) => r.month === ym);
  if (!cur) return null;
  const prev = upto.find((r) => r.month === shiftMonth(ym, -1));
  const recent = upto.slice(-months).reverse();
  const prevName = prev ? short(prev.month) : "last month";
  const counted = recent.some((r) => r.searches != null);
  const c = (v: number | null) => (v == null ? "—" : n(v));
  return (
    <section className="panel"><div className="ph"><h2>Google search</h2><span>from Google Search Console · unpaid search results only</span></div>
      <div className="kpis inner">
        <div className="kpi"><span className="l">Clicks from Google</span><span className="v">{n(cur.clicks)}</span><span className="d"><Delta pct={prev ? pctChange(cur.clicks, prev.clicks) : null} vs={prevName} /></span></div>
        <div className="kpi"><span className="l">Times shown in Google</span><span className="v">{n(cur.impressions)}</span><span className="d"><Delta pct={prev ? pctChange(cur.impressions, prev.impressions) : null} vs={prevName} /></span></div>
        <div className="kpi"><span className="l">Searches you show up for</span><span className="v">{c(cur.searches)}</span><span className="d"><CountChange cur={cur.searches} prev={prev?.searches} prevName={prevName} /></span></div>
        <div className="kpi"><span className="l">Searches on page 1</span><span className="v">{c(cur.page1)}</span><span className="d"><CountChange cur={cur.page1} prev={prev?.page1} prevName={prevName} /></span></div>
      </div>
      <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>Searches you show up for is how many different Google searches the website appeared in that month. It grows as more of the site ranks. Searches on page 1 counts the ones where it averaged position 10 or better.</p>
      {recent.length > 1 && (
        <div className="tbl"><table><thead><tr><th>Month</th><th className="n">Clicks</th><th className="n">Times shown</th>{counted && <><th className="n">Searches</th><th className="n">On page 1</th></>}</tr></thead>
          <tbody>{recent.map((r) => <tr key={r.month}><td>{monthLabel(r.month)}{r.days < 25 && <small className="vsub"> · {r.days} days of data</small>}</td><td className="n">{n(r.clicks)}</td><td className="n">{n(r.impressions)}</td>
            {counted && <><td className="n">{c(r.searches)}</td><td className="n">{c(r.page1)}</td></>}</tr>)}</tbody></table></div>
      )}
    </section>
  );
}
