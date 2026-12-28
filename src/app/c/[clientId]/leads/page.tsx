import { SubmitButton } from "@/components/SubmitButton";
import Link from "next/link";
import { requireClient } from "@/lib/access";
import { leadsBetween } from "@/lib/queries";
import { resolvePeriod } from "@/lib/period";
import { CHANNEL_ORDER, TRACKING_UPGRADE_LABEL, money } from "@/lib/reports";
import { ClientShell } from "@/components/ClientShell";
import { ChannelTag, chLabel } from "@/components/ui";
import { budgetOf, budgetUnder } from "@/lib/budget";

const STATUSES = ["new", "qualified", "won", "lost", "spam"] as const;
const BUDGET_LINE = 40_000; // "Hide budgets under $40k"

export default async function Leads({ params, searchParams }: {
  params: Promise<{ clientId: string }>;
  searchParams: Promise<{ m?: string; r?: string; ch?: string; type?: string; status?: string; q?: string; budget?: string }>;
}) {
  const { clientId } = await params;
  const sp = await searchParams;
  const { client, user } = await requireClient(clientId);
  const period = resolvePeriod(sp, client.timezone);
  const all = (await leadsBetween(client.id, period.start, period.end)).map((l) => ({ ...l, budget: budgetOf(l.raw) }));
  const budgets = [...new Set(all.map((l) => l.budget).filter((b): b is string => !!b))].sort();
  const budgetOk = (b: string | null) => !sp.budget || (sp.budget === "hide_under" ? !budgetUnder(b, BUDGET_LINE) : b === sp.budget);
  const q = (sp.q ?? "").trim().toLowerCase();
  const rows = all.filter((l) =>
    (!sp.ch || l.channel === sp.ch) && (!sp.type || l.type === sp.type) && (!sp.status || (sp.status === "real" ? l.status !== "spam" : l.status === sp.status)) && budgetOk(l.budget) &&
    (!q || [l.name, l.email, l.phone, l.utmCampaign, l.adsCampaignName, l.adsKeyword, l.utmTerm, l.message].join(" ").toLowerCase().includes(q)));
  const spamShown = rows.filter((l) => l.status === "spam").length; // listed here, never counted on Overview or reports
  const base = `/c/${client.id}`;
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: client.timezone, month: "short", day: "numeric" });
  const fmtY = new Intl.DateTimeFormat("en-US", { timeZone: client.timezone, month: "short", day: "numeric", year: "numeric" });
  const thisYear = new Date().toLocaleDateString("en-US", { timeZone: client.timezone, year: "numeric" });
  const when = (d: Date) => (d.toLocaleDateString("en-US", { timeZone: client.timezone, year: "numeric" }) === thisYear ? fmt : fmtY).format(d);
  const [pk, pv] = period.query.split("=");
  const tm = new Intl.DateTimeFormat("en-US", { timeZone: client.timezone, hour: "numeric", minute: "2-digit" });
  const channelsPresent = CHANNEL_ORDER.filter((c) => all.some((l) => l.channel === c));

  return (
    <ClientShell client={client} active="leads" isAgency={user.isAgency} period={period} base={`${base}/leads`} ranges>
      <div><h1 className="vt">Leads</h1><p className="vsub">Open a lead to see how they found you, then mark it qualified, won or spam and add what the job was worth.</p></div>
      <form className="filters" method="get">
        <input type="hidden" name={pk} value={pv} />
        <select name="ch" defaultValue={sp.ch ?? ""} aria-label="Source"><option value="">All sources</option>{channelsPresent.map((c) => <option key={c} value={c}>{chLabel(c)}</option>)}</select>
        <select name="type" defaultValue={sp.type ?? ""} aria-label="Lead type"><option value="">Calls and forms</option><option value="call">Calls</option><option value="form">Forms</option></select>
        <select name="status" defaultValue={sp.status ?? ""} aria-label="Status"><option value="">Any status</option><option value="real">Everything but spam</option>{STATUSES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select>
        {budgets.length > 0 && <select name="budget" defaultValue={sp.budget ?? ""} aria-label="Budget"><option value="">Any budget</option>
          <option value="hide_under">Hide budgets under ${BUDGET_LINE / 1000}k</option>{budgets.map((b) => <option key={b} value={b}>Budget: {b}</option>)}</select>}
        <input type="search" name="q" defaultValue={sp.q ?? ""} placeholder="Search name, campaign, keyword" aria-label="Search leads" />
        <SubmitButton className="btn ghost" type="submit">Filter</SubmitButton>
      </form>
      <section className="panel">
        <div className="ph"><h2>{rows.length} lead{rows.length === 1 ? "" : "s"}{spamShown > 0 && rows.length > spamShown ? ` · ${spamShown} marked spam` : ""}</h2><span>{period.kind === "range" ? `${period.label}, ${period.dates}` : period.label} · newest first</span></div>
        <div className="tbl"><table>
          <thead><tr><th>Lead</th><th>Source</th><th className="hide-s">Campaign / keyword</th>{budgets.length > 0 && <th className="hide-s">Budget</th>}<th>Status</th><th className="n hide-s">Value</th><th className="n">When</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={budgets.length > 0 ? 7 : 6} className="empty">{all.length ? "No leads match these filters." : period.kind === "range" ? `No leads from ${period.dates} yet.` : `No leads in ${period.label} yet.`}</td></tr>}
            {rows.map((l) => {
              const href = `${base}/leads/${l.id}?${period.query}`;
              const camp = l.adsCampaignName ?? l.utmCampaign;
              const kw = l.adsKeyword ?? l.utmTerm;
              return (
                <tr key={l.id} className="click">
                  <td className="who"><Link className="rowlink" href={href}><b>{l.name || l.email || l.phone || "Unknown"}</b>
                    <span>{l.type === "call" ? `Call${l.callDurationSec ? ` · ${Math.floor(l.callDurationSec / 60)}m ${l.callDurationSec % 60}s` : ""}` : `Form${l.formName ? ` · ${l.formName}` : ""}`}</span></Link></td>
                  <td><ChannelTag channel={l.channel} /></td>
                  <td className="hide-s who"><b style={{ fontWeight: 500 }}>{camp ?? "—"}</b><span>{kw ?? ""}</span></td>
                  {budgets.length > 0 && <td className="hide-s">{l.budget ?? "—"}</td>}
                  <td><span className={`st ${l.status}`}>{l.status}</span></td>
                  <td className="n hide-s">{l.status === "spam" ? "—" : money(l.status === "won" ? l.saleCents ?? l.valueCents : l.valueCents)}</td>
                  <td className="n who"><b style={{ fontWeight: 500 }}>{when(l.createdAt)}</b><span>{tm.format(l.createdAt)}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </section>
      {spamShown > 0 && rows.length > spamShown && <p className="foot">Leads marked spam are listed here but not counted on Overview or in reports. <Link href={`${base}/leads?${period.query}&status=real`}>Hide spam</Link></p>}
      {rows.some((l) => l.channel === "unattributed") && <p className="foot">&quot;Unattributed (old tracker)&quot; leads came in before tracking was upgraded in {TRACKING_UPGRADE_LABEL}. The old tracker didn&apos;t record how they found the website.</p>}
    </ClientShell>
  );
}
