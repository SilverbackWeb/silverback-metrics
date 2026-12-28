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

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * "12/1/2026 10:46 AM", "Dec 28, 2026" (Jotform's Tables download, no time of day) or an ISO date, in the
 * client's time zone → UTC Date. A date with no time is placed at noon so it never slips to the day before.
 */
export function parseSheetDate(v: string | undefined, tz: string): Date | null {
  const t = (v ?? "").trim();
  if (!t) return null;
  const n = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/.exec(t);
  if (n && MONTHS.includes(n[1].toLowerCase())) {
    const mo = MONTHS.indexOf(n[1].toLowerCase()) + 1;
    let h = n[4] === undefined ? 12 : Number(n[4]);
    const ap = n[7]?.toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    const p2 = (x: number | string) => String(x).padStart(2, "0");
    return zonedToUtc(`${n[3]}-${p2(mo)}-${p2(n[2])} ${p2(h)}:${n[5] ?? "00"}:${n[6] ?? "00"}`, tz);
  }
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

export function sheetRowsToLeads(csv: string[][], tz: string, formName?: string): { leads: ImportedLead[]; skipped: number; missing: string[] } {
  const [header, ...body] = csv;
  if (!header) return { leads: [], skipped: 0, missing: ["Lead ID", "Received At"] };
  const h = header.map((x) => x.trim());
  if (h.includes("Submission Date") && !h.includes("Lead ID")) return jotformRowsToLeads(h, body, tz, formName);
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
/** Vendor solicitations sent through contact forms (SEO, AI agents, financing, lead lists, brokers, reviews...). */
const SALES_PITCH = new RegExp([
  String.raw`\bunsubscribe\b`, String.raw`\bSEO\b`, String.raw`AI[- ](search|agent|employee|implementation)`, "show up more often in AI",
  "preview of a new website", "visibility in AI", "dealer fees", "claim it so leads", "back general contractors", "search visibility",
  "organic traffic", "ranking visibility", "selling your business", "using reddit", "wikipedia", "more reviews", "better version of your website",
  "suggestions for your website", "grow sales", "phone rings after hours", "requesting [a-z ]*contractors to quote", "how often certain [a-z ]*companies",
  "my company is currently looking for", "procurement", "potential collaboration", "prepared a document", "document outlining",
  "health insurance", "payroll", "thomasnet", "caught my attention", "follow up on my previous message", "commercial project", "new project and believe", "regarding an upcoming",
  "president & ceo", "excited to remodel our first home",
].join("|"), "i");
/** People asking for a job rather than a service. */
const JOB_SEEKER = /\b(inquiring about|apply(ing)? for) a position\b|\bposition (with|at) your company\b|\b(HVAC )?executive leadership\b|\bmy resume\b/i;

/** A cheap stable hash (FNV-1a), for an ID when the export has no Submission ID. */
function fnv(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

const looksLikeName = (v: string) => v.length <= 60 && !/[\d@\n]/.test(v) && v.split(/\s+/).length <= 5;

/**
 * A Jotform export. Two shapes are accepted:
 * - "Form responses" (Jotform → Tables → Download as CSV, older layout): "Submission Date" like "11/26/2026 15:29:11",
 *   "Name - First Name", "Email", "Address - City", ..., "Submission ID".
 * - The newer Tables download: "Submission Date" like "Dec 28, 2026" (no time, no Submission ID), and fields
 *   that were never given a label come out as "Type a question" or "No Label" (often the name, street, ZIP, message).
 * UTM, gclid, landing_page and referrer columns are read as the lead's source. Other answers become the message.
 */
function jotformRowsToLeads(header: string[], body: string[][], tz: string, formName?: string): { leads: ImportedLead[]; skipped: number; missing: string[] } {
  const KNOWN = /^(last update date|submission date|submission id|name - .*|(full |first |last )?name|phone.*|e-?mail.*|address - .*|utm_\w+|gclid|gbraid|wbraid|fbclid|msclkid|landing_page|referrer|ip|sb_vid|sb_data)$/i;
  const UNLABELED = /^(no label|type a question|untitled.*)$/i;
  // Repeated headers ("No Label" three times) get a number so no column overwrites another.
  const seen = new Map<string, number>();
  const h = header.map((k) => { const c = (seen.get(k) ?? 0) + 1; seen.set(k, c); return c > 1 ? `${k} #${c}` : k; });
  const base = (k: string) => k.replace(/ #\d+$/, "");
  const cols = h.map((k, i) => ({ k, i, values: body.map((row) => row[i]?.trim() ?? "").filter((v) => v && v !== "-") }));

  // No name column: the first unknown column whose answers look like names is the name (Jotform's "Type a question").
  const hasName = h.some((k) => /^(name - (first|last).*|(full )?name)$/i.test(k));
  const nameCol = hasName ? undefined : cols.find((c) => !KNOWN.test(base(c.k)) && c.values.length > 0)?.k;
  const nameColOk = nameCol && (() => { const v = cols.find((c) => c.k === nameCol)!.values; return v.filter(looksLikeName).length >= v.length * 0.8; })();
  // Unlabeled columns with short, one-line answers are address parts (street, ZIP); the rest are the message.
  const addressCols = new Set(cols.filter((c) => UNLABELED.test(base(c.k)) && c.k !== nameCol && c.values.length > 0
    && c.values.every((v) => v.length <= 120 && !v.includes("\n")) && c.values.filter((v) => /\d/.test(v)).length >= c.values.length * 0.7).map((c) => c.k));

  const leads: ImportedLead[] = [];
  let skipped = 0;
  for (const cells of body) {
    const r: Record<string, string> = {};
    h.forEach((k, i) => { if (k && cells[i]?.trim()) r[k] = cells[i].trim(); });
    const createdAt = parseSheetDate(r["Submission Date"], tz);
    if (!createdAt) { skipped++; continue; }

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
    const guessed = nameColOk && nameCol && r[nameCol] && looksLikeName(r[nameCol]) ? r[nameCol] : undefined;
    const name = first && last && first.toLowerCase().endsWith(last.toLowerCase()) ? first
      : [first, last].filter(Boolean).join(" ") || get(/^(full )?name$/i) || guessed || null;
    const email = get(/^e-?mail/i) ?? null;
    const phone = get(/^phone/i) ?? null;
    const address = Object.entries(r)
      .filter(([k, v]) => (/^address - /i.test(k) || addressCols.has(k)) && v !== "-")
      .map(([, v]) => v.replace(/^"/, "")).join(", ");
    const answers = Object.entries(r).filter(([k]) => !KNOWN.test(base(k)) && !addressCols.has(k) && !(guessed && k === nameCol));
    const projectText = answers.map(([k, v]) => answers.length > 1 && !UNLABELED.test(base(k)) ? `${k}: ${v}` : v).join("\n\n");

    const spam = spamScore({ name: name ?? undefined, email: email ?? undefined, message: projectText, fields: [], attribution: hasTouch ? { v: 1, vid: "" } : null });
    const reasons = spam.reasons.filter((x) => !x.startsWith("no tracking data"));
    const isTest = !!email && TEST_EMAIL.test(email);
    if (isTest) reasons.push("Silverback test submission");
    if (SALES_PITCH.test(projectText) || SALES_PITCH.test(name ?? "")) reasons.push("sales pitch");
    if (JOB_SEEKER.test(projectText)) reasons.push("job application");

    const id = r["Submission ID"]
      ? `jotform:${r["Submission ID"]}`
      : `jotform:${fnv([r["Submission Date"], (email ?? "").toLowerCase(), (phone ?? "").replace(/\D/g, ""), name ?? "", projectText.slice(0, 200)].join("|"))}`;

    leads.push({
      externalId: id,
      createdAt,
      type: "form",
      status: reasons.length >= 2 || isTest || reasons.includes("sales pitch") || reasons.includes("job application") ? "spam" : "new",
      spamReasons: reasons.length ? reasons : null,
      name, email, phone,
      message: [projectText, address && `Address: ${address}`].filter(Boolean).join("\n\n") || null,
      formName: formName || "Jotform",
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

/** A Jotform download is named after the form plus a timestamp: "Arch_Air_Services_Short_Form2026-12-28_13_35_47.csv". */
export function formNameFromFile(fileName: string | undefined): string | undefined {
  const n = (fileName ?? "").replace(/\.csv$/i, "").replace(/\d{4}-\d{2}-\d{2}[_\d]*$/, "").replace(/_+/g, " ").trim();
  return n || undefined;
}
