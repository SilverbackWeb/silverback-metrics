/** Turn a lead's stored touches into readable journey steps. Pure, unit-tested. */
import { classify, type Touch } from "./attribution";
import { pathOf } from "./reports";

export type Step = { channel: string; title: string; detail: string; at: Date | null };

const label: Record<string, string> = {
  google_ads: "Google Ads", gbp: "Google Business Profile", organic_search: "Google or Bing search", ai_assistant: "AI assistant (ChatGPT, Gemini, Perplexity…)", paid_social: "Paid social ad",
  microsoft_ads: "Microsoft Ads", email: "Email", other_campaign: "Tagged link", organic_social: "Social media", referral: "Another website", direct: "Typed the address",
  unattributed: "Source not recorded (old tracker)",
};

export function describeTouch(t: Touch) {
  const parts: string[] = [];
  const page = pathOf(t.landing ?? null);
  if (page) parts.push(`landed on ${page}`);
  const utm = [t.utm_source && `utm_source=${t.utm_source}`, t.utm_medium && `utm_medium=${t.utm_medium}`, t.utm_campaign && `utm_campaign=${t.utm_campaign}`, t.utm_term && `utm_term=${t.utm_term}`].filter(Boolean);
  if (utm.length) parts.push(utm.join(" · "));
  if (t.gclid || t.gbraid || t.wbraid) parts.push("Google Ads click ID ✓");
  if (t.referrer && !utm.length) { try { parts.push(`from ${new URL(t.referrer).hostname.replace(/^www\./, "")}`); } catch { /* ignore */ } }
  return parts.join(" · ");
}

export function journeySteps(ft: Touch | null, lt: Touch | null, lead: { type: string; createdAt: Date; callDurationSec: number | null; formName: string | null; channel?: string | null; raw?: unknown }): Step[] {
  const steps: Step[] = [];
  // The old tracker often lost the source, so its "no source" visits mean "not recorded", not "typed the address".
  const cls = (t: Touch) => { const c = classify(t); return c === "direct" && lead.channel === "unattributed" ? "unattributed" : c; };
  const same = ft && lt && ft.ts === lt.ts && ft.landing === lt.landing;
  if (ft && !same) {
    const ch = cls(ft);
    steps.push({ channel: ch, title: `First visit · ${label[ch]}`, detail: describeTouch(ft), at: ft.ts ? new Date(ft.ts) : null });
  }
  const last = lt ?? ft;
  if (last) {
    // The lead's stored channel wins: for calls it may come from CallRail's own source label.
    const ch = lead.channel && label[lead.channel] ? lead.channel : cls(last);
    steps.push({ channel: ch, title: `${ft && !same ? "Came back" : "Arrived"} · ${label[ch]}`, detail: describeTouch(last), at: last.ts ? new Date(last.ts) : null });
  }
  if (!last && lead.type === "call" && lead.channel && label[lead.channel]) {
    const src = (lead.raw as { callrailSource?: string } | null)?.callrailSource;
    steps.push({ channel: lead.channel, title: `Found you · ${label[lead.channel]}`, detail: src ? `CallRail source: ${src}` : "", at: null });
  }
  const dur = lead.callDurationSec;
  steps.push({
    channel: "lead",
    title: lead.type === "call" ? `Called${dur ? ` · ${Math.floor(dur / 60)}m ${dur % 60}s` : ""}` : `Submitted ${lead.formName ? `the ${lead.formName} form` : "a form"}`,
    detail: "", at: lead.createdAt,
  });
  return steps;
}
