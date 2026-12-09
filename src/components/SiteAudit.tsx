/** Team-only "Site health" panel on the SEO tab: the latest technical audit (DataForSEO On-Page + Lighthouse). */
import type { schema } from "@/db";
import { runAuditNow } from "@/app/c/[clientId]/rank-actions";
import { SubmitButton } from "./SubmitButton";
import { AutoRefresh } from "./AutoRefresh";
import { path } from "./Rankings";

type Audit = typeof schema.siteAudits.$inferSelect;

const MSG: Record<string, string> = {
  audstarted: "Audit started. The crawl takes about 10 to 20 minutes; this panel fills in when it's done.",
  audrunning: "An audit is already running.",
  audrecent: "The last audit is less than a day old, so it wasn't run again.",
  audfail: "DataForSEO couldn't start the audit. See the error below.",
  audnosite: "Add the client's website first.",
};
const DOMAIN_CHECKS: [string, string, boolean][] = [
  ["sitemap", "XML sitemap found", true], ["robots_txt", "robots.txt found", true], ["ssl", "HTTPS certificate", true],
  ["test_https_redirect", "HTTP redirects to HTTPS", true], ["test_www_redirect", "www and non-www agree", true], ["test_page_not_found", "Missing pages return 404", true],
];
const scoreColor = (n: number | null) => (n == null ? "var(--muted)" : n >= 90 ? "var(--good)" : n >= 50 ? "var(--warn)" : "var(--bad)");
const sec = (ms: number | null) => (ms == null ? "—" : `${(ms / 1000).toFixed(1)}s`);

export function SiteAuditPanel({ clientId, done, running, failed, e, when, connected }: {
  clientId: string; done: Audit | null; running: Audit | null; failed: Audit | null; e?: string; when: Intl.DateTimeFormat; connected: boolean;
}) {
  const s = done?.summary, sp = done?.speed;
  const issues = done?.issues ?? [];
  return (
    <section className="panel" id="audit">
      <div className="ph"><h2>Site health</h2><span>{done?.finishedAt ? <>audited {when.format(done.finishedAt)} · {s?.pagesCrawled ?? 0} pages · team only</> : "monthly technical audit · team only"}</span></div>
      {running && <AutoRefresh seconds={30} />}
      {e && MSG[e] && <p className={e === "audstarted" ? "note" : "err"}>{MSG[e]}</p>}
      {running && <p className="note">Audit running since {when.format(running.createdAt)}{running.summary?.pagesCrawled ? ` · ${running.summary.pagesCrawled} pages crawled so far` : ""}.</p>}
      {failed && !running && <p className="err">The last audit failed: {failed.error}</p>}
      {!done ? <p className="empty">{running ? "Results appear here when the crawl finishes." : "No audit yet. One runs automatically each month, or run one now."}</p> : (<>
        <div className="kpis">
          <div className="kpi"><span className="l">On-page score</span><span className="v" style={{ color: scoreColor(s?.score ?? null) }}>{s?.score != null ? Math.round(s.score) : "—"}</span><span className="d">out of 100</span></div>
          <div className="kpi"><span className="l">Mobile speed</span><span className="v" style={{ color: scoreColor(sp?.performance ?? null) }}>{sp?.performance ?? "—"}</span><span className="d">{sp ? `LCP ${sec(sp.lcpMs)} · CLS ${sp.cls ?? "—"}` : "Lighthouse, home page"}</span></div>
          <div className="kpi"><span className="l">Broken links</span><span className="v">{s?.brokenLinks ?? 0}</span><span className="d">{s?.brokenResources ? `+ ${s.brokenResources} broken images/files` : "links to missing pages"}</span></div>
          <div className="kpi"><span className="l">Issues found</span><span className="v">{issues.filter((i) => i.severity === "high").length}</span><span className="d">high · {issues.filter((i) => i.severity === "medium").length} medium · {issues.filter((i) => i.severity === "low").length} low</span></div>
        </div>
        {issues.length > 0 && (
          <div className="tbl"><table>
            <thead><tr><th>Issue</th><th>Severity</th><th className="n">Pages</th><th className="hide-s">Example</th></tr></thead>
            <tbody>{issues.slice(0, 15).map((i) => (
              <tr key={i.check}><td>{i.label}</td><td><span className="st" style={{ color: i.severity === "high" ? "var(--bad)" : i.severity === "medium" ? "var(--warn)" : "var(--muted)" }}>{i.severity}</span></td>
                <td className="n">{i.count}</td><td className="hide-s">{i.urls[0] ? <a href={i.urls[0]} target="_blank" rel="noreferrer">{path(i.urls[0]) || "/"}</a> : "—"}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        {(done.brokenLinks ?? []).length > 0 && (<>
          <p className="sect" style={{ marginTop: 8 }}>Broken links</p>
          <div className="tbl"><table><thead><tr><th>On page</th><th>Links to</th><th className="n">Status</th></tr></thead>
            <tbody>{(done.brokenLinks ?? []).slice(0, 10).map((l, i) => <tr key={i}><td>{path(l.from) || "/"}</td><td style={{ wordBreak: "break-all" }}>{l.to}</td><td className="n">{l.status ?? "—"}</td></tr>)}</tbody></table></div>
        </>)}
        {s && (
          <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>
            {DOMAIN_CHECKS.filter(([k]) => k in s.domainChecks).map(([k, label]) => `${s.domainChecks[k] ? "✓" : "✗"} ${label}`).join(" · ")}
            {s.cms ? ` · CMS: ${s.cms}` : ""}
          </p>
        )}
      </>)}
      <form action={runAuditNow.bind(null, clientId)} className="filters">
        <SubmitButton className="pill" type="submit" disabled={!connected || !!running}>Run audit now</SubmitButton>
        <span className="vsub" style={{ fontSize: 12.5 }}>Crawls up to 250 pages with DataForSEO (a few cents). The SEO agent reads this too.</span>
      </form>
    </section>
  );
}
