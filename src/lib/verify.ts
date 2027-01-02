/**
 * The Verify screen: automatic checks that a client's tracking and integrations work (PLAN.md section 12).
 * Pure function over facts the Setup page loads, so every rule is unit-tested.
 */
export type CheckStatus = "good" | "warn" | "bad";
export type Check = { status: CheckStatus; title: string; detail: string };

const DAY = 864e5;

export type VerifyFacts = {
  now: Date;
  site: { lastSeenAt: Date | null; lastFieldSeenAt: Date | null } | null;
  /** Last time the snippet saw a Jotform embed on this site, and the last Jotform entry that carried sb_vid. */
  /** Iframe forms (Jotform, GoHighLevel): when the snippet last saw one, and the last entry that carried sb_vid. label names the tool(s) seen. */
  jotform?: { lastEmbedSeenAt: Date | null; lastVidLeadAt: Date | null; label?: string } | null;
  lastLeadAt: Date | null;
  leadsWithSource: number;
  lastTestLeadAt: Date | null; // a lead whose utm_source is "test"
  lastCallAt: Date | null;
  ads: { connected: boolean; lastSyncAt: Date | null; error: string | null; lastSpendDay: string | null; autoTagging: boolean | null; finalUrlSuffix: string | null } | null;
  gsc: { connected: boolean; lastSyncAt: Date | null; error: string | null; lastDay: string | null } | null;
  ga4?: { connected: boolean; lastSyncAt: Date | null; error: string | null; lastDay: string | null; needsReconnect: boolean } | null;
  lastGbpVisitAt: Date | null;
  gbpLinkExample: string; // e.g. https://site.com/?utm_source=google&utm_medium=organic&utm_campaign=gbp
};

export const SUGGESTED_SUFFIX = "utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_term={keyword}";

