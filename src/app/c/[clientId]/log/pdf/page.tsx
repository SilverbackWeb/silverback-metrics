/**
 * The client's copy of the work log for a date range, laid out for print / Save as PDF.
 * Only entries marked "show in the client's PDF". Never shows Silverback's fees or who on the team did what.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireClient } from "@/lib/access";
import { dayLabel, entryView, listEntries, rangeLabel, resolveRange } from "@/lib/work-log";
import { WorkChecklist } from "@/components/WorkLog";
import { ClientShell } from "@/components/ClientShell";
import { PrintButton } from "@/components/PrintButton";
import { AutoPrint } from "@/components/AutoPrint";

export default async function WorkLogPdf({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<{ from?: string; to?: string; print?: string }> }) {
  const { clientId } = await params;
  const sp = await searchParams;
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  const r = resolveRange(sp.from, sp.to, client.timezone);
  const rows = await listEntries(client.id, { from: r.from, to: r.to, clientVisibleOnly: true, oldestFirst: true });
  const entries = rows.map((e) => ({ e, v: entryView(e) }));
  const tasks = entries.reduce((n, x) => n + Math.max(x.v.items.length, 1), 0);
  const cats = new Map<string, number>();
  for (const e of rows) cats.set(e.category, (cats.get(e.category) ?? 0) + 1);

  return (
    <ClientShell client={client} active="log" isAgency={user.isAgency}>
      {sp.print === "1" && <AutoPrint />}
      <div className="noprint filters" style={{ justifyContent: "space-between" }}>
        <p className="vsub" style={{ margin: 0 }}>This is what the client gets. Use the button and choose <b>Save as PDF</b>. <Link href={`/c/${client.id}/log?from=${r.from}&to=${r.to}`}>Back to the work log</Link></p>
        <PrintButton />
      </div>
      <article className="report">
        <header className="rhead">
          <div><h1 className="vt">{client.name}</h1><p className="vsub" style={{ margin: 0 }}>Work completed · {rangeLabel(r.from, r.to)}</p></div>
          <div className="by"><img src="/icon.png" alt="" width={36} height={36} /><span>Prepared by<br /><b>Silverback Web</b></span></div>
        </header>

        {rows.length > 0 && (
          <div className="kpis">
            <div className="kpi"><span className="l">Projects</span><span className="v">{rows.length}</span><span className="d">{tasks} task{tasks === 1 ? "" : "s"} checked off</span></div>
            {[...cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => (
              <div className="kpi" key={c}><span className="l">{c}</span><span className="v">{n}</span><span className="d">project{n === 1 ? "" : "s"}</span></div>
            ))}
          </div>
        )}

        {rows.length === 0 ? <section className="panel"><p className="empty">No work logged for {rangeLabel(r.from, r.to)}.</p></section> : (
          <div className="wl-doc">
            {entries.map(({ e, v }) => (
              <section className="wl-card" key={e.id}>
                <header><h3>{e.title}</h3><span className="wl-meta"><span className="wl-tag">{e.category}</span><span>{dayLabel(e.day, { month: "short", day: "numeric" })}</span></span></header>
                <WorkChecklist summary={v.summary} items={v.items} url={e.url} />
              </section>
            ))}
          </div>
        )}
        <p className="foot">Questions about any of this work? Reply to the email this report came with.</p>
      </article>
    </ClientShell>
  );
}
