"use client";
import { AlertTriangle, ArrowRight, CalendarOff, CircleAlert, Info, Plus } from "lucide-react";
import Link from "next/link";
import { CountTile } from "@/components/biz/detail";
import { MetricTile } from "@/components/metric";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, type Schemas } from "@/lib/api/client";
import { drillHref } from "@/lib/drill";
import { date, money, moneyCompact } from "@/lib/format";
import { useBiz, useBusiness, useCan, useMe } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

const sections: { key: string; title: string }[] = [
  { key: "work", title: "Work" },
  { key: "crm", title: "Customers and pipeline" },
  { key: "team", title: "People" },
  { key: "operations", title: "Operations" },
  { key: "purchasing", title: "Purchasing" },
];

export default function BusinessOverviewPage() {
  const { businessID, path } = useBiz();
  const { data: biz } = useBusiness();
  const { data: me } = useMe();
  const can = useCan();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/overview", { params: { path } });
  const o = q.data;
  const b = `/b/${businessID}`;
  const first = me?.full_name?.split(" ")[0];

  return (
    <>
      <PageHeader
        eyebrow={o ? `Business overview · ${date(o.as_of)}` : "Business overview"}
        title={first ? `Good to see you, ${first}` : biz?.trading_name || biz?.legal_name || "Overview"}
        description="What needs doing across customers, work, people and operations. Every figure opens the records behind it."
        actions={
          <>
            {can("crm.manage") && <Button asChild variant="secondary"><Link href={`${b}/crm/leads?new=1`}><Plus /> Lead</Link></Button>}
            <Button asChild><Link href={`${b}/work/tasks?new=1`}><Plus /> Task</Link></Button>
          </>
        }
      />
      <ErrorNote error={q.error} className="mb-6" />
      {q.isPending ? (
        <div className="grid gap-4"><Skeleton className="h-28" /><Skeleton className="h-64" /></div>
      ) : o && (
        <div className="grid gap-6">
          <div className="grid gap-6 xl:grid-cols-3">
            <ActionList actions={o.actions ?? []} businessId={businessID} className="xl:col-span-2" />
            <MyWork items={o.my_work ?? []} businessId={businessID} />
          </div>

          {sections.map((s) => {
            const tiles = (o.tiles ?? []).filter((t) => t.section === s.key);
            if (tiles.length === 0) return null;
            return (
              <section key={s.key} aria-labelledby={`sec-${s.key}`}>
                <h2 id={`sec-${s.key}`} className="label-caps mb-3 text-[11px] text-muted-foreground">{s.title}</h2>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {tiles.map((t) => (
                    <CountTile key={t.key} label={t.label} href={`${b}${t.href}`}
                      tone={t.tone === "critical" ? "critical" : t.tone === "attention" ? "attention" : "neutral"}
                      value={t.unit === "cents" ? money(t.value, { whole: true }) : t.value.toLocaleString("en-ZA")} />
                  ))}
                </div>
              </section>
            );
          })}

          <div className="grid gap-6 lg:grid-cols-3">
            {(o.pipeline?.length ?? 0) > 0 && <PipelineCard stages={o.pipeline ?? []} businessId={businessID} />}
            {can("team.view") && <AwayCard away={o.away_this_week ?? []} businessId={businessID} />}
            {(o.finance?.length ?? 0) > 0 && (
              <Card>
                <CardHeader>
                  <div><CardTitle>Financial snapshot</CardTitle><CardDescription>From the books. Open Finance for the detail.</CardDescription></div>
                  <Link href={`${b}/finance`} className="inline-flex items-center gap-1 text-sm font-semibold whitespace-nowrap hover:underline">Finance <ArrowRight className="size-4" /></Link>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
                  {(o.finance ?? []).slice(0, 4).map((m) => <MetricTile key={m.key} m={m} businessId={businessID} className="p-4 shadow-none" />)}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      )}
    </>
  );
}

const severity = {
  critical: { icon: CircleAlert, ink: "text-critical", wash: "bg-critical-wash/40" },
  warning: { icon: AlertTriangle, ink: "text-warning", wash: "bg-warning-wash/50" },
  info: { icon: Info, ink: "text-on-tertiary-fixed-variant", wash: "bg-muted/60" },
} as const;

function ActionList({ actions, businessId, className }: { actions: Schemas["ActionItem"][]; businessId: string; className?: string }) {
  return (
    <Card className={className}>
      <CardHeader><div><CardTitle>Needs attention</CardTitle><CardDescription>Operational and financial items, most urgent first.</CardDescription></div></CardHeader>
      <CardContent>
        {actions.length === 0 ? <Empty title="Nothing needs attention" body="Overdue work, waiting approvals and money matters appear here." /> : (
          <ul className="grid gap-2">
            {actions.map((a) => {
              const s = severity[a.severity as keyof typeof severity] ?? severity.info;
              const href = a.href ? `/b/${businessId}${a.href}` : drillHref(businessId, a.drill);
              const body = (
                <div className={cn("flex items-start gap-3 rounded-lg px-3 py-2.5", s.wash, href && "hover:bg-muted")}>
                  <s.icon className={cn("mt-0.5 size-4 shrink-0", s.ink)} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">{a.title}</p>
                    {a.body && <p className="text-sm text-muted-foreground">{a.body}</p>}
                  </div>
                  {a.workspace === "finance" && <Badge tone="dark">Finance</Badge>}
                  {href && <ArrowRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
                </div>
              );
              return <li key={a.code}>{href ? <Link href={href}>{body}</Link> : body}</li>;
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function MyWork({ items, businessId }: { items: Schemas["WorkItem"][]; businessId: string }) {
  const b = `/b/${businessId}`;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>My work</CardTitle><CardDescription>Tasks and checklist steps assigned to you</CardDescription></div>
        <Link href={`${b}/work/tasks?view=mine`} className="text-sm font-semibold whitespace-nowrap hover:underline">All</Link>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? <p className="text-sm text-muted-foreground">Nothing assigned to you. Enjoy it.</p> : (
          <ul className="grid gap-1">
            {items.map((w) => {
              const href = w.kind === "task" ? `${b}/work/tasks/${w.id}` : `${b}/checklists/${w.parent_id}`;
              const late = w.due_date && w.due_date < today;
              return (
                <li key={w.id}>
                  <Link href={href} className="-mx-2 flex items-baseline justify-between gap-3 rounded-md px-2 py-2 hover:bg-muted/70">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{w.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">{w.kind === "task" ? w.number : "Checklist step"}{w.context ? ` · ${w.context}` : ""}</span>
                    </span>
                    <span className={cn("shrink-0 text-xs tabular", late ? "font-semibold text-critical" : "text-muted-foreground")}>{w.due_date ? date(w.due_date) : "No date"}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function PipelineCard({ stages, businessId }: { stages: Schemas["PipelineStage"][]; businessId: string }) {
  const max = Math.max(1, ...stages.map((s) => s.value_cents));
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>Open pipeline</CardTitle><CardDescription>Estimated value by stage</CardDescription></div>
        <Link href={`/b/${businessId}/crm`} className="text-sm font-semibold whitespace-nowrap hover:underline">Board</Link>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-3">
          {stages.map((s) => (
            <li key={s.id}>
              <Link href={`/b/${businessId}/crm/leads?stage_id=${s.id}`} className="block rounded-md hover:bg-muted/60">
                <div className="flex justify-between text-sm"><span className="font-medium">{s.name}</span><span className="tabular text-muted-foreground">{s.count} · {moneyCompact(s.value_cents)}</span></div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-series-1" style={{ width: `${(s.value_cents / max) * 100}%` }} /></div>
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function AwayCard({ away, businessId }: { away: Schemas["AwayEntry"][]; businessId: string }) {
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>Away this week</CardTitle><CardDescription>Approved leave over the next seven days</CardDescription></div>
        <Link href={`/b/${businessId}/team/leave?view=calendar`} className="text-sm font-semibold whitespace-nowrap hover:underline">Calendar</Link>
      </CardHeader>
      <CardContent>
        {away.length === 0 ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><CalendarOff className="size-4" /> Everyone is in.</p> : (
          <ul className="grid gap-2">
            {away.map((a) => (
              <li key={`${a.employee_id}-${a.start_date}`} className="flex justify-between gap-3 text-sm">
                <Link href={`/b/${businessId}/team/${a.employee_id}`} className="font-medium hover:underline">{a.name}</Link>
                <span className="tabular text-muted-foreground">{date(a.start_date)} to {date(a.end_date)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
