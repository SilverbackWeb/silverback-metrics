/** Panels that put old-tracker leads in context: the "unattributed" note, the organic estimate, and Search Console by month. */
import { TRACKING_UPGRADE_LABEL, monthLabel, pctChange, shiftMonth, type estimateOrganic } from "@/lib/reports";
import { Delta } from "@/components/ui";

export type SearchMonth = { month: string; clicks: number; impressions: number; position: number | null; days: number };
type Estimate = ReturnType<typeof estimateOrganic>;

const n = (v: number) => v.toLocaleString("en-US");
const short = (ym: string) => monthLabel(ym).split(" ")[0];

/** Explains the "Unattributed (old tracker)" leads, and gives the GA4-based organic estimate when there is one. */
export function UnattributedNote({ count, estimate, ym, base }: { count: number; estimate: Estimate; ym: string; base?: string }) {
  if (!count) return null;
  return (
    <section className="panel"><div className="ph"><h2>About the unattributed leads</h2><span>{count} lead{count === 1 ? "" : "s"} in {short(ym)}</span></div>
      <p className="note">
        These are real leads, but the old tracker didn&apos;t record how the person found the website.
        Tracking was upgraded in {TRACKING_UPGRADE_LABEL}, and leads since then keep their original source.
        {base && <> <a href={`${base}/leads?m=${ym}&ch=unattributed`}>See these leads →</a></>}
      </p>
      {estimate && (
        <div className="estimate">
          <span className="l">Estimated from Google search <em>estimate</em></span>
          <span className="v">about {estimate.leads} of {estimate.of}</span>
          <span className="d">Google search (Organic Search) brought {estimate.sharePct}% of the {n(estimate.sessions)} website visits in {short(ym)}, per Google Analytics.
            If the unattributed leads arrived in the same mix, about {estimate.leads} came from Google search. This is an estimate and is not counted in the Organic Search row.</span>
        </div>
      )}
    </section>
  );
}

/** Search Console clicks, impressions and average position for the month, vs the month before, plus recent months. */
export function SearchProof({ rows, ym, months = 6 }: { rows: SearchMonth[]; ym: string; months?: number }) {
  const upto = rows.filter((r) => r.month <= ym);
  const cur = upto.find((r) => r.month === ym);
  if (!cur) return null;
  const prev = upto.find((r) => r.month === shiftMonth(ym, -1));
  const recent = upto.slice(-months).reverse();
  const prevName = prev ? short(prev.month) : "last month";
  const posChange = cur.position != null && prev?.position != null ? cur.position - prev.position : null;
  return (
    <section className="panel"><div className="ph"><h2>Google search</h2><span>from Google Search Console · unpaid search results only</span></div>
      <div className="kpis inner">
        <div className="kpi"><span className="l">Clicks from Google</span><span className="v">{n(cur.clicks)}</span><span className="d"><Delta pct={prev ? pctChange(cur.clicks, prev.clicks) : null} vs={prevName} /></span></div>
        <div className="kpi"><span className="l">Times shown in Google</span><span className="v">{n(cur.impressions)}</span><span className="d"><Delta pct={prev ? pctChange(cur.impressions, prev.impressions) : null} vs={prevName} /></span></div>
        <div className="kpi"><span className="l">Average position</span><span className="v">{cur.position != null ? cur.position.toFixed(1) : "—"}</span>
          <span className="d">{posChange == null ? `No data for ${prevName} yet` : <><span className={posChange <= 0 ? "up" : "down"}>{posChange < 0 ? "▲" : posChange > 0 ? "▼" : "■"} {Math.abs(posChange).toFixed(1)}</span> vs {prevName} · lower is better</>}</span></div>
      </div>
      {recent.length > 1 && (
        <div className="tbl"><table><thead><tr><th>Month</th><th className="n">Clicks</th><th className="n">Times shown</th><th className="n">Avg position</th></tr></thead>
          <tbody>{recent.map((r) => <tr key={r.month}><td>{monthLabel(r.month)}{r.days < 25 && <small className="vsub"> · {r.days} days of data</small>}</td><td className="n">{n(r.clicks)}</td><td className="n">{n(r.impressions)}</td><td className="n">{r.position != null ? r.position.toFixed(1) : "—"}</td></tr>)}</tbody></table></div>
      )}
    </section>
  );
}
