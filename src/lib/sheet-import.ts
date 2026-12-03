/**
 * Import past leads from the old Google Sheets lead tracker (its "Leads" tab, downloaded as CSV).
 * Pure functions: parse the CSV and turn each row into a lead row; the Setup page does the insert.
 */
import { classify, type Channel, type Touch } from "@/lib/attribution";
import { spamScore } from "@/lib/elementor";
import { zonedToUtc } from "@/lib/google-sync";

export const IMPORT_SOURCE = "sheet_import";

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", inQ = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

/** "12/1/2026 10:46 AM" (or an ISO date) in the client's time zone → UTC Date. */
export function parseSheetDate(v: string | undefined, tz: string): Date | null {
  const t = (v ?? "").trim();
  if (!t) return null;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/.exec(t);
  if (m) {
    let h = Number(m[4] ?? 0);
    const ap = m[7]?.toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    const p2 = (n: number | string) => String(n).padStart(2, "0");
    return zonedToUtc(`${m[3]}-${p2(m[1])}-${p2(m[2])} ${p2(h)}:${m[5] ?? "00"}:${m[6] ?? "00"}`, tz);
  }
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}

const PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "fbclid", "msclkid"] as const;

/**
 * Rebuild a touch from the sheet's columns. UTMs come from the landing page URL itself (the old script
 * filled "Source/Medium" with guesses like google/organic from the referrer, which aren't real UTMs).
 */
function touchFrom(r: Record<string, string>, prefix: "First" | "Last", tz: string): Touch | null {
  const landing = (r[`${prefix} Landing Page`] ?? "").trim();
  const referrer = (r[`${prefix} Referrer`] ?? "").trim();
  if (!landing && !referrer) return null;
  const t: Touch = {};
  const ts = parseSheetDate(r[`${prefix} Touch Date`], tz);
  if (ts) t.ts = ts.toISOString();
  if (landing) t.landing = landing;
  // A referrer from the site itself is just the old script echoing the landing page, not a real referrer.
  if (referrer && hostOf(referrer) !== hostOf(landing)) t.referrer = referrer;
  try {
    const u = new URL(landing);
    for (const k of PARAMS) { const val = u.searchParams.get(k); if (val) t[k] = val; }
  } catch { /* not a URL */ }
  if (prefix === "Last") for (const [col, k] of [["GCLID", "gclid"], ["GBRAID", "gbraid"], ["WBRAID", "wbraid"]] as const) {
    if (!t[k] && r[col]?.trim()) t[k] = r[col].trim();
  }
  return t;
}

function hostOf(u: string) {
  try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch { return null; }
}

/** The sheet's own channel label, used only when the touch data alone says "direct". */
const SHEET_CHANNEL: Record<string, Channel> = {
  "organic search": "organic_search",
  "organic / maps": "gbp",
  "paid search": "google_ads",
  "organic social": "organic_social",
  "social": "organic_social",
  "referral": "referral",
  "referral profile": "referral",
  "email": "email",
};

export type ImportedLead = {
  externalId: string;
  createdAt: Date;
  type: "form";
  status: "new" | "spam";
  spamReasons: string[] | null;
  name: string | null; email: string | null; phone: string | null; message: string | null;
  formName: string | null; pageUrl: string | null;
  channel: Channel; firstChannel: Channel | null;
  utmSource?: string; utmMedium?: string; utmCampaign?: string; utmTerm?: string; utmContent?: string;
  landingPage?: string; referrer?: string; gclid?: string;
  firstTouch: Touch | null; lastTouch: Touch | null;
  raw: Record<string, string>;
};

export function sheetRowsToLeads(csv: string[][], tz: string): { leads: ImportedLead[]; skipped: number; missing: string[] } {
  const [header, ...body] = csv;
  if (!header) return { leads: [], skipped: 0, missing: ["Lead ID", "Received At"] };
  const h = header.map((x) => x.trim());
  if (h.includes("Submission ID") && h.includes("Submission Date")) return jotformRowsToLeads(h, body, tz);
  const missing = ["Lead ID", "Received At"].filter((c) => !h.includes(c));
  if (missing.length) return { leads: [], skipped: body.length, missing };

  const leads: ImportedLead[] = [];
  let skipped = 0;
  for (const cells of body) {
    const r: Record<string, string> = {};
    h.forEach((k, i) => { if (k && k !== "Raw Payload" && cells[i]?.trim()) r[k] = cells[i].trim(); });
    const createdAt = parseSheetDate(r["Received At"], tz);
    if (!r["Lead ID"] || !createdAt) { skipped++; continue; }

    const ft = touchFrom(r, "First", tz);
    const lt = touchFrom(r, "Last", tz) ?? ft;
    let channel = classify(lt);
    if (channel === "direct") channel = SHEET_CHANNEL[(r["Lead Channel"] ?? "").toLowerCase()] ?? "direct";
    const firstChannel = ft ? classify(ft) : null;

    const name = [r["First Name"], r["Last Name"]].filter(Boolean).join(" ") || null;
    const address = [r["Street Address"], r["City"], r["State"], r["ZIP Code"]].filter((x) => x && x !== "-").join(", ");
    const parsed = { name: name ?? undefined, email: r["Email"], message: r["Message"], attribution: lt ? { v: 1, vid: "" } : null };
    const spam = spamScore(parsed as Parameters<typeof spamScore>[0]);
    const reasons = spam.reasons.filter((x) => !x.startsWith("no tracking data"));
    const sheetStatus = (r["Status"] ?? "").toLowerCase();

    leads.push({
      externalId: r["Lead ID"],
      createdAt,
      type: "form",
      status: sheetStatus === "spam" || reasons.length >= 2 ? "spam" : "new",
      spamReasons: reasons.length ? reasons : null,
      name, email: r["Email"] ?? null, phone: r["Phone"] ?? null,
      message: [r["Message"], address && `Address: ${address}`].filter(Boolean).join("\n\n") || null,
      formName: r["Form Name"] ?? null,
      pageUrl: r["Form Page"] ?? null,
      channel, firstChannel,
      utmSource: lt?.utm_source, utmMedium: lt?.utm_medium, utmCampaign: lt?.utm_campaign, utmTerm: lt?.utm_term, utmContent: lt?.utm_content,
      landingPage: lt?.landing, referrer: lt?.referrer, gclid: lt?.gclid ?? ft?.gclid,
      firstTouch: ft, lastTouch: lt,
      raw: r,
    });
  }
  return { leads, skipped, missing: [] };
}

