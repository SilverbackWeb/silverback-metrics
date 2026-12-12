/**
 * AI visibility: does the client show up when people ask ChatGPT, Gemini and Perplexity for a business like theirs,
 * and how does that compare with their competitors? Checked monthly through DataForSEO's LLM Responses API
 * (Silverback's DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD). Parsers and scoring are pure and unit-tested.
 *
 * Cost control: at most MAX_AI_PROMPTS prompts per client, each asked once per engine, once a month
 * (about 3 cents per answer with web search, so well under $1 per client per month).
 */
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { cleanDomain } from "./util";
import { dfsPost } from "./dataforseo";
import { clientDomain, todayIso } from "./seo";
import { aiAssistant } from "./ai-sources";
import { monthRange } from "./reports";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const MAX_AI_PROMPTS = 8;
export const MAX_AI_COMPETITORS = 6;
const DAY = 864e5;
/** How often each client's prompts are re-asked. */
export const AI_CHECK_EVERY_DAYS = 30;

export type AiEngine = { key: string; label: string; path: string; task: (prompt: string, model?: string) => Json };

/** Model names can be changed without a deploy via AI_MODEL_CHATGPT / AI_MODEL_GEMINI / AI_MODEL_PERPLEXITY secrets. */
export const AI_ENGINES: AiEngine[] = [
  {
    key: "chatgpt", label: "ChatGPT", path: "ai_optimization/chat_gpt/llm_responses/live",
    task: (p, m) => ({ user_prompt: p, model_name: m || process.env.AI_MODEL_CHATGPT || "gpt-4o-mini", web_search: true, web_search_country_iso_code: "US", max_output_tokens: 1500 }),
  },
  {
    key: "gemini", label: "Gemini", path: "ai_optimization/gemini/llm_responses/live",
    task: (p, m) => ({ user_prompt: p, model_name: m || process.env.AI_MODEL_GEMINI || "gemini-2.5-flash", web_search: true, max_output_tokens: 1500 }),
  },
  {
    key: "perplexity", label: "Perplexity", path: "ai_optimization/perplexity/llm_responses/live",
    task: (p, m) => ({ user_prompt: p, model_name: m || process.env.AI_MODEL_PERPLEXITY || "sonar", web_search_country_iso_code: "US", max_output_tokens: 1500 }),
  },
];
/**
 * Providers retire model names, and DataForSEO then answers "Invalid Field: 'model_name'". When that happens, pick a
 * current model from DataForSEO's free models list: one with web search, preferring "flash"/"mini"/"sonar" (cheap),
 * skipping previews and "lite", newest version first.
 */
export function pickModel(models: Json[], engine: string): string | null {
  // Newer models (Gemini 2.5 and later) are all "reasoning" models, so those are allowed; plain ones win a tie.
  const ok = models.filter((m) => m?.web_search_supported && typeof m.model_name === "string" && !/preview|lite|latest|-\d{3}$|\d{4}-\d{2}-\d{2}/.test(m.model_name));
  const want = engine === "gemini" ? /flash/ : engine === "chatgpt" ? /mini/ : /^sonar$|sonar/;
  const ver = (n: string) => Number((n.match(/(\d+(?:\.\d+)?)/) ?? [0, 0])[1]);
  const ranked = [...ok].sort((a, b) => Number(want.test(b.model_name)) - Number(want.test(a.model_name)) || ver(b.model_name) - ver(a.model_name) || Number(!!a.reasoning) - Number(!!b.reasoning));
  return ranked[0]?.model_name ?? null;
}

async function currentModel(engine: AiEngine): Promise<string | null> {
  const login = process.env.DATAFORSEO_LOGIN, pw = process.env.DATAFORSEO_PASSWORD;
  const res = await fetch(`https://api.dataforseo.com/v3/${engine.path.replace(/\/live$/, "/models")}`, { headers: { authorization: `Basic ${btoa(`${login}:${pw}`)}` } });
  if (!res.ok) { console.error(`AI check: ${engine.key} models list HTTP ${res.status}`); return null; }
  const body = (await res.json()) as Json;
  const list = (body.tasks?.[0]?.result ?? []) as Json[];
  const picked = pickModel(list, engine.key);
  console.log(`AI check: ${engine.key} model fallback picked ${picked ?? "nothing"} from ${list.length} models`, list.map((m) => `${m.model_name}${m.web_search_supported ? "" : "(no search)"}${m.reasoning ? "(r)" : ""}`).join(", ").slice(0, 1500));
  return picked;
}

