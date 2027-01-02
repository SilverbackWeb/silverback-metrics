import { SubmitButton } from "@/components/SubmitButton";
/** Team-only: install codes, automatic health checks, and logins for this client. */
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireClient, type Role } from "@/lib/access";
import { hashPassword, tempPassword } from "@/lib/password";
import { ClientShell } from "@/components/ClientShell";
import { connection, digits, googleConfigured, listAdsAccounts, listGa4Properties, listGscSites, missingGa4Scope } from "@/lib/google";
import { syncClient } from "@/lib/google-sync";
import { cleanDomain } from "@/lib/util";
import { parseEmailList } from "@/lib/alerts";
import { CHANNEL_LABELS, type Channel } from "@/lib/attribution";
import { ago, verifyChecks } from "@/lib/verify";
import { IMPORT_SOURCE, formNameFromFile, parseCsv, sheetRowsToLeads } from "@/lib/sheet-import";
import { CHANNEL_ORDER, costsForMonth, currentMonth, money, monthLabel } from "@/lib/reports";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { AI_CHECK_EVERY_DAYS, MAX_AI_COMPETITORS, MAX_AI_PROMPTS, parseCompetitors, parsePrompts, runAiCheck, suggestPrompts } from "@/lib/ai-visibility";
import { hasDataForSeo } from "@/lib/dataforseo";

const FLASH = "sbm_flash";

async function appUrl() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
}

async function addUser(clientId: string, form: FormData) {
  "use server";
  const { user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const name = String(form.get("name") ?? "").trim() || null;
  const role = String(form.get("role")) as Role | "team";
  if (!email.includes("@")) redirect(`/c/${clientId}/setup?e=email`);
  if (role === "team" && user.agencyRole !== "agency_admin") notFound();

  const [existing] = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
  let pw: string | null = null;
  let userId = existing?.id;
  if (!existing) {
    pw = tempPassword();
    const [u] = await db.insert(schema.users).values({
      email, name, passwordHash: await hashPassword(pw),
      isAgency: role === "team", agencyRole: role === "team" ? "agency_staff" : null,
    }).returning({ id: schema.users.id });
    userId = u.id;
  }
  if (role !== "team" && userId) {
    const r: Role = role === "client_viewer" ? "client_viewer" : "client_owner";
    await db.insert(schema.memberships).values({ userId, clientId, role: r })
      .onConflictDoUpdate({ target: [schema.memberships.userId, schema.memberships.clientId], set: { role: r } });
  }
  (await cookies()).set(FLASH, JSON.stringify({ email, pw }), { httpOnly: true, secure: true, sameSite: "lax", path: `/c/${clientId}/setup`, maxAge: 120 });
  redirect(`/c/${clientId}/setup`);
}

async function resetPassword(clientId: string, userId: string) {
  "use server";
  const { user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  const [m] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.clientId, clientId))).limit(1);
  if (!m) notFound();
  const pw = tempPassword();
  const [u] = await db.update(schema.users).set({ passwordHash: await hashPassword(pw) }).where(eq(schema.users.id, userId)).returning({ email: schema.users.email });
  (await cookies()).set(FLASH, JSON.stringify({ email: u.email, pw, reset: true }), { httpOnly: true, secure: true, sameSite: "lax", path: `/c/${clientId}/setup`, maxAge: 120 });
  redirect(`/c/${clientId}/setup`);
}

async function removeUser(clientId: string, userId: string) {
  "use server";
  const { user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  await db.delete(schema.memberships).where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.clientId, clientId)));
  redirect(`/c/${clientId}/setup`);
}

async function saveGoogle(clientId: string, form: FormData) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  for (const kind of ["google_ads", "gsc", "ga4"] as const) {
    if (!form.has(kind)) continue; // GA4 picker is hidden until Google is reconnected with Analytics access
    const v = String(form.get(kind) ?? "").trim();
    const ext = kind === "gsc" ? v : digits(v);
    await db.delete(schema.integrations).where(and(eq(schema.integrations.clientId, client.id), eq(schema.integrations.kind, kind)));
    if (ext) await db.insert(schema.integrations).values({ clientId: client.id, kind, externalId: ext });
    // A separate Local Services account (LSA often lives in its own Google Ads account) is a second google_ads row.
    const lsa = kind === "google_ads" ? digits(String(form.get("google_ads_lsa") ?? "")) : "";
    if (lsa && lsa !== ext) await db.insert(schema.integrations).values({ clientId: client.id, kind, externalId: lsa, config: { lsa: true } });
  }
  try { await syncClient(client.id); } catch { /* errors are saved on each integration */ }
  redirect(`/c/${clientId}/setup?g=saved#google`);
}

async function saveAlerts(clientId: string, form: FormData) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  await db.update(schema.clients).set({ alertEmails: parseEmailList(String(form.get("alertEmails") ?? "")) }).where(eq(schema.clients.id, client.id));
  redirect(`/c/${clientId}/setup?a=saved#alerts`);
}