/** Emails of the Silverback team: their submissions are tests, imported as spam so they stay out of reports. */
const TEST_EMAIL = /@silverbackweb\.com$/i;
/** Vendor solicitations sent through contact forms (SEO, AI agents, financing, lead lists). */
const SALES_PITCH = /\bunsubscribe\b|\bSEO\b|AI[- ](search|agent|employee|implementation)|show up more often in AI|preview of a new website|visibility in AI|dealer fees|claim it so leads|back general contractors|search visibility|organic traffic|ranking visibility/i;

/**
 * A Jotform "Form responses" export (Jotform → Tables → Download as CSV). Columns are the field labels, e.g.
 * "Submission Date", "Name - First Name", "Email", "Phone Number", "Address - City", "utm_source", "gclid",
 * "landing_page", "referrer", "Submission ID". Long-text answers become the message.
 */
function jotformRowsToLeads(h: string[], body: string[][], tz: string): { leads: ImportedLead[]; skipped: number; missing: string[] } {
  const leads: ImportedLead[] = [];
  let skipped = 0;
  const KNOWN = /^(last update date|submission date|submission id|name - .*|phone.*|e-?mail|address - .*|utm_\w+|gclid|gbraid|wbraid|fbclid|msclkid|landing_page|referrer|ip|sb_vid|sb_data)$/i;
  for (const cells of body) {
    const r: Record<string, string> = {};
    h.forEach((k, i) => { if (k && cells[i]?.trim()) r[k] = cells[i].trim(); });
    const createdAt = parseSheetDate(r["Submission Date"], tz);
    if (!r["Submission ID"] || !createdAt) { skipped++; continue; }

    const get = (re: RegExp) => Object.entries(r).find(([k]) => re.test(k))?.[1];
    const t: Touch = { ts: createdAt.toISOString() };
    for (const k of PARAMS) { const v = get(new RegExp(`^${k}$`, "i")); if (v) t[k] = v; }
    const landing = get(/^landing_page$/i), referrer = get(/^referrer$/i);
    if (landing) {
      t.landing = landing;
      try { const u = new URL(landing); for (const k of PARAMS) { const v = u.searchParams.get(k); if (v && !t[k]) t[k] = v; } } catch { /* not a URL */ }
    }
    if (referrer && hostOf(referrer) !== hostOf(landing ?? "")) t.referrer = referrer;
    const hasTouch = PARAMS.some((k) => t[k]) || !!t.referrer;
    const lt = hasTouch || landing ? t : null;

    const first = get(/^name - first/i), last = get(/^name - last/i);
    const name = first && last && first.toLowerCase().endsWith(last.toLowerCase()) ? first : [first, last].filter(Boolean).join(" ") || get(/^(full )?name$/i) || null;
    const email = get(/^e-?mail/i) ?? null;
    const address = Object.entries(r).filter(([k, v]) => /^address - /i.test(k) && v !== "-").map(([, v]) => v).join(", ");
    const answers = Object.entries(r).filter(([k]) => !KNOWN.test(k));
    const projectText = answers.map(([k, v]) => answers.length > 1 ? `${k}: ${v}` : v).join("\n\n");

    const spam = spamScore({ name: name ?? undefined, email: email ?? undefined, message: projectText, fields: [], attribution: hasTouch ? { v: 1, vid: "" } : null });
    const reasons = spam.reasons.filter((x) => !x.startsWith("no tracking data"));
    if (email && TEST_EMAIL.test(email)) reasons.push("Silverback test submission");
    if (SALES_PITCH.test(projectText)) reasons.push("sales pitch");

    leads.push({
      externalId: `jotform:${r["Submission ID"]}`,
      createdAt,
      type: "form",
      status: reasons.length >= 2 || (email && TEST_EMAIL.test(email)) || reasons.includes("sales pitch") ? "spam" : "new",
      spamReasons: reasons.length ? reasons : null,
      name, email, phone: get(/^phone/i) ?? null,
      message: [projectText, address && `Address: ${address}`].filter(Boolean).join("\n\n") || null,
      formName: "Jotform",
      pageUrl: landing ?? null,
      channel: classify(lt), firstChannel: lt ? classify(lt) : null,
      utmSource: t.utm_source, utmMedium: t.utm_medium, utmCampaign: t.utm_campaign, utmTerm: t.utm_term, utmContent: t.utm_content,
      landingPage: landing, referrer: t.referrer, gclid: t.gclid,
      firstTouch: lt, lastTouch: lt,
      raw: r,
    });
  }
  return { leads, skipped, missing: [] };
}
