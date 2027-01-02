import Link from "next/link";
import { requireClient } from "@/lib/access";
import { channelCostsBetween, leadsBetween, leadsInMonth, phoneClicksBetween, searchByMonth, visitsBetween } from "@/lib/queries";
import { periodBuckets, resolvePeriod } from "@/lib/period";
import { PhoneClicks } from "@/components/PhoneClicks";
import { AiVisibility, loadAiVisibility } from "@/components/AiVisibility";
import { byBuckets, byWeek, channelRoi, estimateOrganic, money, monthLabel, pct, pctChange, summarize, topLandingPages } from "@/lib/reports";
import { SearchProof, UnattributedNote } from "@/components/SearchProof";
import { ClientShell } from "@/components/ClientShell";
import { ChannelTag, Delta, Swatch, chColor, chLabel } from "@/components/ui";

export default async function Overview({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<{ m?: string; r?: string }> }) {
  const { clientId } = await params;
  const { client, user } = await requireClient(clientId);
  const tz = client.timezone;
  const mo = resolvePeriod(await searchParams, tz);
  const isMonth = mo.kind === "month";
  const leadsP = leadsBetween(client.id, mo.start, mo.end);
  // AI visibility is month by month: for a range it shows the latest month.
  const aiP = (isMonth ? leadsP : leadsInMonth(client.id, mo.ym, tz)).then((l) => loadAiVisibility(client, mo.ym, l)); // runs alongside the queries below
  const [leads, prevLeads, costs, prevCosts, visits, search, phoneClicks] = await Promise.all([
    leadsP, leadsBetween(client.id, mo.prevStart, mo.prevEnd),
    channelCostsBetween(client.id, mo.start, mo.end, tz, user.isAgency), channelCostsBetween(client.id, mo.prevStart, mo.prevEnd, tz, user.isAgency),
    visitsBetween(client.id, mo.start, mo.end), searchByMonth(client.id), phoneClicksBetween(client.id, mo.start, mo.end, tz),
  ]);
  const sessions = visits.reduce((a, v) => a + v.sessions, 0);
  const ai = await aiP;
  const s = summarize(leads), p = summarize(prevLeads);
  const roi = channelRoi(leads, costs.cost), prevRoi = channelRoi(prevLeads, prevCosts.cost);
  const channels = roi.rows;
  const hasCost = roi.total.costCents > 0;
  // Monthly costs (which can include our own fees) are only ever counted in the team's view.
  const withFees = user.isAgency && costs.recurring.size > 0;
  const [y, m] = mo.ym.split("-").map(Number);
  const chart = isMonth
    ? { unit: "week", bars: byWeek(leads, tz, new Date(Date.UTC(y, m, 0)).getUTCDate()).map((w) => ({ ...w, label: `${monthLabel(mo.ym).slice(0, 3)} ${w.from}–${w.to}` })) }
    : (() => { const b = periodBuckets(mo, tz); return { unit: b.unit, bars: byBuckets(leads, b.buckets) }; })();
  const pages = topLandingPages(leads);
  const prevName = mo.vs;
  const title = isMonth ? `${monthLabel(mo.ym).split(" ")[0]} at a glance` : `${mo.label} at a glance`;
  const base = `/c/${client.id}`;
  const max = Math.max(1, ...channels.map((c) => c.leads));
  const unattributed = channels.find((c) => c.channel === "unattributed")?.leads ?? 0;

  return (
    <ClientShell client={client} active="overview" isAgency={user.isAgency} period={mo} base={base} ranges>
      <div><h1 className="vt">{title}</h1>
        <p className="vsub">Every call and form fill from your website, Google Business Profile and ads, with where it came from.</p></div>
      <div className="kpis">
        <div className="kpi"><span className="l">Leads</span><span className="v">{s.leads}</span><span className="d"><Delta pct={pctChange(s.leads, p.leads)} vs={prevName} /></span></div>
        <div className="kpi"><span className="l">Qualified leads</span><span className="v">{s.qualified}</span><span className="d"><Delta pct={pctChange(s.qualified, p.qualified)} vs={prevName} /></span></div>
        <div className="kpi"><span className="l">Calls · forms</span><span className="v">{s.calls} · {s.forms}</span><span className="d">{s.spam ? <Link href={`${base}/leads?${mo.query}&status=spam`}>{s.spam} marked spam, not counted</Link> : isMonth ? "No spam this month" : "No spam in this period"}</span></div>
        <div className="kpi"><span className="l">Won revenue</span><span className="v">{money(s.wonCents)}</span><span className="d">{s.won} job{s.won === 1 ? "" : "s"} marked won</span></div>
      </div>
      {hasCost && (
        <div className="kpis" aria-label="What it cost and what it got">
          <div className="kpi"><span className="l">{withFees ? "Marketing cost" : "Ad spend"}</span><span className="v">{money(roi.total.costCents)}</span><span className="d">{withFees ? "ad spend plus monthly costs · team view only" : "Google Ads and Local Services"}</span></div>
          <div className="kpi"><span className="l">Cost per lead</span><span className="v">{money(roi.total.costPerLeadCents)}</span><span className="d"><Delta pct={pctChange(roi.total.costPerLeadCents ?? 0, prevRoi.total.costPerLeadCents ?? 0)} lowerIsBetter vs={prevName} /></span></div>
          <div className="kpi"><span className="l">Cost per qualified lead</span><span className="v">{money(roi.total.costPerQualifiedCents)}</span><span className="d">{roi.total.paidQualified} qualified from paid channels</span></div>
          <div className="kpi"><span className="l">Return on cost</span><span className="v">{pct(roi.total.roi)}</span><span className="d">{money(roi.total.paidWonCents)} won from paid channels</span></div>
        </div>
      )}

      {s.leads === 0 ? (
        <section className="panel"><p className="empty">No leads {isMonth ? `in ${mo.label}` : `from ${mo.kind === "range" ? mo.dates : ""}`} yet. They show up here as soon as a form is submitted or a call comes in.</p></section>
      ) : (<>
        <div className="cols">
          <section className="panel"><div className="ph"><h2>{`Leads by ${chart.unit}`}</h2><span>stacked by source</span></div>
            <WeekChart weeks={chart.bars} />
            <div className="legend">{channels.map((c) => <span key={c.channel}><Swatch color={chColor(c.channel)} />{chLabel(c.channel)}</span>)}</div>
          </section>
          <section className="panel"><div className="ph"><h2>Top landing pages</h2><span>where leads first landed</span></div>
            <div className="tbl"><table><thead><tr><th>Page</th><th className="n">Leads</th></tr></thead>
              <tbody>{pages.length ? pages.map(([pg, n]) => <tr key={pg}><td>{pg}</td><td className="n">{n}</td></tr>) : <tr><td colSpan={2} className="empty">No landing pages recorded.</td></tr>}</tbody></table></div>
          </section>
        </div>
        <section className="panel"><div className="ph"><h2>Where leads came from</h2><span>last way they found you before reaching out{hasCost ? " · return is (won revenue − cost) ÷ cost" : ""}</span></div>
          <div className="tbl"><table><thead><tr><th>Source</th><th className="hide-s" style={{ width: hasCost ? "16%" : "30%" }}></th><th className="n">Leads</th><th className="n">Qualified</th><th className="n">Won</th><th className="n">Revenue</th>
            {hasCost && <><th className="n">Cost</th><th className="n">Cost / lead</th><th className="n hide-s">Cost / qualified</th><th className="n">Return</th></>}</tr></thead>
            <tbody>{channels.map((c) => (
              <tr key={c.channel} className="click">
                <td><Link className="rowlink" href={`${base}/leads?${mo.query}&ch=${c.channel}`}><ChannelTag channel={c.channel} /></Link></td>
                <td className="hide-s"><div className="minibar"><i style={{ width: `${(c.leads / max) * 100}%`, background: chColor(c.channel) }} /></div></td>
                <td className="n">{c.leads}</td><td className="n">{c.qualified}</td><td className="n">{c.won}</td><td className="n">{money(c.wonCents)}</td>
                {hasCost && <><td className="n">{c.costCents ? money(c.costCents) : "—"}</td><td className="n">{money(c.costPerLeadCents)}</td><td className="n hide-s">{money(c.costPerQualifiedCents)}</td><td className="n">{pct(c.roi)}</td></>}
              </tr>))}</tbody></table></div>
        </section>
        <UnattributedNote count={unattributed} estimate={estimateOrganic(unattributed, visits)} ym={mo.ym} base={base} label={isMonth ? undefined : mo.label.toLowerCase()} query={mo.query} />
      </>)}
      <PhoneClicks rows={phoneClicks} />
      <SearchProof rows={search} ym={mo.ym} />
      <AiVisibility data={ai} showAnswers />
      {sessions > 0 && (
        <section className="panel"><div className="ph"><h2>Website visits</h2><span>from Google Analytics · {sessions.toLocaleString("en-US")} visits, {s.leads ? `1 lead per ${Math.round(sessions / s.leads).toLocaleString("en-US")} visits` : "no leads yet"}</span></div>
          <div className="tbl"><table><thead><tr><th>How they arrived (Google&apos;s grouping)</th><th className="n">Visits</th><th className="n hide-s">Engaged</th><th className="n">Key events</th></tr></thead>
            <tbody>{visits.slice(0, 8).map((v) => <tr key={v.channelGroup}><td>{v.channelGroup}</td><td className="n">{v.sessions.toLocaleString("en-US")}</td><td className="n hide-s">{v.engaged.toLocaleString("en-US")}</td><td className="n">{Math.round(v.keyEvents).toLocaleString("en-US")}</td></tr>)}</tbody></table></div>
        </section>
      )}
      <p className="foot">{withFees ? "Team view: cost includes the monthly costs from the Setup tab. Client logins only see Google Ads and Local Services spend." : hasCost ? "Cost is Google Ads and Local Services spend." : "Cost per lead and return show here once Google Ads is connected."} Rankings are on the SEO tab.</p>
    </ClientShell>
  );
}

