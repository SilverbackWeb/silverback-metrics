/**
 * "AI visibility" panels for Overview and the monthly report:
 *  - visits (GA4) and leads (our tracking) from AI assistants, with what those leads are worth,
 *  - whether ChatGPT, Gemini and Perplexity name the client for the prompts on the Setup tab, vs competitors,
 *  - whether Google's AI Overviews cite the client's site for the tracked keywords,
 *  - question-style Google searches (Search Console), the kind AI answers.
 * Nothing here involves costs, so it is the same for the team and client logins.
 */
import type { Client } from "@/lib/access";
import { aiLabel } from "@/lib/ai-sources";
import { AI_ENGINES, aiChecks, aiOverviews, aiVisitsInMonth, leadAssistant, questionQueries, shareOfVoice } from "@/lib/ai-visibility";
import { currentMonth, money, monthLabel, monthRange, pathOf, pctChange, shiftMonth, summarize } from "@/lib/reports";
import { Delta } from "@/components/ui";

type Lead = Parameters<typeof summarize>[0][number] & { utmSource: string | null; referrer: string | null; lastTouch?: unknown };

export async function loadAiVisibility(client: Client, ym: string, leads: Lead[]) {
  const tz = client.timezone;
  const now = currentMonth(tz);
  const asOf = ym === now ? undefined : monthRange(ym, tz).end.toISOString().slice(0, 10);
  const recent = ym === now || ym === shiftMonth(now, -1); // Search Console questions cover the last 28 days only
  const [visits, prevVisits, checks, overviews, questions] = await Promise.all([
    aiVisitsInMonth(client.id, ym, tz), aiVisitsInMonth(client.id, shiftMonth(ym, -1), tz),
    aiChecks(client.id, asOf), aiOverviews(client.id, asOf), recent ? questionQueries(client.id) : Promise.resolve([]),
  ]);
  const aiLeads = leads.filter((l) => l.channel === "ai_assistant");
  return { ym, visits, prevSessions: prevVisits.sessions, aiLeads, checks, overviews, questions, competitors: client.aiCompetitors.map((c) => c.name), clientName: client.name };
}

type Data = Awaited<ReturnType<typeof loadAiVisibility>>;
const n = (v: number) => v.toLocaleString("en-US");
const pctOf = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);

