import type { WorkItem } from "@/lib/work-log";

export function Check() {
  return (
    <span className="ck" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="12" height="12"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </span>
  );
}

/** A work log entry's body: the one-line why, then the checklist of what was done. */
export function WorkChecklist({ summary, items, url }: { summary: string | null; items: WorkItem[]; url?: string | null }) {
  return (
    <div className="wl-body">
      {summary && <p className="wl-sum">{summary}</p>}
      {items.length > 0 && (
        <ul className="wl-list">
          {items.map((it, i) => (
            <li key={i}><Check /><div><span className="wl-what">{it.text}</span>{it.why && <span className="wl-why">{it.why}</span>}</div></li>
          ))}
        </ul>
      )}
      {url && <a className="wl-link" href={url} target="_blank" rel="noreferrer">{url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a>}
    </div>
  );
}