function WeekChart({ weeks }: { weeks: { label: string; total: number; parts: { channel: string; n: number }[] }[] }) {
  const W = 560, H = 210, pl = 30, pb = 26, pt = 14;
  const top = Math.max(5, Math.ceil(Math.max(...weeks.map((w) => w.total)) / 5) * 5);
  const step = top <= 10 ? 2 : top <= 25 ? 5 : Math.ceil(top / 5 / 5) * 5;
  const y = (v: number) => H - pb - (v / top) * (H - pb - pt);
  const bw = ((W - pl) / weeks.length) * 0.5;
  const ticks: number[] = []; for (let v = 0; v <= top; v += step) ticks.push(v);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Leads over time, stacked by source">
      {ticks.map((v) => <g key={v}><line x1={pl} x2={W} y1={y(v)} y2={y(v)} stroke="var(--line)" /><text x={pl - 6} y={y(v) + 4} fontSize="11" textAnchor="end">{v}</text></g>)}
      {weeks.map((w, i) => {
        const cx = pl + ((W - pl) / weeks.length) * (i + 0.5);
        let acc = 0;
        return (
          <g key={i}>
            {w.parts.map((p) => { const r = <rect key={p.channel} x={cx - bw / 2} y={y(acc + p.n)} width={bw} height={y(acc) - y(acc + p.n)} fill={chColor(p.channel)} />; acc += p.n; return r; })}
            <text x={cx} y={y(w.total) - 6} fontSize="12" textAnchor="middle" style={{ fill: "var(--fg)", fontWeight: 600 }}>{w.total}</text>
            <text x={cx} y={H - 8} fontSize="11.5" textAnchor="middle">{w.label}</text>
          </g>
        );
      })}
    </svg>
  );
}
