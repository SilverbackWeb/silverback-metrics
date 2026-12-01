/**
 * "New lead" email alerts, sent through Resend (https://resend.com, free tier: 3,000 emails a month).
 *
 * Who gets them:
 *  - everyone in ALERT_EMAILS (comma-separated Worker secret/var, e.g. the Silverback team), for every client
 *  - everyone in the client's own alert list (Setup tab → New lead emails)
 * Spam leads are never emailed. With no RESEND_API_KEY set, alerts are skipped quietly.
 * An alert that fails is logged and never stops the lead from being saved.
 */
import { CHANNEL_LABELS, type Channel } from "./attribution";

export type AlertLead = {
  id: string;
  type: string;
  status: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  message: string | null;
  formName: string | null;
  pageUrl: string | null;
  channel: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  landingPage: string | null;
  callDurationSec?: number | null;
  valueCents: number | null;
};
export type AlertClient = { id: string; name: string; alertEmails: string[] };

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Split a free-typed list ("a@x.com, b@y.com\nc@z.com") into clean, unique addresses. */
export function parseEmailList(raw: string | null | undefined): string[] {
  return [...new Set(String(raw ?? "").split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter((s) => EMAIL_RE.test(s)))];
}

export function alertRecipients(client: AlertClient): string[] {
  return [...new Set([...parseEmailList(process.env.ALERT_EMAILS), ...client.alertEmails.map((e) => e.toLowerCase())])];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function buildAlert(client: AlertClient, lead: AlertLead, appUrl: string) {
  const channel = lead.channel ? CHANNEL_LABELS[lead.channel as Channel] ?? lead.channel : "Unknown";
  const kind = lead.type === "call" ? "call" : "form lead";
  const who = lead.name || lead.email || lead.phone || "Someone";
  const subject = `New ${kind} for ${client.name}: ${who} (${channel})`;
  const link = `${appUrl.replace(/\/$/, "")}/c/${client.id}/leads/${lead.id}`;
  const sourceLine = [lead.utmSource, lead.utmMedium].filter(Boolean).join(" / ");
  const rows: [string, string | null | undefined][] = [
    ["Name", lead.name],
    ["Email", lead.email],
    ["Phone", lead.phone],
    ["Source", channel + (sourceLine ? ` (${sourceLine})` : "")],
    ["Campaign", lead.utmCampaign],
    ["Keyword", lead.utmTerm],
    ["Landing page", lead.landingPage],
    ["Form", lead.formName],
    ["Submitted on", lead.pageUrl],
    ["Call length", lead.callDurationSec ? `${Math.floor(lead.callDurationSec / 60)}m ${lead.callDurationSec % 60}s` : null],
    ["Value", lead.valueCents ? `$${(lead.valueCents / 100).toLocaleString("en-US")}` : null],
    ["Message", lead.message],
  ];
  const shown = rows.filter(([, v]) => v);
  const text = [`New ${kind} for ${client.name}`, "", ...shown.map(([k, v]) => `${k}: ${v}`), "", `Open it: ${link}`].join("\n");
  const html = `<div style="font-family:-apple-system,Segoe UI,Arial,sans-serif;font-size:14px;color:#1a1a1a;max-width:560px">
<h2 style="font-size:18px;margin:0 0 12px">New ${kind} for ${esc(client.name)}</h2>
<table style="border-collapse:collapse;width:100%">${shown.map(([k, v]) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#666;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;white-space:pre-wrap">${esc(String(v))}</td></tr>`).join("")}</table>
<p style="margin:18px 0"><a href="${esc(link)}" style="background:#1a1a1a;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Open in Silverback Metrics</a></p>
<p style="color:#888;font-size:12px">You get this because you're on the new lead list for ${esc(client.name)}.</p></div>`;
  return { subject, text, html, replyTo: lead.email && EMAIL_RE.test(lead.email) ? lead.email : undefined };
}

/** Send the alert. Returns how many emails were sent (0 when skipped). Never throws. */
export async function sendLeadAlert(client: AlertClient, lead: AlertLead, appUrl: string): Promise<number> {
  try {
    const key = process.env.RESEND_API_KEY;
    if (!key || lead.status === "spam") return 0;
    const to = alertRecipients(client);
    if (!to.length) return 0;
    const msg = buildAlert(client, lead, appUrl);
    const from = process.env.ALERT_FROM || "Silverback Metrics <alerts@silverbackweb.com>";
    // One email per person, so clients never see each other's (or the team's) addresses.
    const res = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(to.map((addr) => ({ from, to: [addr], subject: msg.subject, html: msg.html, text: msg.text, ...(msg.replyTo ? { reply_to: msg.replyTo } : {}) }))),
    });
    if (!res.ok) { console.error("lead alert failed", res.status, await res.text().catch(() => "")); return 0; }
    return to.length;
  } catch (e) {
    console.error("lead alert failed", e);
    return 0;
  }
}