async function importSheet(clientId: string, form: FormData) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  const file = form.get("file");
  const text = file && typeof file === "object" && "text" in file ? await file.text() : "";
  const fileName = file && typeof file === "object" && "name" in file ? String(file.name) : undefined;
  const { leads: parsed, skipped, missing } = sheetRowsToLeads(parseCsv(text), client.timezone, formNameFromFile(fileName));
  if (missing.length) redirect(`/c/${clientId}/setup?i=bad#import`);
  const [site] = await db.select({ id: schema.sites.id }).from(schema.sites).where(eq(schema.sites.clientId, client.id)).limit(1);
  // Leads that already came in live (webhook, snippet) aren't in the file under the same ID: skip a row when the
  // client already has a non-imported lead with the same email or phone within a day and a half of it.
  const live = parsed.length ? await db.select({ email: schema.leads.email, phone: schema.leads.phone, createdAt: schema.leads.createdAt })
    .from(schema.leads).where(and(eq(schema.leads.clientId, client.id), sql`${schema.leads.source} <> ${IMPORT_SOURCE}`)) : [];
  const digits = (p: string | null) => (p ?? "").replace(/\D/g, "").slice(-10);
  const leads = parsed.filter((l) => !live.some((x) => Math.abs(x.createdAt.getTime() - l.createdAt.getTime()) < 36 * 3600e3
    && ((l.email && x.email?.toLowerCase() === l.email.toLowerCase()) || (digits(l.phone).length === 10 && digits(x.phone) === digits(l.phone)))));
  let added = 0;
  for (let k = 0; k < leads.length; k += 50) {
    const rows = leads.slice(k, k + 50).map((l) => ({
      ...l, clientId: client.id, siteId: site?.id ?? null, source: IMPORT_SOURCE,
      valueCents: l.status === "spam" ? null : client.defaultFormValueCents || null,
    }));
    const done = await db.insert(schema.leads).values(rows).onConflictDoNothing().returning({ id: schema.leads.id });
    added += done.length;
  }
  redirect(`/c/${clientId}/setup?i=${added}-${parsed.length - added}-${skipped}#import`);
}

async function saveCost(clientId: string, form: FormData) {
  "use server";
  const { user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  const channel = String(form.get("channel") ?? "");
  const fromMonth = String(form.get("fromMonth") ?? "");
  const dollars = Number(String(form.get("amount") ?? "").replace(/[$,\s]/g, ""));
  if (!(channel in CHANNEL_LABELS) || !/^\d{4}-\d{2}$/.test(fromMonth) || !Number.isFinite(dollars) || dollars < 0 || dollars > 10_000_000) {
    redirect(`/c/${clientId}/setup?c=bad#costs`);
  }
  const note = String(form.get("note") ?? "").trim().slice(0, 200) || null;
  const row = { clientId, channel, fromMonth, monthlyCents: Math.round(dollars * 100), note, updatedAt: new Date() };
  await db.insert(schema.channelCosts).values(row).onConflictDoUpdate({
    target: [schema.channelCosts.clientId, schema.channelCosts.channel, schema.channelCosts.fromMonth],
    set: { monthlyCents: row.monthlyCents, note: row.note, updatedAt: row.updatedAt },
  });
  redirect(`/c/${clientId}/setup?c=saved#costs`);
}

async function removeCost(clientId: string, channel: string, fromMonth: string) {
  "use server";
  const { user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  await db.delete(schema.channelCosts).where(and(eq(schema.channelCosts.clientId, clientId), eq(schema.channelCosts.channel, channel), eq(schema.channelCosts.fromMonth, fromMonth)));
  redirect(`/c/${clientId}/setup#costs`);
}

async function syncGoogleNow(clientId: string) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  await syncClient(client.id);
  redirect(`/c/${clientId}/setup?g=synced#google`);
}

async function saveAi(clientId: string, form: FormData) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  // One input per question, and a name + website pair per competitor.
  const prompts = parsePrompts(form.getAll("prompt").map(String).join("\n"));
  const names = form.getAll("cname").map(String), sites = form.getAll("csite").map(String);
  const competitors = parseCompetitors(names.map((n, k) => {
    const name = n.trim(), site = (sites[k] ?? "").trim();
    return name && site ? `${name} | ${site}` : name || site;
  }).join("\n"));
  const existing = await db.select().from(schema.aiPrompts).where(eq(schema.aiPrompts.clientId, client.id));
  const gone = existing.filter((p) => !prompts.includes(p.prompt)).map((p) => p.id);
  const added = prompts.filter((p) => !existing.some((e) => e.prompt === p));
  if (gone.length) await db.delete(schema.aiPrompts).where(and(eq(schema.aiPrompts.clientId, client.id), inArray(schema.aiPrompts.id, gone)));
  if (added.length) await db.insert(schema.aiPrompts).values(added.map((prompt) => ({ clientId: client.id, prompt }))).onConflictDoNothing();
  // New prompts or competitors: check again tonight instead of waiting for the month to come round.
  const changed = added.length > 0 || JSON.stringify(competitors) !== JSON.stringify(client.aiCompetitors);
  await db.update(schema.clients).set({ aiCompetitors: competitors, ...(changed && prompts.length ? { aiCheckedAt: null } : {}) }).where(eq(schema.clients.id, client.id));
  redirect(`/c/${clientId}/setup?ai=saved#ai`);
}