export function AiVisibility({ data, showAnswers = false }: { data: Data; showAnswers?: boolean }) {
  const { visits, aiLeads, checks, overviews, questions, competitors } = data;
  const s = summarize(aiLeads);
  const prevName = monthLabel(shiftMonth(data.ym, -1)).split(" ")[0];
  const shown = overviews.filter((o) => o.shown), cited = overviews.filter((o) => o.cited);
  const sov = checks ? shareOfVoice(checks.now, competitors) : null;
  const prevSov = checks?.prev ? shareOfVoice(checks.prev, competitors) : null;
  const hasVisits = visits.sessions > 0 || data.prevSessions > 0;
  if (!hasVisits && !s.leads && !checks && !shown.length && !questions.length) return null;

  // Visits and leads per assistant, merged.
  const keys = [...new Set([...visits.byAssistant.map((v) => v.assistant), ...aiLeads.map((l) => leadAssistant(l))])];
  const perAssistant = keys.map((k) => {
    const v = visits.byAssistant.find((x) => x.assistant === k);
    const ls = summarize(aiLeads.filter((l) => leadAssistant(l) === k));
    return { k, sessions: v?.sessions ?? 0, engaged: v?.engaged ?? 0, keyEvents: v?.keyEvents ?? 0, leads: ls.leads, wonCents: ls.wonCents, pipelineCents: ls.pipelineCents };
  }).sort((a, b) => b.leads - a.leads || b.sessions - a.sessions);
  const checkedOn = checks ? new Date(`${checks.day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : null;
  const best = perAssistant.find((a) => a.leads > 0);

  return (
    <section className="panel" aria-label="AI visibility">
      <div className="ph"><h2>AI visibility</h2><span>ChatGPT, Gemini, Perplexity, Copilot, Claude and Google&apos;s AI Overviews</span></div>
      <div className="kpis">
        <div className="kpi"><span className="l">Visits from AI assistants</span><span className="v">{hasVisits ? n(visits.sessions) : "—"}</span>
          <span className="d">{hasVisits ? <Delta pct={data.prevSessions ? pctChange(visits.sessions, data.prevSessions) : null} vs={prevName} /> : "shows once Google Analytics is connected"}</span></div>
        <div className="kpi"><span className="l">Leads from AI assistants</span><span className="v">{s.leads}</span>
          <span className="d">{s.wonCents ? `${money(s.wonCents)} won` : s.pipelineCents ? `${money(s.pipelineCents)} estimated value` : best ? `${aiLabel(best.k)} sent the most` : "calls and forms tracked to an AI assistant"}</span></div>
        <div className="kpi"><span className="l">Named in AI answers</span><span className="v">{sov ? `${sov.mentioned} of ${sov.answers}` : "—"}</span>
          <span className="d">{sov ? <>{pctOf(sov.mentionRate)} of answers{prevSov ? <> · {prevSov.mentioned} of {prevSov.answers} last check</> : ""}</> : "checked monthly once prompts are set"}</span></div>
        <div className="kpi"><span className="l">{sov?.share != null ? "AI share of voice" : "Cited in Google AI Overviews"}</span>
          <span className="v">{sov?.share != null ? pctOf(sov.share) : shown.length ? `${cited.length} of ${shown.length}` : "—"}</span>
          <span className="d">{sov?.share != null ? <>vs {competitors.length} competitor{competitors.length === 1 ? "" : "s"}{prevSov?.share != null ? <> · {pctOf(prevSov.share)} last check</> : ""}</>
            : shown.length ? "tracked searches that show an AI Overview" : "checked weekly with rankings"}</span></div>
      </div>

      {perAssistant.length > 0 && (
        <div className="tbl"><table><thead><tr><th>AI assistant</th>{hasVisits && <><th className="n">Visits</th><th className="n hide-s">Engaged</th><th className="n hide-s">Key events</th></>}<th className="n">Leads</th><th className="n">Value</th></tr></thead>
          <tbody>{perAssistant.map((a) => <tr key={a.k}><td>{aiLabel(a.k)}</td>
            {hasVisits && <><td className="n">{n(a.sessions)}</td><td className="n hide-s">{n(a.engaged)}</td><td className="n hide-s">{n(Math.round(a.keyEvents))}</td></>}
            <td className="n">{a.leads}</td><td className="n">{a.wonCents ? `${money(a.wonCents)} won` : a.pipelineCents ? money(a.pipelineCents) : "—"}</td></tr>)}</tbody></table></div>
      )}

      {checks && (
        <>
          <div className="ph"><h2 style={{ fontSize: 15 }}>What AI assistants say</h2><span>asked {checkedOn} · ✓ named · # = place among the businesses named · 🔗 linked the website</span></div>
          <div className="tbl"><table><thead><tr><th>Question asked</th>{AI_ENGINES.map((e) => <th key={e.key} className="n">{e.label}</th>)}{competitors.length > 0 && <th className="hide-s">Competitors named</th>}</tr></thead>
            <tbody>{checks.prompts.filter((p) => checks.now.some((r) => r.promptId === p.id)).map((p) => {
              const rows = checks.now.filter((r) => r.promptId === p.id);
              const named = [...new Set(rows.flatMap((r) => r.competitors))];
              return (
                <tr key={p.id}>
                  <td>{p.prompt}
                    {showAnswers && (
                      <details className="noprint"><summary className="vsub" style={{ cursor: "pointer", margin: "4px 0 0" }}>Read the answers</summary>
                        {rows.map((r) => <div key={r.engine} style={{ marginTop: 8 }}><b>{AI_ENGINES.find((e) => e.key === r.engine)?.label ?? r.engine}</b>
                          <p className="vsub" style={{ whiteSpace: "pre-wrap", margin: "2px 0 0" }}>{r.error ? `Couldn't check: ${r.error}` : (r.answer ?? "").slice(0, 1500)}{(r.answer?.length ?? 0) > 1500 ? "…" : ""}</p></div>)}
                      </details>
                    )}
                  </td>
                  {AI_ENGINES.map((e) => {
                    const r = rows.find((x) => x.engine === e.key);
                    return <td key={e.key} className="n">{!r ? "—" : r.error ? <span className="vsub" title={r.error}>n/a</span> : r.mentioned
                      ? <span className="up">✓{r.rank ? ` #${r.rank}` : ""}{r.cited ? " 🔗" : ""}</span> : <span className="vsub">not named</span>}</td>;
                  })}
                  {competitors.length > 0 && <td className="hide-s">{named.length ? named.join(", ") : "—"}</td>}
                </tr>
              );
            })}</tbody></table></div>
        </>
      )}

      {sov && sov.share != null && (
        <div className="tbl"><table><thead><tr><th>Share of voice in AI answers</th><th className="hide-s" style={{ width: "30%" }}></th><th className="n">Answers naming them</th><th className="n">Share</th></tr></thead>
          <tbody>{[{ name: data.clientName, mentions: sov.mentioned, share: sov.share, me: true }, ...sov.competitors.map((c) => ({ ...c, me: false }))]
            .sort((a, b) => b.mentions - a.mentions).map((r) => (
              <tr key={r.name}><td>{r.me ? <b>{r.name}</b> : r.name}</td>
                <td className="hide-s"><div className="minibar"><i style={{ width: `${Math.round(r.share * 100)}%`, background: r.me ? "var(--c-ai_assistant)" : "var(--c-direct)" }} /></div></td>
                <td className="n">{r.mentions} of {sov.answers}</td><td className="n">{pctOf(r.share)}</td></tr>))}</tbody></table></div>
      )}

      {overviews.length > 0 && (
        <div className="tbl"><table><thead><tr><th>Google search (tracked keyword)</th><th className="n">AI Overview shown</th><th className="n">Your site cited</th><th className="hide-s">Sites it cited</th></tr></thead>
          <tbody>{overviews.slice(0, 12).map((o) => (
            <tr key={`${o.keyword}|${o.location}`}><td>{o.keyword}{o.location && <small className="vsub"> · {o.location.split(",")[0]}</small>}</td>
              <td className="n">{o.shown ? "Yes" : "No"}</td>
              <td className="n">{!o.shown ? "—" : o.cited ? <span className="up">✓ Yes</span> : <span className="down">No</span>}</td>
              <td className="hide-s">{o.sources.slice(0, 3).join(", ") || "—"}</td></tr>))}</tbody></table></div>
      )}

      {questions.length > 0 && (
        <div className="tbl"><table><thead><tr><th>Question-style Google searches (last 28 days)</th><th className="n">Clicks</th><th className="n">Times shown</th><th className="n hide-s">Avg position</th></tr></thead>
          <tbody>{questions.slice(0, 10).map((q) => <tr key={q.key}><td>{q.key}</td><td className="n">{n(q.clicks)}</td><td className="n">{n(q.impressions)}</td><td className="n hide-s">{q.position != null ? q.position.toFixed(1) : "—"}</td></tr>)}</tbody></table></div>
      )}

      {visits.byPage.length > 0 && (
        <div className="tbl"><table><thead><tr><th>Where AI visitors landed</th><th className="n">Visits</th><th className="n">Key events</th></tr></thead>
          <tbody>{visits.byPage.map((p) => <tr key={p.page}><td>{pathOf(p.page) || "/"}</td><td className="n">{n(p.sessions)}</td><td className="n">{n(Math.round(p.keyEvents))}</td></tr>)}</tbody></table></div>
      )}

      <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>
        Visits are from Google Analytics; leads are calls and forms our tracking traced to an AI assistant. AI answers vary from one ask to the next, so
        the monthly check is a snapshot, not a ranking. Google doesn&apos;t report AI Overview clicks separately in Search Console, so question-style searches
        are shown as the closest signal.
      </p>
    </section>
  );
}
