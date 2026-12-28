import type { Client } from "@/lib/access";
import type { Period } from "@/lib/period";
import { currentMonth } from "@/lib/reports";
import { PeriodPicker } from "./PeriodPicker";
import { Header, initialsOf } from "./ui";

type Tab = "overview" | "leads" | "ads" | "local" | "seo" | "report" | "log" | "setup";

/**
 * period + base show the date picker (ranges only where the page can show them). keep is the period's query
 * string for pages without a picker, so the tab links still carry the period chosen on another tab.
 */
export function ClientShell({ client, active, isAgency, period, base: pageBase, ranges = false, keep, children }: {
  client: Client; active: Tab; isAgency: boolean; period?: Period; base?: string; ranges?: boolean; keep?: string;
  children: React.ReactNode;
}) {
  const base = `/c/${client.id}`;
  const q = period?.query ?? keep;
  const withQ = (href: string) => (q ? `${href}?${q}` : href);
  const tabs = [
    { href: withQ(base), label: "Overview", current: active === "overview" },
    { href: withQ(`${base}/leads`), label: "Leads", current: active === "leads" },
    { href: withQ(`${base}/ads`), label: "Google Ads", current: active === "ads" },
    { href: withQ(`${base}/local`), label: "Local & Maps", current: active === "local" },
    { href: withQ(`${base}/seo`), label: "SEO", current: active === "seo" },
    { href: withQ(`${base}/report`), label: "Monthly report", current: active === "report" },
    ...(isAgency ? [{ href: withQ(`${base}/log`), label: "Work log", current: active === "log", team: true }] : []),
    ...(isAgency ? [{ href: withQ(`${base}/setup`), label: "Setup", current: active === "setup", team: true }] : []),
  ];
  const right = period && pageBase ? (
    <PeriodPicker base={pageBase} kind={period.kind} label={period.label} dates={period.kind === "range" ? period.dates : undefined}
      rangeKey={period.kind === "range" ? period.key : undefined} prev={period.kind === "month" ? period.prev : undefined}
      next={period.kind === "month" ? period.next : undefined} currentYm={currentMonth(client.timezone)} ranges={ranges} />
  ) : undefined;
  return (
    <>
      <Header title={client.name} sub={client.website?.replace(/^https?:\/\//, "") ?? undefined} initials={initialsOf(client.name)}
        logoUrl={client.logoUrl} home={isAgency ? "/" : base} tabs={tabs} right={right} />
      <main className="gut"><div className="wrap view">{children}</div></main>
    </>
  );
}
