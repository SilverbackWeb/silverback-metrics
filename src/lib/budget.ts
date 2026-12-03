/**
 * A lead's answer to a "budget" question, from any form (Google Ads lead form custom questions, Elementor, Jotform...),
 * and whether it's under a dollar amount, for the Leads tab's budget column and filter. Pure, unit-tested.
 */
type Raw = { answers?: Record<string, unknown>; fields?: { id?: string; label?: string; value?: unknown }[] } | null | undefined;

const BUDGET_RE = /budget/i;

export function budgetOf(raw: unknown): string | null {
  const r = raw as Raw;
  if (r && typeof r === "object") {
    for (const [k, v] of Object.entries(r.answers ?? {})) if (BUDGET_RE.test(k) && String(v ?? "").trim()) return String(v).trim();
    for (const f of Array.isArray(r.fields) ? r.fields : []) {
      if ((BUDGET_RE.test(f.label ?? "") || BUDGET_RE.test(f.id ?? "")) && String(f.value ?? "").trim()) return String(f.value).trim();
    }
  }
  return null;
}

/** Dollar amounts in a budget answer: "$40k-$60k" → [40000, 60000], "Under $40,000" → [40000], "$1.5M+" → [1500000]. */
export function amountsIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.replace(/,/g, "").matchAll(/(\d+(?:\.\d+)?)\s*([km])?\b/gi)) {
    const n = Number(m[1]) * (m[2]?.toLowerCase() === "k" ? 1_000 : m[2]?.toLowerCase() === "m" ? 1_000_000 : 1);
    if (!Number.isNaN(n)) out.push(n);
  }
  return out;
}

/** True when the whole budget range is below `dollars` ("Under $40k", "$20k-$35k"). Unreadable answers are never "under". */
export function budgetUnder(budget: string | null, dollars: number): boolean {
  if (!budget) return false;
  const nums = amountsIn(budget);
  if (!nums.length) return false;
  const top = Math.max(...nums);
  return /under|less than|below|up to|<|max/i.test(budget) ? top <= dollars : top < dollars;
}
