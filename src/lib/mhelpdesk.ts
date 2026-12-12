/**
 * mHelpDesk embedded request forms (secure1.mhelpdesk.com iframe).
 *
 * mHelpDesk has no webhook, Zapier app or public API for new requests, so the lead is captured in the browser:
 * - public/mhd.js runs inside the mHelpDesk iframe (pasted into the form's "Analytics code" box). When a request
 *   is submitted successfully it posts the answers to the parent page.
 * - public/t.js on the client's site receives that message and sends an "embed_lead" beacon to /api/collect,
 *   with the visitor ID, so the lead gets full first/last touch attribution.
 */
import { deriveContact, type ParsedField, type ParsedLead } from "./elementor";

export const MHD_SOURCE = "mhelpdesk";
export const MHD_FORM_NAME = "mHelpDesk request form";

export type EmbedLeadData = { provider?: unknown; id?: unknown; fields?: unknown };

const SUBMISSION_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Validate an embed_lead beacon's data. Returns null when it isn't a usable mHelpDesk submission. */
export function parseMhelpdeskLead(data: EmbedLeadData | null | undefined): { id: string; lead: ParsedLead } | null {
  if (!data || data.provider !== "mhelpdesk") return null;
  const id = typeof data.id === "string" && SUBMISSION_ID.test(data.id) ? data.id : null;
  if (!id || !Array.isArray(data.fields)) return null;

  const fields: ParsedField[] = [];
  for (const f of data.fields.slice(0, 40)) {
    if (!f || typeof f !== "object") continue;
    const r = f as Record<string, unknown>;
    const value = typeof r.value === "string" ? r.value.trim().slice(0, 4000) : "";
    if (!value) continue;
    fields.push({
      id: String(r.id ?? "").slice(0, 100),
      label: typeof r.label === "string" ? r.label.trim().slice(0, 200) : undefined,
      type: typeof r.type === "string" ? r.type.slice(0, 30) : undefined,
      value,
    });
  }
  if (!fields.length) return null;

  const lead = deriveContact({ fields, attribution: null });
  // The ticket "Type" dropdown is useful context (Residential / Commercial ...), keep it in the form name.
  const type = fields.find((f) => /^ddlTicketType$/i.test(f.id) || /request type/i.test(f.label ?? ""))?.value;
  lead.formName = type ? `${MHD_FORM_NAME} (${type})` : MHD_FORM_NAME;
  lead.formId = MHD_SOURCE;
  return { id, lead };
}