export function ago(d: Date | null, now = new Date()) {
  if (!d) return null;
  const m = Math.round((now.getTime() - d.getTime()) / 60000);
  return m < 2 ? "just now" : m < 60 ? `${m} minutes ago` : m < 2880 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`;
}

const daysSince = (day: string, now: Date) => (now.getTime() - new Date(`${day}T12:00:00Z`).getTime()) / DAY;

export function verifyChecks(f: VerifyFacts): Check[] {
  const { now } = f;
  const within = (d: Date | null, days: number) => !!d && now.getTime() - d.getTime() < days * DAY;
  const out: Check[] = [];

  const s = f.site;
  out.push(s?.lastSeenAt
    ? { status: within(s.lastSeenAt, 1) ? "good" : "warn", title: "Tracking code is on the site",
        detail: within(s.lastSeenAt, 1) ? `Last heard from ${ago(s.lastSeenAt, now)}` : `Last heard from ${ago(s.lastSeenAt, now)}. Load a page on the site; if this stays yellow, the snippet or GTM tag was removed.` }
    : { status: "bad", title: "Tracking code is on the site", detail: "Not seen yet. Paste the snippet in the site header (or the GTM tag) and load a page." });

  const jf = f.jotform;
  const FIELD = "Tracking field found on a form";
  const tool = jf?.label ?? "Jotform";
  if (within(s?.lastFieldSeenAt ?? null, 7)) {
    out.push({ status: "good", title: FIELD, detail: `Elementor sb_data field last found ${ago(s!.lastFieldSeenAt, now)}` });
  } else if (jf?.lastVidLeadAt) {
    out.push({ status: "good", title: FIELD, detail: `${tool} sb_vid field is working · last entry with it ${ago(jf.lastVidLeadAt, now)}` });
  } else if (jf?.lastEmbedSeenAt) {
    out.push({ status: "warn", title: FIELD, detail: `${tool} embed found on the site, but no ${tool} entry with an sb_vid value has arrived yet. Add the hidden sb_vid field and the webhook (Install step ${tool === "GoHighLevel" ? "2b" : "2"}), then submit a test entry.` });
  } else {
    out.push({ status: "bad", title: FIELD, detail: s?.lastFieldSeenAt
      ? `Not seen for ${ago(s.lastFieldSeenAt, now)?.replace(" ago", "")}. Check each Elementor form still has the Hidden field with ID sb_data, or set up the Jotform or GoHighLevel forms (Install step 2 or 2b).`
      : "Not found yet. Embed the Jotform or GoHighLevel form on a page of the site with the sb_vid field (Install step 2 or 2b), or add a Hidden field with ID sb_data to each Elementor form." });
  }

  out.push(f.lastTestLeadAt
    ? { status: "good", title: "Test lead arrived with its source", detail: `Test lead received ${ago(f.lastTestLeadAt, now)} · ${f.leadsWithSource} lead${f.leadsWithSource === 1 ? "" : "s"} with tracking data` }
    : f.leadsWithSource > 0
      ? { status: "good", title: "Leads arriving with their source", detail: `${f.leadsWithSource} lead${f.leadsWithSource === 1 ? "" : "s"} with tracking data · last lead ${ago(f.lastLeadAt, now)}` }
      : { status: f.lastLeadAt ? "warn" : "bad", title: "Leads arriving with their source",
          detail: f.lastLeadAt ? "Leads are arriving but none carry tracking data. Check the Jotform or GoHighLevel sb_vid field (or the Elementor sb_data field) and that the snippet loads on the form page." : "No leads yet. Submit a test lead with ?utm_source=test on the page URL." });

  out.push(f.lastCallAt
    ? { status: "good", title: "CallRail calls arriving", detail: `Last call ${ago(f.lastCallAt, now)}` }
    : { status: "warn", title: "CallRail calls arriving", detail: "No calls yet. Skip this if the client doesn't use CallRail." });

  const a = f.ads;
  if (!a?.connected) {
    out.push({ status: "warn", title: "Google Ads connected", detail: "Not connected. Pick the Ads account below, or skip this if the client doesn't run Google Ads." });
  } else {
    out.push(a.error
      ? { status: "bad", title: "Google Ads returning data", detail: `Last sync failed: ${a.error}` }
      : !a.lastSyncAt
        ? { status: "warn", title: "Google Ads returning data", detail: "Waiting for the first sync. Use Sync now below." }
        : a.lastSpendDay && daysSince(a.lastSpendDay, now) <= 4
          ? { status: "good", title: "Google Ads returning data", detail: `Spend synced through ${a.lastSpendDay} · synced ${ago(a.lastSyncAt, now)}` }
          : { status: "warn", title: "Google Ads returning data", detail: a.lastSpendDay ? `No spend since ${a.lastSpendDay}. Are the campaigns paused?` : "Connected, but no spend in the last 30 days." });
    out.push(a.autoTagging == null
      ? { status: "warn", title: "Ads auto-tagging is on", detail: "Checked on the next sync." }
      : a.autoTagging
        ? { status: "good", title: "Ads auto-tagging is on", detail: "Every ad click carries a Google click ID, so we can tell which campaign and keyword it came from." }
        : { status: "bad", title: "Ads auto-tagging is on", detail: "Off. In Google Ads go to Admin → Account settings → Auto-tagging and tick \"Tag the URL that people click through from my ad\"." });
    out.push(a.autoTagging == null && a.finalUrlSuffix == null
      ? { status: "warn", title: "Ads final URL suffix has UTMs", detail: "Checked on the next sync." }
      : a.finalUrlSuffix && /utm_/i.test(a.finalUrlSuffix)
        ? { status: "good", title: "Ads final URL suffix has UTMs", detail: a.finalUrlSuffix }
        : { status: "warn", title: "Ads final URL suffix has UTMs", detail: `Not set at the account level. Optional with auto-tagging on, but it labels campaigns even when Google hides the click ID. In Google Ads: Admin → Account settings → Tracking → Final URL suffix: ${SUGGESTED_SUFFIX}` });
  }

  const g = f.gsc;
  out.push(!g?.connected
    ? { status: "warn", title: "Search Console returning data", detail: "Not connected. Pick the property below." }
    : g.error
      ? { status: "bad", title: "Search Console returning data", detail: `Last sync failed: ${g.error}` }
      : g.lastDay && daysSince(g.lastDay, now) <= 6
        ? { status: "good", title: "Search Console returning data", detail: `Data through ${g.lastDay} (Google runs 2 to 3 days behind)` }
        : { status: "warn", title: "Search Console returning data", detail: g.lastSyncAt ? (g.lastDay ? `Newest data is ${g.lastDay}.` : "Synced, but Google returned no search data yet.") : "Waiting for the first sync." });

  const ga = f.ga4;
  out.push(!ga?.connected
    ? { status: "warn", title: "Google Analytics returning data", detail: ga?.needsReconnect ? "Reconnect Google below to add Analytics access, then pick the GA4 property." : "Not connected. Pick the GA4 property below." }
    : ga.error
      ? { status: "bad", title: "Google Analytics returning data", detail: `Last sync failed: ${ga.error}` }
      : ga.lastDay && daysSince(ga.lastDay, now) <= 3
        ? { status: "good", title: "Google Analytics returning data", detail: `Visits synced through ${ga.lastDay}` }
        : { status: "warn", title: "Google Analytics returning data", detail: ga.lastSyncAt ? (ga.lastDay ? `Newest data is ${ga.lastDay}. Is the GA4 tag still on the site?` : "Synced, but GA4 returned no visits. Check the GA4 tag is on the site.") : "Waiting for the first sync." });

  out.push(within(f.lastGbpVisitAt, 30)
    ? { status: "good", title: "Google Business Profile link has our UTMs", detail: `Last visit from the GBP link ${ago(f.lastGbpVisitAt, now)}` }
    : { status: "warn", title: "Google Business Profile link has our UTMs", detail: `No visits from the GBP website link in 30 days. Set each listing's website link to ${f.gbpLinkExample}` });

  return out;
}
