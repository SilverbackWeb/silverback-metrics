/**
 * Work log (team only): what Silverback did for this client and when. The team adds and edits entries here;
 * the SEO agent adds them through the add_work_log tool. "Download PDF" prints a date range for the client.
 */
import Link from "next/link";
import { inArray } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { db, schema } from "@/db";
import { requireClient } from "@/lib/access";
import { WORK_CATEGORIES, LIMITS, addEntry, dayLabel, deleteEntry, entryView, listEntries, rangeLabel, resolveRange, shiftDay, updateEntry } from "@/lib/work-log";
import { WorkChecklist } from "@/components/WorkLog";
import { shiftMonth } from "@/lib/reports";
import { ClientShell } from "@/components/ClientShell";
import { SubmitButton } from "@/components/SubmitButton";

type Range = { from: string; to: string };
const back = (clientId: string, r: Range, extra = "") => `/c/${clientId}/log?from=${r.from}&to=${r.to}${extra}`;
const fields = (form: FormData) => ({
  day: form.get("day"), title: form.get("title"), details: form.get("details"), category: form.get("category"), url: form.get("url"),
  items: Array.from({ length: LIMITS.items }, (_, i) => ({ text: form.get(`item_${i}`), why: form.get(`why_${i}`) })),
  clientVisible: form.get("visible") === "on",
});

async function addAction(clientId: string, r: Range, form: FormData) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  try { await addEntry(client.id, client.timezone, fields(form), { source: "team", userId: user.id }); }
  catch (e) { redirect(back(clientId, r, `&e=${encodeURIComponent(e instanceof Error ? e.message : "Couldn't save.")}`)); }
  redirect(back(clientId, r, "&saved=1"));
}

async function editAction(clientId: string, id: string, r: Range, form: FormData) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  try { await updateEntry(client.id, id, client.timezone, fields(form), user.id); }
  catch (e) { redirect(back(clientId, r, `&e=${encodeURIComponent(e instanceof Error ? e.message : "Couldn't save.")}`)); }
  redirect(back(clientId, r, "&saved=1"));
}

async function deleteAction(clientId: string, id: string, r: Range) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  await deleteEntry(client.id, id);
  redirect(back(clientId, r));
}

