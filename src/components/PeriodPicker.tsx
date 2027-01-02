"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RANGES } from "@/lib/period";

/** Month arrows plus a menu of date ranges. Picking one keeps it on every tab (see lib/period). */
export function PeriodPicker({ base, kind, label, dates, rangeKey, prev, next, currentYm, ranges }: {
  base: string; kind: "month" | "range"; label: string; dates?: string; rangeKey?: string;
  prev?: string; next?: string | null; currentYm: string; ranges: boolean;
}) {
  const router = useRouter();
  return (
    <>
      {kind === "month" ? (
        <>
          {prev && <Link className="pill" href={`${base}?m=${prev}`} aria-label="Previous month">‹</Link>}
          <span className="pill on">{label}</span>
          {next ? <Link className="pill" href={`${base}?m=${next}`} aria-label="Next month">›</Link> : null}
        </>
      ) : <span className="pill on" title={label}>{dates}</span>}
      {ranges && (
        <select className="pill period" aria-label="Date range" value={kind === "range" ? rangeKey : "month"}
          onChange={(e) => router.push(e.target.value === "month" ? `${base}?m=${currentYm}` : `${base}?r=${e.target.value}`)}>
          <option value="month">Month by month</option>
          {RANGES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
        </select>
      )}
    </>
  );
}
