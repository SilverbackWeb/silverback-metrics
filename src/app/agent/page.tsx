/** Team-only: how Silverback's own AI agents (the Grok SEO agent) connect to the dashboard's SEO data. */
import Link from "next/link";
import { headers } from "next/headers";
import { desc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireAgency } from "@/lib/access";
import { REFRESH_MIN_DAYS, TOOLS, agentKeyConfigured } from "@/lib/agent";
import { Header } from "@/components/ui";

const AGENT_INSTRUCTIONS = `You have the "Silverback Metrics" connector. It holds the SEO data Silverback already collects for every client: tracked Google and Maps rankings, every keyword the site ranks for, Search Console, GA4, Maps heat maps, AI assistant visibility, and a monthly technical site audit.

Before any SEO audit, ranking check, keyword research or plan for a client:
1. Call list_clients to find the client, then get_seo_report (and get_site_audit / get_ranked_keywords for detail).
2. Use that data. Do NOT run your own DataForSEO or crawl for data the connector already has.
3. Only if a part is too old for the task (check "freshness"), call request_refresh with what = rankings, keywords, ai_visibility or audit. If it says the data is recent, use what's there.
4. For a site that isn't a client (a prospect), request_refresh with domain + what=audit, then get_site_audit with that domain after 10-20 minutes.

After you finish any work for a client (site changes, content, Business Profile updates, fixes from an audit):
5. Call add_work_log once per piece of work with the client, the date, a short title for the job ("Rebuilt the Washington and Union town pages"), an optional one-sentence summary of why, and items: 2-8 short checklist lines, each "what" we did (past tense, under ~12 words) with an optional short "why". The client sees a title with checkboxes, so no paragraphs. The team sends these to the client as a PDF, so write plainly and never include fees, prices we charge, or lead names or phone numbers. Use show_to_client=false for internal notes.
6. Before starting, get_work_log shows what was already done, so you don't repeat it.`;

export default async function AgentAccess() {
  const user = await requireAgency();
  const h = await headers();
  const base = (process.env.APP_URL ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`).replace(/\/$/, "");
  const ready = agentKeyConfigured();
  const key = ready && user.agencyRole === "agency_admin" ? process.env.AGENT_API_KEY! : null;
  const recent = await db.select({ a: schema.siteAudits, name: schema.clients.name }).from(schema.siteAudits)
    .leftJoin(schema.clients, eq(schema.siteAudits.clientId, schema.clients.id))
    .where(eq(schema.siteAudits.requestedBy, "agent")).orderBy(desc(schema.siteAudits.createdAt)).limit(10);
  const logged = await db.select({ e: schema.workLog, name: schema.clients.name }).from(schema.workLog)
    .innerJoin(schema.clients, eq(schema.workLog.clientId, schema.clients.id))
    .where(eq(schema.workLog.source, "agent")).orderBy(desc(schema.workLog.createdAt)).limit(10);
  const when = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <>
      <Header title="Silverback Metrics" sub="Agent access" initials="SB" right={<Link className="pill" href="/">All clients</Link>} />
      <main className="gut"><div className="wrap view">
        <div><h1 className="vt">Agent access</h1><p className="vsub">Let Silverback&apos;s own AI agents (like the Grok SEO agent) read every client&apos;s SEO data from here, so they don&apos;t pay for a second audit or ranking check, and record the work they do in each client&apos;s work log. Team only. Never shows lead contact details or Silverback&apos;s fees.</p></div>

        {!ready ? <section className="panel"><p className="err">The agent key isn&apos;t set yet (Worker secret AGENT_API_KEY).</p></section> : (<>
          <section className="panel">
            <div className="ph"><h2>1. Add the connector in Grok</h2><span>MCP</span></div>
            <p className="note">In Grok, open <a href="https://grok.com/connectors" target="_blank" rel="noreferrer">grok.com/connectors</a>, choose <b>New Connector</b>, then <b>Custom</b>, name it <b>Silverback Metrics</b>, and paste this URL. The key is part of the URL, so no other sign-in is needed. Treat it like a password.</p>
            {key ? <pre className="snip">{`${base}/api/agent/mcp/${key}`}</pre> : <p className="err">Only an agency admin can see the key.</p>}
            <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>If a tool asks for a URL and a header instead: URL <code>{base}/api/agent/mcp</code> with header <code>Authorization: Bearer KEY</code>.</p>
          </section>

          <section className="panel">
            <div className="ph"><h2>2. Tell the agent to use it first</h2><span>paste into the agent&apos;s instructions</span></div>
            <pre className="snip">{AGENT_INSTRUCTIONS}</pre>
          </section>

          <section className="panel">
            <div className="ph"><h2>What the agent can do</h2><span>{TOOLS.length} tools</span></div>
            <div className="tbl"><table><tbody>{TOOLS.map((t) => <tr key={t.name}><td><b>{t.name}</b></td><td>{t.description}</td></tr>)}</tbody></table></div>
            <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>Fresh checks the agent can ask for, and how old the data must be first: rankings {REFRESH_MIN_DAYS.rankings} day, keyword snapshot {REFRESH_MIN_DAYS.keywords} days, AI answers {REFRESH_MIN_DAYS.ai_visibility} days, site audit {REFRESH_MIN_DAYS.audit} days (prospect audits: 5 a day). Heat maps stay monthly.</p>
            <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>Plain HTTP instead of MCP: <code>POST {base}/api/agent/v1/&lt;tool&gt;</code> with the same Bearer key and JSON arguments. OpenAPI spec: <a href={`${base}/api/agent/v1/openapi.json`}>{base}/api/agent/v1/openapi.json</a>.</p>
          </section>
        </>)}

        <section className="panel">
          <div className="ph"><h2>Work the agent logged</h2><span>latest 10 · each client&apos;s Work log tab has the full list</span></div>
          {logged.length === 0 ? <p className="empty">None yet.</p> : (
            <div className="tbl"><table><thead><tr><th>Client</th><th>Date</th><th>What was done</th></tr></thead>
              <tbody>{logged.map(({ e, name }) => <tr key={e.id}><td><Link href={`/c/${e.clientId}/log`}>{name}</Link></td><td style={{ whiteSpace: "nowrap" }}>{e.day}</td><td>{e.title}</td></tr>)}</tbody></table></div>
          )}
        </section>

        <section className="panel">
          <div className="ph"><h2>Audits the agent asked for</h2><span>latest 10</span></div>
          {recent.length === 0 ? <p className="empty">None yet.</p> : (
            <div className="tbl"><table><thead><tr><th>Site</th><th>Started</th><th>Status</th><th className="n">Score</th></tr></thead>
              <tbody>{recent.map(({ a, name }) => <tr key={a.id}><td>{name ?? `${a.domain} (prospect)`}</td><td>{when.format(a.createdAt)}</td><td>{a.status}{a.error ? `: ${a.error}` : ""}</td><td className="n">{a.summary?.score != null && a.status === "done" ? Math.round(a.summary.score) : "—"}</td></tr>)}</tbody></table></div>
          )}
        </section>
      </div></main>
    </>
  );
}
