"use client";
import Link from "next/link";
import { CountTile } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";

const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : "No data");

/**
 * Operational performance: sales, delivery, people and upkeep. Every figure is counted from the
 * records it links to; financial performance is in Finance reports.
 */
export default function InsightsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const b = `/b/${businessID}`;
  const crm = $api.useQuery("get", "/api/v1/businesses/{businessID}/crm/summary", { params: { path } }, { enabled: can("crm.view") });
  const leads = $api.useQuery("get", "/api/v1/businesses/{businessID}/leads", { params: { path, query: { status: "all", created: "30d" } } }, { enabled: can("crm.view") });
  const tasks = $api.useQuery("get", "/api/v1/businesses/{businessID}/tasks/summary", { params: { path } });
  const projects = $api.useQuery("get", "/api/v1/businesses/{businessID}/work/projects", { params: { path } });
  const runs = $api.useQuery("get", "/api/v1/businesses/{businessID}/workflow-runs", { params: { path } });
  const people = $api.useQuery("get", "/api/v1/businesses/{businessID}/employees", { params: { path } }, { enabled: can("team.view") });
  const assets = $api.useQuery("get", "/api/v1/businesses/{businessID}/asset-register", { params: { path } }, { enabled: can("assets.view") });
  const stock = $api.useQuery("get", "/api/v1/businesses/{businessID}/stock", { params: { path } }, { enabled: can("inventory.view") });

  const c = crm.data;
  const t = tasks.data;
  const pj = projects.data?.data ?? [];
  const sources = Object.entries((leads.data?.data ?? []).reduce<Record<string, number>>((m, l) => {
    const k = (l.source ?? "not recorded").replace(/_/g, " ");
    m[k] = (m[k] ?? 0) + 1;
    return m;
  }, {})).sort((a, b) => b[1] - a[1]);
  const health = (["on_track", "at_risk", "off_track"] as const).map((h) => [h, pj.filter((p) => p.health === h).length] as const);
  const emps = people.data?.data ?? [];
  const teams = Object.entries(emps.reduce<Record<string, number>>((m, e) => { const k = e.team_name ?? "No team"; m[k] = (m[k] ?? 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  const loading = tasks.isPending || projects.isPending;

  return (
    <>
      <PageHeader eyebrow="Business" title="Performance" description="How the business is running: sales, delivery, people and upkeep. Each figure opens the records it counts. Profit and cash are in Finance reports." />
      <ErrorNote error={tasks.error ?? projects.error} className="mb-4" />
      {loading ? <Skeleton className="h-64" /> : (
        <div className="grid gap-8">
          {c && (
            <Section title="Sales" note={c.definition}>
              <CountTile label="Open pipeline" value={money(c.open_value_cents, { whole: true })} href={`${b}/crm`} hint={`${c.open_leads} open leads`} />
              <CountTile label="Win rate, 90 days" value={c.conversion_rate_bp != null ? `${Math.round(c.conversion_rate_bp / 100)}%` : "No closed leads"} href={`${b}/crm/leads?status=won`} hint={`${c.won_90d} won, ${c.lost_90d} lost`} />
              <CountTile label="New leads, 30 days" value={c.new_leads_30d} href={`${b}/crm/leads?status=all&created=30d`} />
              <CountTile label="Customers not contacted in 60 days" value={c.customers_untouched_60d} href={`${b}/crm/customers?untouched=60`} tone={c.customers_untouched_60d > 0 ? "attention" : "neutral"} hint={`of ${c.customers} customers`} />
            </Section>
          )}
          {t && (
            <Section title="Delivery">
              <CountTile label="Tasks on time, 30 days" value={pct(t.on_time_30d, t.due_30d)} hint={`${t.on_time_30d} of ${t.due_30d} due tasks done by their date`} />
              <CountTile label="Done, 30 days" value={t.done_30d} href={`${b}/work/tasks?status=done&view=all`} />
              {t.team_visible && <CountTile label="Overdue across the team" value={t.team_overdue} href={`${b}/work/tasks?view=all&due=overdue`} tone={t.team_overdue > 0 ? "critical" : "neutral"} hint={`${t.team_open} open`} />}
              <CountTile label="Checklists with overdue steps" value={(runs.data?.data ?? []).filter((r) => r.steps_overdue > 0).length} href={`${b}/checklists?attention=overdue`} />
            </Section>
          )}
          <div className="grid gap-6 lg:grid-cols-3">
            {sources.length > 0 && <Bars title="Where leads came from" description="Leads captured in the last 30 days, by source" rows={sources} href={() => `${b}/crm/leads?status=all&created=30d`} />}
            <Bars title="Project health" description="Current projects" rows={health.map(([h, n]) => [h.replace("_", " "), n])} href={(i) => `${b}/work/projects?health=${health[i]![0]}`} />
            {teams.length > 0 && <Bars title="People by team" description="Current staff" rows={teams} href={() => `${b}/team`} />}
          </div>
          {(assets.data || stock.data) && (
            <Section title="Upkeep and stock">
              {assets.data && <CountTile label="Assets due a service" value={assets.data.data?.filter((a) => a.maintenance_due).length ?? 0} href={`${b}/assets?attention=maintenance`} />}
              {assets.data && <CountTile label="Warranties ending in 30 days" value={assets.data.data?.filter((a) => a.warranty_expiring_soon).length ?? 0} href={`${b}/assets?attention=warranty`} />}
              {stock.data && <CountTile label="Products to reorder" value={stock.data.data?.filter((s) => s.below_reorder).length ?? 0} href={`${b}/inventory?filter=reorder`} />}
              {stock.data && <CountTile label="Negative stock" value={stock.data.data?.filter((s) => Number(s.on_hand) < 0).length ?? 0} href={`${b}/inventory?filter=negative`} />}
            </Section>
          )}
          {can("reports.view") && (
            <p className="text-sm text-muted-foreground">For revenue, margin, cash flow and profitability by project or customer, open <Link className="font-semibold text-foreground hover:underline" href={`${b}/finance/reports`}>Finance reports</Link>.</p>
          )}
        </div>
      )}
    </>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="label-caps mb-3 text-[11px] text-muted-foreground">{title}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
      {note && <p className="mt-2 text-xs text-muted-foreground">{note}</p>}
    </section>
  );
}

/** One series of counts as horizontal bars, each labelled with its value and linked to its records. */
function Bars({ title, description, rows, href }: { title: string; description: string; rows: (readonly [string, number])[]; href: (i: number) => string }) {
  const max = Math.max(1, ...rows.map(([, n]) => n));
  return (
    <Card>
      <CardHeader><div><CardTitle>{title}</CardTitle><CardDescription>{description}</CardDescription></div></CardHeader>
      <CardContent>
        <ul className="grid gap-3">
          {rows.map(([k, n], i) => (
            <li key={k}>
              <Link href={href(i)} title={`${k}: ${n}`} className="block rounded-md hover:bg-muted/60">
                <div className="flex justify-between text-sm"><span className="capitalize">{k}</span><span className="tabular text-muted-foreground">{n}</span></div>
                <div className="mt-1 h-2 rounded-full bg-muted"><div className="h-full rounded-full bg-series-1" style={{ width: `${(n / max) * 100}%` }} /></div>
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
