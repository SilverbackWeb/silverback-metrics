import { SubmitButton } from "@/components/SubmitButton";
/**
 * Monthly report: a print-ready (Save as PDF) summary for the client, with a written summary the team fills in.
 * Costs here are always Google ad spend only, never the team-only monthly costs (they can include our fees).
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { db, schema } from "@/db";
import { requireClient } from "@/lib/access";
import { channelCostsInMonth, leadsInMonth, phoneClicksInMonth, searchByMonth, visitsInMonth } from "@/lib/queries";
import { PhoneClicks } from "@/components/PhoneClicks";
import { AiVisibility, loadAiVisibility } from "@/components/AiVisibility";
import { TRACKING_UPGRADE_LABEL, channelRoi, estimateOrganic, money, monthLabel, monthRange, pct, pctChange, summarize, topLandingPages } from "@/lib/reports";
import { SearchProof, UnattributedNote } from "@/components/SearchProof";
import { ClientShell } from "@/components/ClientShell";
import { resolveMonthPeriod } from "@/lib/period";
import { ChannelTag, Delta } from "@/components/ui";
import { PrintButton } from "@/components/PrintButton";

async function saveSummary(clientId: string, month: string, form: FormData) {
  "use server";
  const { user } = await requireClient(clientId);
  if (!user.isAgency || !/^\d{4}-\d{2}$/.test(month)) notFound();
  const summary = String(form.get("summary") ?? "").trim().slice(0, 5000);
  const row = { clientId, month, summary, updatedBy: user.id, updatedAt: new Date() };
  await db.insert(schema.reportNotes).values(row).onConflictDoUpdate({
    target: [schema.reportNotes.clientId, schema.reportNotes.month], set: { summary, updatedBy: user.id, updatedAt: row.updatedAt },
  });
  redirect(`/c/${clientId}/report?m=${month}&saved=1`);
}

export default async function Report({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<{ m?: string; r?: string; saved?: string }> }) {
  const { clientId } = await params;
  const sp = await searchParams;
  const { client, user } = await requireClient(clientId);
  const tz = client.timezone;
  const mo = resolveMonthPeriod(sp, tz);
  const { start, end } = monthRange(mo.ym, tz);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const leadsP = leadsInMonth(client.id, mo.ym, tz);
  const aiP = leadsP.then((l) => loadAiVisibility(client, mo.ym, l)); // runs alongside the queries below
  const [leads, prevLeads, costs, prevCosts, visits, search, [note], camps, phoneClicks] = await Promise.all([
    leadsP, leadsInMonth(client.id, mo.prev, tz),
    channelCostsInMonth(client.id, mo.ym, tz), channelCostsInMonth(client.id, mo.prev, tz), // ad spend only, by design
    visitsInMonth(client.id, mo.ym, tz),
    searchByMonth(client.id),
    db.select().from(schema.reportNotes).where(and(eq(schema.reportNotes.clientId, client.id), eq(schema.reportNotes.month, mo.ym))).limit(1),
    db.select({ campaignId: schema.adsDaily.campaignId, name: sql<string>`max(${schema.adsDaily.campaignName})`, cost: sql<number>`sum(${schema.adsDaily.costMicros})::float8`, type: sql<string>`max(${schema.adsDaily.channelType})` })
      .from(schema.adsDaily).where(and(eq(schema.adsDaily.clientId, client.id), gte(schema.adsDaily.day, day(start)), lt(schema.adsDaily.day, day(end))))
      .groupBy(schema.adsDaily.campaignId),
    phoneClicksInMonth(client.id, mo.ym, tz),
  ]);
  const ai = await aiP;
  const s = summarize(leads), p = summarize(prevLeads);
  const roi = channelRoi(leads, costs.cost), prevRoi = channelRoi(prevLeads, prevCosts.cost);
  const hasCost = roi.total.costCents > 0;
  const sessions = visits.reduce((a, v) => a + v.sessions, 0);
  const pages = topLandingPages(leads);
  const prevName = monthLabel(mo.prev).split(" ")[0];
  const adLeads = leads.filter((l) => l.channel === "google_ads");
  const campaigns = camps.filter((c) => c.type !== "LOCAL_SERVICES" && c.cost > 0).map((c) => {
    const n = summarize(adLeads.filter((l) => l.adsCampaignId === c.campaignId || (c.name && (l.adsCampaignName === c.name || l.utmCampaign === c.name || l.utmCampaign === c.campaignId)))).leads;
    return { name: c.name || c.campaignId, costCents: Math.round(c.cost / 1e4), leads: n };
  }).sort((a, b) => b.costCents - a.costCents);
  const base = `/c/${client.id}/report`;
  const unattributed = roi.rows.find((r) => r.channel === "unattributed")?.leads ?? 0;

  return (
    <ClientShell client={client} active="report" isAgency={user.isAgency} period={mo} base={base}>
      <div className="noprint filters" style={{ justifyContent: "space-between" }}>
        <p className="vsub" style={{ margin: 0 }}>Your monthly report. Use the button to print it or save it as a PDF.</p>
        <PrintButton />
      </div>
      <article className="report">
        <header className="rhead">
          <div><h1 className="vt">{client.name}</h1><p className="vsub" style={{ margin: 0 }}>Monthly lead report · {monthLabel(mo.ym)}</p></div>
          <div className="by"><img src="/icon.png" alt="" width={36} height={36} /><span>Prepared by<br /><b>Silverback Web</b></span></div>
        </header>

        {(note?.summary || user.isAgency) && (
          <section className="panel"><div className="ph"><h2>This month in brief</h2></div>
            {note?.summary ? <div className="summary">{note.summary.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)}</div>
              : <p className="empty noprint" style={{ margin: 0 }}>No summary yet. Write one below; it prints at the top of the report.</p>}
            {user.isAgency && (
              <form action={saveSummary.bind(null, client.id, mo.ym)} className="noprint" style={{ display: "grid", gap: 8 }}>
                <textarea name="summary" rows={5} defaultValue={note?.summary ?? ""} placeholder="What happened this month, what worked, what we're doing next. Blank line between paragraphs." />
                <div className="filters"><SubmitButton className="btn ghost" type="submit">Save summary</SubmitButton>{sp.saved && <span className="vsub" style={{ margin: 0 }}>Saved.</span>}<span className="vsub" style={{ margin: 0 }}>Only the team can edit this; the client sees it.</span></div>
              </form>
            )}
          </section>
        )}

        <div className="kpis">
          <div className="kpi"><span className="l">Leads</span><span className="v">{s.leads}</span><span className="d"><Delta pct={pctChange(s.leads, p.leads)} vs={prevName} /></span></div>
          <div className="kpi"><span className="l">Qualified leads</span><span className="v">{s.qualified}</span><span className="d">{s.calls} calls · {s.forms} forms</span></div>
          <div className="kpi"><span className="l">Won revenue</span><span className="v">{money(s.wonCents)}</span><span className="d">{s.won} job{s.won === 1 ? "" : "s"} marked won</span></div>
          {hasCost
            ? <div className="kpi"><span className="l">Cost per lead (ads)</span><span className="v">{money(roi.total.costPerLeadCents)}</span><span className="d">{money(roi.total.costCents)} ad spend · <Delta pct={pctChange(roi.total.costPerLeadCents ?? 0, prevRoi.total.costPerLeadCents ?? 0)} lowerIsBetter vs={prevName} /></span></div>
            : <div className="kpi"><span className="l">Website visits</span><span className="v">{sessions ? sessions.toLocaleString("en-US") : "—"}</span><span className="d">from Google Analytics</span></div>}
        </div>

        <section className="panel"><div className="ph"><h2>Where leads came from</h2><span>last way they found you before reaching out</span></div>
          <div className="tbl"><table><thead><tr><th>Source</th><th className="n">Leads</th><th className="n">Qualified</th><th className="n">Won</th><th className="n">Revenue</th>{hasCost && <><th className="n">Ad spend</th><th className="n">Cost / lead</th><th className="n">Return</th></>}</tr></thead>
            <tbody>
              {roi.rows.length === 0 && <tr><td colSpan={8} className="empty">No leads in {monthLabel(mo.ym)}.</td></tr>}
              {roi.rows.map((c) => <tr key={c.channel}><td><ChannelTag channel={c.channel} /></td><td className="n">{c.leads}</td><td className="n">{c.qualified}</td><td className="n">{c.won}</td><td className="n">{money(c.wonCents)}</td>
                {hasCost && <><td className="n">{c.costCents ? money(c.costCents) : "—"}</td><td className="n">{money(c.costPerLeadCents)}</td><td className="n">{pct(c.roi)}</td></>}</tr>)}
            </tbody></table></div>
        </section>
        <UnattributedNote count={unattributed} estimate={estimateOrganic(unattributed, visits)} ym={mo.ym} />
        <PhoneClicks rows={phoneClicks} />
        <SearchProof rows={search} ym={mo.ym} />
        <AiVisibility data={ai} />

        <div className="cols even">
          {campaigns.length > 0 && (
            <section className="panel"><div className="ph"><h2>Google Ads campaigns</h2></div>
              <div className="tbl"><table><thead><tr><th>Campaign</th><th className="n">Spend</th><th className="n">Leads</th><th className="n">Cost / lead</th></tr></thead>
                <tbody>{campaigns.slice(0, 8).map((c) => <tr key={c.name}><td>{c.name}</td><td className="n">{money(c.costCents)}</td><td className="n">{c.leads}</td><td className="n">{c.leads ? money(c.costCents / c.leads) : "—"}</td></tr>)}</tbody></table></div>
            </section>
          )}
          <section className="panel"><div className="ph"><h2>Top landing pages</h2><span>where leads first landed</span></div>
            <div className="tbl"><table><thead><tr><th>Page</th><th className="n">Leads</th></tr></thead>
              <tbody>{pages.length ? pages.map(([pg, n]) => <tr key={pg}><td>{pg}</td><td className="n">{n}</td></tr>) : <tr><td colSpan={2} className="empty">No landing pages recorded.</td></tr>}</tbody></table></div>
          </section>
          {sessions > 0 && (
            <section className="panel"><div className="ph"><h2>Website visits</h2></div>
              <div className="tbl"><table><tbody>
                {sessions > 0 && <tr><td>Website visits (Google Analytics)</td><td className="n">{sessions.toLocaleString("en-US")}</td></tr>}
                {sessions > 0 && s.leads > 0 && <tr><td>Visits per lead</td><td className="n">{Math.round(sessions / s.leads).toLocaleString("en-US")}</td></tr>}
              </tbody></table></div>
            </section>
          )}
        </div>
        <p className="foot">Leads are real calls and form fills received in {monthLabel(mo.ym)}, with spam removed. Cost figures are Google Ads and Local Services spend. Return is (won revenue − ad spend) ÷ ad spend.{unattributed > 0 && ` "Unattributed (old tracker)" leads came in before tracking was upgraded in ${TRACKING_UPGRADE_LABEL}; the old tracker didn't record their source.`}</p>
      </article>
    </ClientShell>
  );
}