function EntryFields({ e, today }: { e?: typeof schema.workLog.$inferSelect; today: string }) {
  const view = e ? entryView(e) : { summary: null, items: [] };
  const rows = [...view.items, ...Array.from({ length: Math.max(e ? 2 : 4, 5 - view.items.length) }, () => ({ text: "", why: "" }))].slice(0, LIMITS.items);
  return (
    <>
      <div className="formgrid">
        <label className="field">Date<input type="date" name="day" required defaultValue={e?.day ?? today} max={today} /></label>
        <label className="field">Type of work<select name="category" defaultValue={e?.category ?? "SEO"}>{WORK_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      </div>
      <label className="field">Title<input name="title" required maxLength={LIMITS.title} defaultValue={e?.title ?? ""} placeholder="e.g. Rebuilt the Washington and Union town pages" /></label>
      <label className="field">Why (optional, one sentence)<input name="details" maxLength={600} defaultValue={view.summary ?? ""} placeholder="e.g. To rank for roofing searches in Washington and Union" /></label>
      <div className="wl-rows">
        <div className="wl-row head"><span>What we did</span><span>Why (optional)</span></div>
        {rows.map((it, i) => (
          <div className="wl-row" key={i}>
            <input name={`item_${i}`} maxLength={LIMITS.item} defaultValue={it.text} placeholder={i === 0 ? "e.g. Fixed the service-area map labels" : ""} aria-label={`Item ${i + 1}`} />
            <input name={`why_${i}`} maxLength={LIMITS.why} defaultValue={it.why ?? ""} placeholder={i === 0 ? "e.g. A dot labeled Washington was at Union" : ""} aria-label={`Why, item ${i + 1}`} />
          </div>
        ))}
        <span className="vsub" style={{ margin: 0, fontSize: 12.5 }}>Each line shows as a checked box. Leave extra lines blank; save and edit to add more.</span>
      </div>
      <label className="field">Link (optional)<input name="url" maxLength={LIMITS.url} defaultValue={e?.url ?? ""} placeholder="https://..." /></label>
      <label className="filters" style={{ fontSize: 14 }}><input type="checkbox" name="visible" defaultChecked={e ? e.clientVisible : true} /> Show in the client&apos;s PDF</label>
    </>
  );
}

export default async function WorkLog({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<{ from?: string; to?: string; e?: string; saved?: string }> }) {
  const { clientId } = await params;
  const sp = await searchParams;
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  const r = resolveRange(sp.from, sp.to, client.timezone);
  const range = { from: r.from, to: r.to };
  const rows = await listEntries(client.id, range);
  const ids = [...new Set(rows.flatMap((x) => [x.createdBy, x.updatedBy]).filter((x): x is string => !!x))];
  const people = ids.length ? await db.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, ids)) : [];
  const who = (id: string | null) => { const p = people.find((x) => x.id === id); return p ? (p.name || p.email) : null; };
  const base = `/c/${client.id}/log`;
  const thisMonth = r.today.slice(0, 7), lastMonth = shiftMonth(thisMonth, -1);
  const lastMonthEnd = shiftDay(`${thisMonth}-01`, -1);
  const quick = [
    { label: "This month", from: `${thisMonth}-01`, to: r.today },
    { label: "Last month", from: `${lastMonth}-01`, to: lastMonthEnd },
    { label: "Last 90 days", from: shiftDay(r.today, -89), to: r.today },
  ];
  const visibleCount = rows.filter((x) => x.clientVisible).length;
  const pdf = `${base}/pdf?from=${r.from}&to=${r.to}`;

  return (
    <ClientShell client={client} active="log" isAgency={user.isAgency}>
      <div><h1 className="vt">Work log</h1><p className="vsub">A dated record of what we did for {client.name}. The team adds entries here and the SEO agent adds its own. Team only; the client sees it only as the PDF you send.</p></div>

      <section className="panel">
        <form method="get" action={base} className="filters">
          <label className="field">From<input type="date" name="from" defaultValue={r.from} /></label>
          <label className="field">To<input type="date" name="to" defaultValue={r.to} /></label>
          <button className="btn ghost" type="submit" style={{ alignSelf: "end" }}>Show</button>
          {quick.map((q) => <Link key={q.label} className={`pill${q.from === r.from && q.to === r.to ? " on" : ""}`} style={{ alignSelf: "end" }} href={`${base}?from=${q.from}&to=${q.to}`}>{q.label}</Link>)}
          <span style={{ flex: 1 }} />
          <a className="btn" style={{ alignSelf: "end" }} href={`${pdf}&print=1`} target="_blank" rel="noreferrer">Download PDF</a>
        </form>
        <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>The PDF covers {rangeLabel(r.from, r.to)} and includes {visibleCount} of {rows.length} entr{rows.length === 1 ? "y" : "ies"} (the ones marked &quot;show in the client&apos;s PDF&quot;). It opens your browser&apos;s print window: choose <b>Save as PDF</b>. <a href={pdf} target="_blank" rel="noreferrer">Preview it first</a>.</p>
      </section>

      <section className="panel">
        {sp.e && <p className="err">{sp.e}</p>}
        {sp.saved && <p className="vsub" style={{ margin: 0 }}>Saved.</p>}
        <details open={!!sp.e}>
          <summary className="ph" style={{ cursor: "pointer" }}><h2>+ Add an entry</h2><span>a title, then a checklist of what we did and why</span></summary>
        <form action={addAction.bind(null, client.id, range)} style={{ display: "grid", gap: 10, marginTop: 10 }}>
          <EntryFields today={r.today} />
          <div><SubmitButton className="btn" type="submit">Add to log</SubmitButton></div>
        </form>
        </details>
      </section>

      <section className="panel">
        <div className="ph"><h2>{rangeLabel(r.from, r.to)}</h2><span>{rows.length} entr{rows.length === 1 ? "y" : "ies"}</span></div>
        {rows.length === 0 ? <p className="empty">Nothing logged in this range yet.</p> : (
          <div className="wl">
            {rows.map((e) => {
              const v = entryView(e);
              return (
                <details className="wl-entry" key={e.id}>
                  <summary>
                    <span className="wl-chev" aria-hidden="true">›</span>
                    <span className="wl-title"><b>{e.title}</b>{!e.clientVisible && <span className="st lost">internal</span>}</span>
                    <span className="wl-meta"><span className="wl-tag">{e.category}</span><span>{dayLabel(e.day)}</span>{v.items.length > 0 && <span>{v.items.length} item{v.items.length === 1 ? "" : "s"}</span>}</span>
                  </summary>
                  <WorkChecklist summary={v.summary} items={v.items} url={e.url} />
                  <div className="wl-foot">
                    <span>Added by {e.source === "agent" ? "SEO agent" : (who(e.createdBy) ?? "Team")}{e.updatedBy && e.updatedBy !== e.createdBy ? `, edited by ${who(e.updatedBy) ?? "team"}` : ""}</span>
                    <details>
                      <summary>Edit</summary>
                      <form action={editAction.bind(null, client.id, e.id, range)} className="edit" style={{ marginTop: 6 }}>
                        <EntryFields e={e} today={r.today} />
                        <div className="filters">
                          <SubmitButton className="btn" type="submit">Save</SubmitButton>
                          <SubmitButton className="btn ghost" type="submit" formAction={deleteAction.bind(null, client.id, e.id, range)}>Delete entry</SubmitButton>
                        </div>
                      </form>
                    </details>
                  </div>
                </details>
              );
            })}
          </div>
        )}
      </section>
    </ClientShell>
  );
}