async function checkAiNow(clientId: string) {
  "use server";
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  // Each run asks every prompt on three AI assistants (a few cents each), so at most once an hour.
  if (client.aiCheckedAt && Date.now() - client.aiCheckedAt.getTime() < 3600e3) redirect(`/c/${clientId}/setup?ai=wait#ai`);
  await db.update(schema.clients).set({ aiCheckedAt: new Date(), aiCheckError: null }).where(eq(schema.clients.id, client.id));
  const run = runAiCheck(client.id).catch(async (x) => {
    await db.update(schema.clients).set({ aiCheckError: (x as Error).message.slice(0, 300) }).where(eq(schema.clients.id, client.id));
  });
  // The answers take up to a minute or two: finish in the background on Workers, inline elsewhere (tests, dev).
  let bg = false;
  try { getCloudflareContext().ctx.waitUntil(run); bg = true; } catch { /* not on Workers */ }
  if (!bg) await run;
  redirect(`/c/${clientId}/setup?ai=started#ai`);
}

export default async function Setup({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<{ e?: string; g?: string; google?: string; a?: string; c?: string; i?: string; ai?: string }> }) {
  const { clientId } = await params;
  const { e, g, google, a, c, i, ai } = await searchParams;
  const [imported, alreadyHad, unreadable] = (i ?? "").split("-").map(Number);
  const { client, user } = await requireClient(clientId);
  if (!user.isAgency) notFound();
  const base = await appUrl();
  const sites = await db.select().from(schema.sites).where(eq(schema.sites.clientId, client.id));
  const [last] = await db.select().from(schema.leads).where(eq(schema.leads.clientId, client.id)).orderBy(desc(schema.leads.createdAt)).limit(1);
  const [withAttr] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.leads)
    .where(and(eq(schema.leads.clientId, client.id), sql`${schema.leads.lastTouch} is not null`));
  const [lastCall] = await db.select({ createdAt: schema.leads.createdAt }).from(schema.leads)
    .where(and(eq(schema.leads.clientId, client.id), eq(schema.leads.source, "callrail"))).orderBy(desc(schema.leads.createdAt)).limit(1);
  const members = await db.select({ id: schema.users.id, email: schema.users.email, name: schema.users.name, role: schema.memberships.role, lastLoginAt: schema.users.lastLoginAt })
    .from(schema.memberships).innerJoin(schema.users, eq(schema.memberships.userId, schema.users.id))
    .where(eq(schema.memberships.clientId, client.id));
  const flashRaw = (await cookies()).get(FLASH)?.value;
  let flash: { email: string; pw: string | null; reset?: boolean } | null = null;
  try { flash = flashRaw ? JSON.parse(flashRaw) : null; } catch { flash = null; }

  const col = { good: "var(--good)", warn: "var(--warn)", bad: "var(--bad)" };
  const gConfigured = googleConfigured();
  const gConn = gConfigured ? await connection() : null;
  const ints = await db.select().from(schema.integrations).where(eq(schema.integrations.clientId, client.id));
  const isLsaInt = (i: typeof ints[number]) => i.kind === "google_ads" && (i.config as { lsa?: boolean }).lsa === true;
  const adsInt = ints.find((i) => i.kind === "google_ads" && !isLsaInt(i)), lsaInt = ints.find(isLsaInt), gscInt = ints.find((i) => i.kind === "gsc"), ga4Int = ints.find((i) => i.kind === "ga4");
  const needsGa4 = !!gConn && missingGa4Scope(gConn.scopes);
  let adsAccounts: { id: string; name: string }[] = [], gscSites: string[] = [], ga4Props: { id: string; name: string }[] = [], listError: string | null = null, ga4Error: string | null = null;
  if (gConn) {
    try {
      [adsAccounts, gscSites, ga4Props] = await Promise.all([
        listAdsAccounts().catch((x) => { listError = (x as Error).message; return []; }),
        listGscSites(),
        needsGa4 ? Promise.resolve([]) : listGa4Properties().catch((x) => { ga4Error = (x as Error).message; return []; }),
      ]);
    } catch (x) { listError = (x as Error).message; }
  }
  const domain = sites[0]?.domain ? cleanDomain(sites[0].domain) : client.website ? cleanDomain(client.website) : "";
  const gscGuess = gscInt?.externalId ?? gscSites.find((u) => cleanDomain(u.replace(/^sc-domain:/, "")) === domain) ?? "";
  const siteIds = sites.map((x) => x.id);
  const [[testLead], [spendDay], [gscDay], [gbpVisit], [gaDay]] = await Promise.all([
    db.select({ at: schema.leads.createdAt }).from(schema.leads)
      .where(and(eq(schema.leads.clientId, client.id), sql`lower(${schema.leads.utmSource}) = 'test'`)).orderBy(desc(schema.leads.createdAt)).limit(1),
    db.select({ day: sql<string | null>`max(${schema.adsDaily.day})::text` }).from(schema.adsDaily).where(and(eq(schema.adsDaily.clientId, client.id), sql`${schema.adsDaily.costMicros} > 0`)),
    db.select({ day: sql<string | null>`max(${schema.gscDaily.day})::text` }).from(schema.gscDaily).where(eq(schema.gscDaily.clientId, client.id)),
    siteIds.length
      ? db.select({ at: sql<Date | null>`max(${schema.touches.ts})` }).from(schema.touches).where(and(inArray(schema.touches.siteId, siteIds), eq(schema.touches.channel, "gbp")))
      : Promise.resolve([{ at: null }]),
    db.select({ day: sql<string | null>`max(${schema.ga4Daily.day})::text` }).from(schema.ga4Daily).where(eq(schema.ga4Daily.clientId, client.id)),
  ]);
  // Iframe forms per site (Jotform, GoHighLevel): when the snippet last saw one, and the last entry that carried sb_vid.
  const jotformBySite = new Map(await Promise.all(sites.map(async (st) => {
    const [[embed], [vidLead]] = await Promise.all([
      db.select({
        at: sql<Date | null>`max(${schema.events.ts})`,
        jf: sql<boolean>`coalesce(bool_or(coalesce((${schema.events.data}->>'jotform')::int, 0) > 0), false)`,
        ghl: sql<boolean>`coalesce(bool_or(coalesce((${schema.events.data}->>'ghl')::int, 0) > 0), false)`,
      }).from(schema.events)
        .where(and(eq(schema.events.siteId, st.id), eq(schema.events.type, "field_found"),
          sql`coalesce((${schema.events.data}->>'jotform')::int, 0) + coalesce((${schema.events.data}->>'ghl')::int, 0) > 0`)),
      db.select({ at: sql<Date | null>`max(${schema.leads.createdAt})` }).from(schema.leads)
        .where(and(eq(schema.leads.siteId, st.id), sql`jsonb_typeof(${schema.leads.raw}->'fields') = 'array' and exists (select 1 from jsonb_array_elements(${schema.leads.raw}->'fields') f where f->>'id' ~* '^sb_?vid$' and coalesce(f->>'value', '') <> '')`)),
    ]);
    const d = (x: Date | string | null | undefined) => (x ? new Date(x) : null);
    const label = embed?.ghl && !embed?.jf ? "GoHighLevel" : embed?.ghl ? "Jotform or GoHighLevel" : "Jotform";
    return [st.id, { lastEmbedSeenAt: d(embed?.at), lastVidLeadAt: d(vidLead?.at), label }] as const;
  })));
  const adsCfg = (adsInt?.config ?? {}) as { autoTagging?: boolean; finalUrlSuffix?: string | null };
  const clientFacts = {
    now: new Date(),
    lastLeadAt: last?.createdAt ?? null, leadsWithSource: withAttr.n, lastTestLeadAt: testLead?.at ?? null, lastCallAt: lastCall?.createdAt ?? null,
    ads: adsInt ? { connected: !!adsInt.externalId, lastSyncAt: adsInt.lastSyncAt, error: adsInt.lastSyncError, lastSpendDay: spendDay?.day ?? null,
      autoTagging: typeof adsCfg.autoTagging === "boolean" ? adsCfg.autoTagging : null, finalUrlSuffix: adsCfg.finalUrlSuffix ?? null } : null,
    gsc: gscInt ? { connected: !!gscInt.externalId, lastSyncAt: gscInt.lastSyncAt, error: gscInt.lastSyncError, lastDay: gscDay?.day ?? null } : null,
    ga4: { connected: !!ga4Int?.externalId, lastSyncAt: ga4Int?.lastSyncAt ?? null, error: ga4Int?.lastSyncError ?? null, lastDay: gaDay?.day ?? null, needsReconnect: needsGa4 },
    lastGbpVisitAt: gbpVisit?.at ? new Date(gbpVisit.at) : null,
  };
  const costs = await db.select().from(schema.channelCosts).where(eq(schema.channelCosts.clientId, client.id))
    .orderBy(schema.channelCosts.channel, desc(schema.channelCosts.fromMonth));
  const thisMonth = currentMonth(client.timezone);
  const [aiPromptRows, rankKws, [aiLast]] = await Promise.all([
    db.select().from(schema.aiPrompts).where(eq(schema.aiPrompts.clientId, client.id)).orderBy(schema.aiPrompts.createdAt),
    db.select({ keyword: schema.rankKeywords.keyword }).from(schema.rankKeywords).where(eq(schema.rankKeywords.clientId, client.id)),
    db.select({ day: sql<string | null>`max(${schema.aiAnswers.day})::text`, n: sql<number>`count(*)::int`, named: sql<number>`count(*) filter (where ${schema.aiAnswers.mentioned})::int` })
      .from(schema.aiAnswers).where(and(eq(schema.aiAnswers.clientId, client.id), sql`${schema.aiAnswers.day} = (select max(day) from ai_answers where client_id = ${client.id})`)),
  ]);
  const aiSuggest = suggestPrompts(rankKws.map((k) => k.keyword), client.rankLocations);
  const fmtWhen = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: client.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
  const activeNow = costsForMonth(costs, thisMonth);

  return (
    <ClientShell client={client} active="setup" isAgency>
      <div><h1 className="vt">Setup &amp; verify</h1><p className="vsub">Only the Silverback team sees this tab. Follow docs/ONBOARDING.md, then check that every line here is green.</p></div>
      {sites.map((s) => {
        const checks = verifyChecks({ ...clientFacts, site: s, jotform: jotformBySite.get(s.id) ?? null, gbpLinkExample: `https://${cleanDomain(s.domain)}/?utm_source=google&utm_medium=organic&utm_campaign=gbp` });
        const hook = `${base}/api/ingest/elementor/${s.siteKey}?token=${s.ingestToken}`;
        const callHook = `${base}/api/ingest/callrail/${s.siteKey}?token=${s.ingestToken}`;
        const formHook = `${base}/api/ingest/form/${s.siteKey}?token=${s.ingestToken}`;
        const adsLeadHook = `${base}/api/ingest/google-ads-lead/${s.siteKey}?token=${s.ingestToken}`;
        return (
          <div className="cols" key={s.id}>
            <section className="panel"><div className="ph"><h2>Verify · {s.domain}</h2><span>{checks.filter((c) => c.status === "good").length} of {checks.length} passing</span></div>
              <div>{checks.map((c) => <div className="check" key={c.title}><i className="sd" style={{ background: col[c.status] }} /><div><b>{c.title}</b><span>{c.detail}</span></div></div>)}</div>
              <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>Green is working, yellow needs a look or doesn&apos;t apply, red is broken. Google accounts are connected in the panel below.</p>
            </section>
            <section className="panel"><div className="ph"><h2>Install</h2></div>
              <p style={{ margin: 0, fontSize: 13.5 }}>1. Paste in the site header (Elementor → Custom Code, Code Snippets, or a Tag Manager Custom HTML tag). This loader form keeps working when SiteGround Optimizer or another plugin combines scripts:</p>
              <pre className="snip">{loaderSnippet(base, s.siteKey)}</pre>
              <p style={{ margin: 0, fontSize: 13.5 }}><b>2. Jotform</b> (most clients). The Jotform has to be embedded on a page of this site (iframe or Jotform&apos;s embed code), not linked out to jotform.com, so the snippet can pass the visitor&apos;s source into it.</p>
              <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13.5, display: "grid", gap: 4 }}>
                <li>In the Jotform builder click <b>Add Form Element</b> and add a <b>Short Text</b> field. Label it <b>sb_vid</b>.</li>
                <li>Open the field&apos;s properties (gear icon) and go to the <b>Advanced</b> tab. Under <b>Field Details</b>, type <b>sb_vid</b> in the <b>Unique Name</b> box (the one with the curly brackets, no # and no spaces). Leave the locked <b>Field IDs</b> box (#input_...) alone.</li>
                <li>Still on the <b>Advanced</b> tab, turn on <b>Hide Field</b> so visitors don&apos;t see it.</li>
                <li>Optional backup: add hidden fields the same way with unique names <b>utm_source</b>, <b>utm_medium</b>, <b>utm_campaign</b>, <b>gclid</b>, <b>landing_page</b> and <b>referrer</b>. They&apos;re read too, so the source survives even if the visitor ID is missing.</li>
                <li>Go to <b>Settings → Integrations</b>, search <b>WebHooks</b>, paste this URL and click <b>Complete Integration</b>:</li>
              </ul>
              <pre className="snip">{formHook}</pre>
              <p style={{ margin: 0, fontSize: 13.5 }}>Then open the page with <b>?utm_source=test</b> on the URL and submit a test entry. It should show up under Leads with source &quot;test&quot;.</p>
              <p style={{ margin: 0, fontSize: 13.5 }}><b>2b. GoHighLevel forms.</b> The form has to be embedded on a page of this site (GoHighLevel&apos;s embed code or iframe), so the snippet can pass the visitor&apos;s source into it. One workflow covers every form.</p>
              <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13.5, display: "grid", gap: 4 }}>
                <li>In GoHighLevel go to <b>Settings → Custom Fields</b> and add a <b>Single Line</b> contact field named <b>sb_vid</b>. Check its query key is <b>sb_vid</b>.</li>
                <li>Open each form in the <b>Form Builder</b>, drag the <b>sb_vid</b> field onto it, and tick <b>Hidden</b> in the field&apos;s settings. Save.</li>
                <li>Go to <b>Automation → Workflows</b> and create a workflow. Trigger: <b>Form Submitted</b> with no filter. Action: <b>Webhook</b>, method POST, with this URL:</li>
              </ul>
              <pre className="snip">{formHook}</pre>
              <p style={{ margin: 0, fontSize: 13.5 }}>In the workflow&apos;s <b>Settings</b> turn on <b>Allow re-entry</b> so repeat visitors are tracked, then <b>Publish</b>. Open a page with the form with <b>?utm_source=test</b> on the URL and submit a test entry. GoHighLevel&apos;s own UTM and gclid tracking is used as a backup if sb_vid is missing.</p>
              <p style={{ margin: 0, fontSize: 13.5 }}><b>3. Elementor forms.</b> On every Elementor form, add a <b>Hidden</b> field and set its <b>ID</b> to <b>sb_data</b> (Advanced tab). Then add a <b>Webhook</b> action with this URL and turn on <b>Advanced Data</b>:</p>
              <pre className="snip">{hook}</pre>
              <p style={{ margin: 0, fontSize: 13.5 }}>4. If the client uses CallRail: in CallRail go to <b>Settings → Integrations → Webhooks</b> and paste this as the <b>Post-Call</b> webhook:</p>
              <pre className="snip">{callHook}</pre>
              <p style={{ margin: 0, fontSize: 13.5 }}>5. Any other form tool (Gravity Forms, WPForms, Zapier...): post the form to this URL, with the <b>sb_data</b> hidden field included. Add <b>&amp;form=Name</b> to label the form:</p>
              <pre className="snip">{formHook}</pre>
              <p style={{ margin: 0, fontSize: 13.5 }}>6. If the client runs <b>Google Ads lead forms</b>: in Google Ads go to <b>Assets → Lead form</b>, open the form, then <b>Lead delivery → Webhook integration</b>. Paste this as the <b>Webhook URL</b>:</p>
              <pre className="snip">{adsLeadHook}</pre>
              <p style={{ margin: 0, fontSize: 13.5 }}>and this as the <b>Key</b>, then click <b>Send test data</b>. The test shows up under Leads marked spam (&quot;Google Ads test lead&quot;) and is never emailed to the client:</p>
              <pre className="snip">{s.ingestToken}</pre>
              <p className="vsub" style={{ margin: 0, fontSize: 12.5 }}>Keep these webhook URLs private: they let anyone post leads to this client.</p>
            </section>
          </div>
        );
      })}

      <section className="panel" id="alerts">
        <div className="ph"><h2>New lead emails</h2><span>{process.env.RESEND_API_KEY ? "email sending is on" : "email sending is not set up yet"}</span></div>
        <p style={{ margin: 0, fontSize: 14 }}>Each new form lead and call (not spam) is emailed to these people, plus the Silverback team list. Separate addresses with commas.</p>
        <form action={saveAlerts.bind(null, client.id)} style={{ display: "grid", gap: 10 }}>
          <textarea name="alertEmails" rows={2} defaultValue={client.alertEmails.join(", ")} placeholder="owner@clientsite.com, office@clientsite.com" />
          <div className="filters"><SubmitButton className="btn" type="submit">Save</SubmitButton></div>
        </form>
        {a === "saved" && <p className="notice">Saved.</p>}
      </section>

      <section className="panel" id="import">
        <div className="ph"><h2>Import past leads</h2><span>from the old Google Sheets lead tracker or a Jotform export</span></div>
        <p style={{ margin: 0, fontSize: 14 }}>In the client&apos;s lead sheet, open the <b>Leads</b> tab and choose File, Download, Comma-separated values (.csv). Upload that file here. For a Jotform client, open the form&apos;s table in Jotform Tables and download it as CSV. Leads keep their original date and tracking (UTMs, landing page, referrer, gclid). Importing the same file again skips leads already brought in, as well as leads that already arrived live, and no lead emails are sent.</p>
        <form action={importSheet.bind(null, client.id)} style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <input type="file" name="file" accept=".csv,text/csv" required />
          <SubmitButton className="btn" type="submit">Import leads</SubmitButton>
        </form>
        {i === "bad" && <p className="notice">That file doesn&apos;t look like the old tracker&apos;s Leads tab (needs &quot;Lead ID&quot; and &quot;Received At&quot;) or a Jotform export (needs &quot;Submission Date&quot;).</p>}
        {i && i !== "bad" && <p className="notice">Imported {imported} lead{imported === 1 ? "" : "s"}.{alreadyHad ? ` ${alreadyHad} were already here and were skipped.` : ""}{unreadable ? ` ${unreadable} rows had no ID or date and were skipped.` : ""}</p>}
      </section>

      <section className="panel" id="costs">
        <div className="ph"><h2>Monthly costs</h2><span>{activeNow.size ? `${money([...activeNow.values()].reduce((x, y) => x + y, 0))} a month right now` : "none yet"}</span></div>
        <p style={{ margin: 0, fontSize: 14 }}>Google Ads and Local Services spend come from Google automatically. Add anything else spent on a channel, such as Facebook or Yelp spend, or your own retainer if you want to see the true return. <b>Only the team sees these:</b> client logins never see them, and their cost per lead and return use Google ad spend only. A cost repeats every month from its start month until you add a newer one for that channel (enter 0 to stop it).</p>
        <div className="tbl"><table>
          <thead><tr><th>Channel</th><th>From</th><th className="n">Per month</th><th className="hide-s">Note</th><th></th></tr></thead>
          <tbody>
            {costs.length === 0 && <tr><td colSpan={5} className="empty">No monthly costs yet.</td></tr>}
            {costs.map((r) => (
              <tr key={`${r.channel}-${r.fromMonth}`}>
                <td>{CHANNEL_LABELS[r.channel as Channel] ?? r.channel}</td>
                <td>{monthLabel(r.fromMonth)}{r.monthlyCents === 0 ? " (stopped)" : ""}</td>
                <td className="n">{money(r.monthlyCents)}</td>
                <td className="hide-s">{r.note ?? ""}</td>
                <td className="n"><form action={removeCost.bind(null, client.id, r.channel, r.fromMonth)} style={{ display: "inline" }}><SubmitButton className="pill" type="submit">Remove</SubmitButton></form></td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <form action={saveCost.bind(null, client.id)} className="filters">
          <select name="channel" aria-label="Channel" defaultValue="organic_search">
            {CHANNEL_ORDER.filter((ch) => ch !== "unattributed").map((ch) => <option key={ch} value={ch}>{CHANNEL_LABELS[ch]}</option>)}
          </select>
          <input name="amount" inputMode="decimal" placeholder="$ per month" aria-label="Dollars per month" required style={{ width: 130 }} />
          <input name="fromMonth" type="month" defaultValue={thisMonth} aria-label="Starting month" required />
          <input name="note" placeholder="Note, e.g. Facebook ads" aria-label="Note" />
          <SubmitButton className="btn" type="submit">Add cost</SubmitButton>
        </form>
        {c === "saved" && <p className="notice">Saved.</p>}
        {c === "bad" && <p className="err">Pick a channel, a starting month and a dollar amount.</p>}
      </section>

      <section className="panel" id="ai">
        <div className="ph"><h2>AI visibility</h2><span>{!hasDataForSeo() ? "DataForSEO is not connected" : aiLast?.day ? `last asked ${aiLast.day}: named in ${aiLast.named} of ${aiLast.n} answers` : aiPromptRows.length ? "first check runs tonight" : "add prompts to start"}</span></div>
        <p style={{ margin: 0, fontSize: 14 }}>
          Questions a customer might ask an AI assistant. Each month, every question is asked on ChatGPT, Gemini and Perplexity (with web search on), and Overview and the monthly report show whether {client.name} was named, linked, and how often compared with the competitors below.
          Up to {MAX_AI_PROMPTS} questions and {MAX_AI_COMPETITORS} competitors; each answer costs DataForSEO a few cents, so a full check is usually well under $1. Put the town in each question. A competitor needs a name, a website, or both (the website also counts when an AI links to it).
          Google AI Overviews are checked automatically with the weekly rankings for the tracked keywords on the SEO tab.
        </p>
        <form action={saveAi.bind(null, client.id)} style={{ display: "grid", gap: 14 }}>
          <fieldset className="aiset">
            <legend>Questions to ask</legend>
            {!aiPromptRows.length && aiSuggest.length > 0 && <p className="vsub" style={{ margin: 0 }}>Filled in from the tracked keywords. Edit or clear any of them, then Save.</p>}
            {Array.from({ length: MAX_AI_PROMPTS }, (_, k) => {
              const value = aiPromptRows[k]?.prompt ?? (aiPromptRows.length ? "" : aiSuggest[k] ?? "");
              return <input key={k} name="prompt" defaultValue={value} aria-label={`Question ${k + 1}`} maxLength={300}
                placeholder={k === 0 ? "Who is the best roofer in Villa Ridge, MO? Recommend a few companies." : `Question ${k + 1} (optional)`} />;
            })}
          </fieldset>
          <fieldset className="aiset">
            <legend>Competitors to compare against</legend>
            <div className="airow head" aria-hidden="true"><span>Business name</span><span>Website</span></div>
            {Array.from({ length: MAX_AI_COMPETITORS }, (_, k) => {
              const c = client.aiCompetitors[k];
              return (
                <div className="airow" key={k}>
                  <input name="cname" defaultValue={c?.name ?? ""} placeholder={k === 0 ? "Acme Roofing" : ""} aria-label={`Competitor ${k + 1} name`} maxLength={80} />
                  <input name="csite" defaultValue={c?.domain ?? ""} placeholder={k === 0 ? "acmeroofing.com" : ""} aria-label={`Competitor ${k + 1} website`} maxLength={200} />
                </div>
              );
            })}
          </fieldset>
          <div className="filters"><SubmitButton className="btn" type="submit">Save</SubmitButton>
            {aiPromptRows.length > 0 && hasDataForSeo() && <SubmitButton className="btn ghost" type="submit" formAction={checkAiNow.bind(null, client.id)}>Ask the AI assistants now</SubmitButton>}
            <span className="vsub" style={{ margin: 0 }}>{client.aiCheckedAt ? `Last run ${fmtWhen(client.aiCheckedAt)}; repeats every ${AI_CHECK_EVERY_DAYS} days.` : `Runs overnight, then every ${AI_CHECK_EVERY_DAYS} days.`}</span></div>
        </form>
        {ai === "saved" && <p className="notice">Saved. Removing a question also removes its past answers.</p>}
        {ai === "started" && <p className="notice">Asking now. Answers show on Overview in a minute or two; refresh to see them.</p>}
        {ai === "wait" && <p className="notice">It ran less than an hour ago. Try again later.</p>}
        {client.aiCheckError && <p className="err">Last check had problems: {client.aiCheckError}</p>}
      </section>

      <section className="panel" id="google">
        <div className="ph"><h2>Google Ads, Local Services, Search Console &amp; Analytics</h2><span>{gConn ? `connected as ${gConn.email ?? "Google account"}` : "not connected"}</span></div>
        {google === "connected" && <p className="notice">Google is connected. Pick this client&apos;s accounts below.</p>}
        {google && google !== "connected" && <p className="err">Google sign-in didn&apos;t finish ({google}). Try again.</p>}
        {!gConfigured ? <p className="vsub" style={{ margin: 0 }}>The Google app keys aren&apos;t set up on the server yet.</p>
          : !gConn ? (<>
            <p style={{ margin: 0, fontSize: 14 }}>Sign in once with the Silverback Google account that manages the Ads MCC and has Search Console access. Every client uses this one connection.</p>
            {user.agencyRole === "agency_admin" && <div><a className="btn" href={`/api/google/connect?back=${encodeURIComponent(`/c/${client.id}/setup#google`)}`}>Connect Google</a></div>}
          </>) : (<>
            {listError && <p className="err">{listError}</p>}
            <form action={saveGoogle.bind(null, client.id)} style={{ display: "grid", gap: 10 }}>
              <label className="field" style={{ display: "grid", gap: 4, fontSize: 13.5 }}>Google Ads account
                <select name="google_ads" defaultValue={adsInt?.externalId ?? ""}>
                  <option value="">Not connected</option>
                  {adsInt?.externalId && !adsAccounts.some((a) => a.id === adsInt.externalId) && <option value={adsInt.externalId}>{adsInt.externalId}</option>}
                  {adsAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.id.replace(/(\d{3})(\d{3})(\d+)/, "$1-$2-$3")}</option>)}
                </select></label>
              <label className="field" style={{ display: "grid", gap: 4, fontSize: 13.5 }}>Local Services Ads account, if it&apos;s a separate Google Ads account
                <select name="google_ads_lsa" defaultValue={lsaInt?.externalId ?? ""}>
                  <option value="">Same as above / none</option>
                  {lsaInt?.externalId && !adsAccounts.some((a) => a.id === lsaInt.externalId) && <option value={lsaInt.externalId}>{lsaInt.externalId}</option>}
                  {adsAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.id.replace(/(\d{3})(\d{3})(\d+)/, "$1-$2-$3")}</option>)}
                </select></label>
              <label className="field" style={{ display: "grid", gap: 4, fontSize: 13.5 }}>Search Console property
                <select name="gsc" defaultValue={gscGuess}>
                  <option value="">Not connected</option>
                  {gscInt?.externalId && !gscSites.includes(gscInt.externalId) && <option value={gscInt.externalId}>{gscInt.externalId}</option>}
                  {gscSites.map((u) => <option key={u} value={u}>{u}</option>)}
                </select></label>
              {needsGa4 ? (
                <p className="notice" style={{ margin: 0 }}>To add Google Analytics, reconnect Google once so it can read GA4.{" "}
                  {user.agencyRole === "agency_admin" && <a href={`/api/google/connect?back=${encodeURIComponent(`/c/${client.id}/setup#google`)}`}>Reconnect Google</a>}</p>
              ) : (
                <label className="field" style={{ display: "grid", gap: 4, fontSize: 13.5 }}>Google Analytics 4 property
                  <select name="ga4" defaultValue={ga4Int?.externalId ?? ""}>
                    <option value="">Not connected</option>
                    {ga4Int?.externalId && !ga4Props.some((p) => p.id === ga4Int.externalId) && <option value={ga4Int.externalId}>{ga4Int.externalId}</option>}
                    {ga4Props.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.id}</option>)}
                  </select>
                  {ga4Error && <span className="err">{ga4Error}</span>}</label>
              )}
              <div className="filters"><SubmitButton className="btn" type="submit">Save and sync</SubmitButton>
                {(adsInt || lsaInt || gscInt || ga4Int) && <SubmitButton className="pill" type="submit" formAction={syncGoogleNow.bind(null, client.id)}>Sync now</SubmitButton>}</div>
            </form>
            {g === "saved" && <p className="notice">Saved and synced.</p>}
            {[adsInt && ["Google Ads", adsInt], lsaInt && ["Local Services Ads", lsaInt], gscInt && ["Search Console", gscInt], ga4Int && ["Google Analytics", ga4Int]].filter(Boolean).map((x) => {
              const [label, i] = x as [string, typeof ints[number]];
              return <div className="check" key={label}><i className="sd" style={{ background: i.lastSyncError ? "var(--bad)" : i.lastSyncAt ? "var(--good)" : "var(--warn)" }} />
                <div><b>{label}</b><span>{i.lastSyncError ? `Last sync failed: ${i.lastSyncError}` : i.lastSyncAt ? `Synced ${ago(i.lastSyncAt)} · syncs every night` : "Waiting for first sync"}</span></div></div>;
            })}
          </>)}
      </section>

      <section className="panel">
        <div className="ph"><h2>Client logins</h2><span>owners can edit lead status and value · viewers can only look</span></div>
        {flash && (
          <div className="notice">
            {flash.pw ? <>{flash.reset ? "New password" : "Login created"} for <b>{flash.email}</b>. Temporary password: <b style={{ fontFamily: "ui-monospace,monospace" }}>{flash.pw}</b>. Send it to them now; it won't be shown again.</>
              : <><b>{flash.email}</b> already had a login, so they now also have access to {client.name}.</>}
          </div>
        )}
        {e === "email" && <p className="err">Enter a valid email address.</p>}
        <div className="tbl"><table>
          <thead><tr><th>Person</th><th>Access</th><th className="hide-s">Last sign-in</th><th></th></tr></thead>
          <tbody>
            {members.length === 0 && <tr><td colSpan={4} className="empty">No client logins yet.</td></tr>}
            {members.map((m) => (
              <tr key={m.id}>
                <td className="who"><b>{m.name ?? m.email}</b><span>{m.email}</span></td>
                <td>{m.role === "client_owner" ? "Owner" : "Viewer"}</td>
                <td className="hide-s">{ago(m.lastLoginAt) ?? "Never"}</td>
                <td className="n">
                  <form action={resetPassword.bind(null, client.id, m.id)} style={{ display: "inline" }}><SubmitButton className="pill" type="submit">Reset password</SubmitButton></form>{" "}
                  <form action={removeUser.bind(null, client.id, m.id)} style={{ display: "inline" }}><SubmitButton className="pill" type="submit">Remove</SubmitButton></form>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <form action={addUser.bind(null, client.id)} className="filters">
          <input name="email" type="email" placeholder="email@client.com" aria-label="Email" required />
          <input name="name" placeholder="Name" aria-label="Name" />
          <select name="role" aria-label="Access" defaultValue="client_owner">
            <option value="client_owner">Owner (can edit leads)</option>
            <option value="client_viewer">Viewer (read only)</option>
            {user.agencyRole === "agency_admin" && <option value="team">Silverback team member</option>}
          </select>
          <SubmitButton className="btn" type="submit">Add login</SubmitButton>
        </form>
      </section>
    </ClientShell>
  );
}

function loaderSnippet(base: string, siteKey: string) {
  return `<script>
(function () {
  var s = document.createElement('script');
  s.async = true;
  s.src = '${base}/t.js?site=${siteKey}';
  document.head.appendChild(s);
})();
</script>`;
}