export const engineLabel = (k: string) => AI_ENGINES.find((e) => e.key === k)?.label ?? k;

// ---------- parsing and scoring (pure) ----------

/** The answer text and every URL it cites, from an LLM Responses result. */
export function parseLlmAnswer(result: Json): { text: string; urls: string[] } {
  const texts: string[] = [];
  const urls: string[] = [];
  for (const it of (result.items ?? []) as Json[]) {
    if (it?.type !== "message") continue;
    for (const sec of (it.sections ?? []) as Json[]) {
      if (typeof sec?.text === "string") texts.push(sec.text);
      for (const a of (sec.annotations ?? []) as Json[]) {
        const u = a?.direct_url || a?.url;
        if (typeof u === "string") urls.push(u);
      }
    }
  }
  const text = texts.join("\n\n");
  for (const m of text.matchAll(/https?:\/\/[^\s)\]>"']+/g)) urls.push(m[0]);
  return { text, urls: [...new Set(urls)] };
}

/** Lowercase, "&" -> "and", punctuation -> spaces, padded so " name " matches whole words only. */
export function norm(s: string) {
  return ` ${s.toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim()} `;
}

const SUFFIXES = /\b(llc|l l c|inc|incorporated|co|company|corp|corporation|ltd|pllc)\b/g;

/** Names to look for: the business name (with and without "LLC" etc.) and the website's name ("exceptionalelectric"). */
export function brandNames(names: (string | null | undefined)[], domain: string | null) {
  const out = new Set<string>();
  for (const n of names) {
    if (!n?.trim()) continue;
    const a = norm(n);
    out.add(a);
    const b = ` ${a.replace(SUFFIXES, " ").replace(/^ the /, " ").replace(/\s+/g, " ").trim()} `;
    if (b.trim().length >= 4) out.add(b);
  }
  const root = domain ? cleanDomain(domain).split(".")[0] : "";
  if (root.length >= 6) out.add(` ${root} `);
  return [...out].filter((n) => n.trim().length >= 3);
}

export type Brand = { name: string; names: string[]; domain: string | null };

const hostOf = (u: string) => { try { return cleanDomain(new URL(u).hostname); } catch { return null; } };
const onSite = (host: string | null, domain: string | null) => {
  if (!host || !domain) return false;
  const d = cleanDomain(domain);
  return host === d || host.endsWith(`.${d}`);
};

export type Analysis = {
  mentioned: boolean; cited: boolean; rank: number | null;
  competitors: string[]; sources: string[];
};

/**
 * Who an answer mentions. A brand counts as mentioned if its name (or website name) appears in the text, or its site is
 * cited. Rank is the client's place among the tracked businesses in the order they first appear (1 = named first).
 */
export function analyzeAnswer(answer: { text: string; urls: string[] }, client: Brand, competitors: Brand[]): Analysis {
  const t = norm(answer.text);
  const hosts = answer.urls.map(hostOf).filter((h): h is string => !!h);
  const first = (b: Brand) => {
    let at = Infinity;
    for (const n of b.names) {
      // Whole words only; a website name ("ExceptionalElectric.com") normalizes to " exceptionalelectric com ".
      const i = t.indexOf(n);
      if (i >= 0) at = Math.min(at, i);
    }
    const cited = hosts.some((h) => onSite(h, b.domain));
    if (at === Infinity && cited) at = t.length; // cited only: counts, but after anyone named in the text
    return { at, cited };
  };
  const me = first(client);
  const others = competitors.map((c) => ({ c, ...first(c) }));
  const mentioned = me.at !== Infinity;
  const rank = mentioned ? 1 + others.filter((o) => o.at < me.at).length : null;
  const sources: string[] = [];
  for (const h of hosts) if (!sources.includes(h)) sources.push(h);
  return { mentioned, cited: me.cited, rank, competitors: others.filter((o) => o.at !== Infinity).map((o) => o.c.name), sources: sources.slice(0, 10) };
}

/** "Name | domain.com" or "Name" per line -> competitors (deduped, capped). */
export function parseCompetitors(text: string) {
  const out: { name: string; domain: string | null }[] = [];
  for (const line of text.split("\n")) {
    const [rawName, rawDomain] = line.split("|").map((s) => s.trim());
    if (!rawName) continue;
    const looksLikeDomain = !rawDomain && /^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(rawName.replace(/^https?:\/\//, ""));
    const domain = rawDomain ? cleanDomain(rawDomain) : looksLikeDomain ? cleanDomain(rawName) : null;
    const name = looksLikeDomain ? cleanDomain(rawName) : rawName.slice(0, 80);
    if (!out.some((c) => c.name.toLowerCase() === name.toLowerCase())) out.push({ name, domain: domain || null });
  }
  return out.slice(0, MAX_AI_COMPETITORS);
}

export function parsePrompts(text: string) {
  return [...new Set(text.split("\n").map((s) => s.trim().replace(/\s+/g, " ").slice(0, 300)).filter((s) => s.length >= 4))].slice(0, MAX_AI_PROMPTS);
}

/** Starter prompts from the tracked keywords and rank locations, e.g. "Who is the best electrician in Kirkwood, Missouri?" */
export function suggestPrompts(keywords: string[], locations: string[]) {
  const place = (locations[0] ?? "").split(",").slice(0, 2).join(", ");
  return keywords.slice(0, 4).map((k) => {
    const hasPlace = place && !k.toLowerCase().includes(place.split(",")[0].toLowerCase());
    return `Who is the best ${k.replace(/\bnear me\b/i, "").trim()}${hasPlace ? ` in ${place}` : ""}? Recommend a few companies.`;
  });
}

export type AnswerRow = { promptId: string; engine: string; mentioned: boolean; cited: boolean; rank: number | null; competitors: string[]; error: string | null };

/**
 * Share of voice across one check: of all the times the client or a tracked competitor was mentioned, the client's share.
 * Answers that errored are left out.
 */
export function shareOfVoice(rows: AnswerRow[], competitorNames: string[]) {
  const ok = rows.filter((r) => !r.error);
  const mine = ok.filter((r) => r.mentioned).length;
  const per = competitorNames.map((name) => ({ name, mentions: ok.filter((r) => r.competitors.includes(name)).length }));
  const all = mine + per.reduce((a, c) => a + c.mentions, 0);
  return {
    answers: ok.length, mentioned: mine, cited: ok.filter((r) => r.cited).length,
    mentionRate: ok.length ? mine / ok.length : null,
    share: competitorNames.length && all ? mine / all : null,
    competitors: per.map((c) => ({ ...c, share: all ? c.mentions / all : 0 })).sort((a, b) => b.mentions - a.mentions),
  };
}

// ---------- running checks ----------

/** Ask every engine every prompt for one client, and save what came back. */
export async function runAiCheck(clientId: string) {
  const [client] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)).limit(1);
  if (!client) return;
  const prompts = (await db.select().from(schema.aiPrompts).where(eq(schema.aiPrompts.clientId, client.id)).orderBy(schema.aiPrompts.createdAt)).slice(0, MAX_AI_PROMPTS);
  if (!prompts.length) return;
  const domain = await clientDomain(client.id, client.website);
  const me: Brand = { name: client.name, names: brandNames([client.name, client.gbpName], domain), domain };
  const comps: Brand[] = client.aiCompetitors.map((c) => ({ name: c.name, names: brandNames([c.name], c.domain), domain: c.domain }));
  const day = todayIso();
  // If an engine's model name was retired, look up a current one once (free) and use it for every prompt.
  const models = new Map<string, Promise<string | null>>();
  const ask = async (e: AiEngine, prompt: string) => {
    const m = models.has(e.key) ? await models.get(e.key)! : undefined;
    try { return await dfsPost(e.path, e.task(prompt, m ?? undefined)); }
    catch (x) {
      if (m !== undefined || !/model_name/i.test((x as Error).message)) throw x;
      if (!models.has(e.key)) models.set(e.key, currentModel(e).catch(() => null));
      const next = await models.get(e.key)!;
      if (!next) throw new Error(`${(x as Error).message} (no current ${e.label} model with web search found to switch to)`);
      return dfsPost(e.path, e.task(prompt, next));
    }
  };
  const jobs = prompts.flatMap((p) => AI_ENGINES.map((e) => ({ p, e })));
  const rows = await Promise.all(jobs.map(async ({ p, e }) => {
    const base = { promptId: p.id, clientId: client.id, day, engine: e.key, checkedAt: new Date() };
    try {
      const answer = parseLlmAnswer(await ask(e, p.prompt));
      if (!answer.text.trim()) throw new Error("empty answer");
      return { ...base, ...analyzeAnswer(answer, me, comps), answer: answer.text.slice(0, 6000), error: null };
    } catch (x) {
      return { ...base, mentioned: false, cited: false, rank: null, competitors: [], sources: [], answer: null, error: (x as Error).message.slice(0, 300) };
    }
  }));
  await db.insert(schema.aiAnswers).values(rows).onConflictDoUpdate({
    target: [schema.aiAnswers.promptId, schema.aiAnswers.day, schema.aiAnswers.engine],
    set: { mentioned: sql`excluded.mentioned`, cited: sql`excluded.cited`, rank: sql`excluded.rank`, competitors: sql`excluded.competitors`,
      sources: sql`excluded.sources`, answer: sql`excluded.answer`, error: sql`excluded.error`, checkedAt: sql`excluded.checked_at` },
  });
  const failed = [...new Set(rows.filter((r) => r.error).map((r) => `${engineLabel(r.engine)}: ${r.error}`))];
  await db.update(schema.clients).set({ aiCheckedAt: new Date(), aiCheckError: failed.length ? failed.join(" · ").slice(0, 500) : null }).where(eq(schema.clients.id, client.id));
  return { answers: rows.length, failed: rows.filter((r) => r.error).length };
}

/** Daily cron: run the AI check for one client whose last one is a month old (or never ran). */
export async function aiDue() {
  const hasPrompts = sql`exists (select 1 from ${schema.aiPrompts} where ${schema.aiPrompts.clientId} = ${schema.clients.id})`;
  const [due] = await db.select({ id: schema.clients.id }).from(schema.clients)
    .where(and(hasPrompts, or(isNull(schema.clients.aiCheckedAt), lt(schema.clients.aiCheckedAt, new Date(Date.now() - AI_CHECK_EVERY_DAYS * DAY)))))
    .orderBy(sql`${schema.clients.aiCheckedAt} asc nulls first`).limit(1); // never-checked clients first
  if (!due) return null;
  await runAiCheck(due.id);
  return due.id;
}

// ---------- reading for the dashboard ----------

/** GA4 visits from AI assistants in a month: by assistant and by landing page. */
export async function aiVisitsInMonth(clientId: string, ym: string, tz: string) {
  const { start, end } = monthRange(ym, tz);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const where = and(eq(schema.ga4AiDaily.clientId, clientId), gte(schema.ga4AiDaily.day, day(start)), lt(schema.ga4AiDaily.day, day(end)));
  const [byAssistant, byPage] = await Promise.all([
    db.select({ assistant: schema.ga4AiDaily.assistant, sessions: sql<number>`sum(${schema.ga4AiDaily.sessions})::int`, engaged: sql<number>`sum(${schema.ga4AiDaily.engagedSessions})::int`, keyEvents: sql<number>`sum(${schema.ga4AiDaily.keyEvents})::float8` })
      .from(schema.ga4AiDaily).where(where).groupBy(schema.ga4AiDaily.assistant).orderBy(desc(sql`sum(${schema.ga4AiDaily.sessions})`)),
    db.select({ page: schema.ga4AiDaily.landingPage, sessions: sql<number>`sum(${schema.ga4AiDaily.sessions})::int`, keyEvents: sql<number>`sum(${schema.ga4AiDaily.keyEvents})::float8` })
      .from(schema.ga4AiDaily).where(where).groupBy(schema.ga4AiDaily.landingPage).orderBy(desc(sql`sum(${schema.ga4AiDaily.sessions})`)).limit(8),
  ]);
  return { byAssistant, byPage, sessions: byAssistant.reduce((a, r) => a + r.sessions, 0) };
}

/** Which assistant sent a lead (from its utm_source or referrer), for leads in the ai_assistant channel. */
export function leadAssistant(l: { utmSource: string | null; referrer: string | null; lastTouch?: unknown }) {
  const t = (l.lastTouch ?? {}) as { utm_source?: string; referrer?: string };
  return aiAssistant(l.utmSource) ?? aiAssistant(l.referrer) ?? aiAssistant(t.utm_source) ?? aiAssistant(t.referrer) ?? "other";
}

/**
 * The latest AI check on or before the end of the month (and the one before it, for the change), with prompts.
 * asOf ("YYYY-MM-DD", exclusive) limits it to checks before that day.
 */
export async function aiChecks(clientId: string, asOf?: string) {
  const days = await db.selectDistinct({ day: schema.aiAnswers.day }).from(schema.aiAnswers)
    .where(and(eq(schema.aiAnswers.clientId, clientId), asOf ? lt(schema.aiAnswers.day, asOf) : undefined))
    .orderBy(desc(schema.aiAnswers.day)).limit(2);
  if (!days.length) return null;
  const prompts = await db.select().from(schema.aiPrompts).where(eq(schema.aiPrompts.clientId, clientId)).orderBy(schema.aiPrompts.createdAt);
  const rows = await db.select().from(schema.aiAnswers)
    .where(and(eq(schema.aiAnswers.clientId, clientId), inArray(schema.aiAnswers.day, days.map((d) => d.day))));
  const now = rows.filter((r) => r.day === days[0].day), prev = days[1] ? rows.filter((r) => r.day === days[1].day) : null;
  return { day: days[0].day, prevDay: days[1]?.day ?? null, now, prev, prompts };
}

/** AI Overview results for tracked keywords: latest organic check per keyword and location, before asOf. */
export async function aiOverviews(clientId: string, asOf?: string) {
  const kws = await db.select().from(schema.rankKeywords).where(eq(schema.rankKeywords.clientId, clientId));
  if (!kws.length) return [];
  const res = await db.select().from(schema.rankResults)
    .where(and(inArray(schema.rankResults.keywordId, kws.map((k) => k.id)), eq(schema.rankResults.engine, "organic"),
      sql`${schema.rankResults.aiOverview} is not null`, asOf ? lt(schema.rankResults.day, asOf) : undefined))
    .orderBy(desc(schema.rankResults.day));
  const seen = new Set<string>();
  const out: { keyword: string; location: string; day: string; shown: boolean; cited: boolean; citedUrl: string | null; sources: string[] }[] = [];
  for (const r of res) {
    const k = `${r.keywordId}|${r.location}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ keyword: kws.find((x) => x.id === r.keywordId)!.keyword, location: r.location, day: r.day, shown: !!r.aiOverview, cited: !!r.aiCited, citedUrl: r.aiCitedUrl, sources: r.aiSources ?? [] });
  }
  return out.sort((a, b) => Number(b.cited) - Number(a.cited) || Number(b.shown) - Number(a.shown) || a.keyword.localeCompare(b.keyword));
}

/** Question-style Search Console queries (last 28 days), the kind AI Overviews and assistants tend to answer. */
export async function questionQueries(clientId: string) {
  return db.select().from(schema.gscTop).where(and(eq(schema.gscTop.clientId, clientId), eq(schema.gscTop.kind, "question")))
    .orderBy(desc(schema.gscTop.impressions)).limit(15);
}
