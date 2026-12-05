"use client";
import { CalendarPlus, Pencil } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Comments } from "@/components/biz/comments";
import { BackLink, CountTile, DetailList, Progress } from "@/components/biz/detail";
import { Avatar } from "@/components/biz/people";
import { EmployeeDialog, label, LeaveDialog } from "@/components/biz/team";
import { DocumentsCard } from "@/components/docs/documents-card";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz, useCan, useMe } from "@/lib/hooks/business";

export default function EmployeePage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const { data: me } = useMe();
  const b = `/b/${businessID}`;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/employees/{id}", { params: { path: { ...path, id } } });
  const [dialog, setDialog] = useState<"" | "edit" | "leave">("");
  const e = q.data;
  const self = !!e?.user_id && e.user_id === me?.id;
  const bal = e?.leave_balance;

  return (
    <>
      <BackLink href={`${b}/team`}>Team</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : e && (
        <>
          <PageHeader eyebrow={e.employee_number ?? "Employee"} title={<span className="flex items-center gap-3"><Avatar name={e.full_name} className="size-10 text-sm" />{e.full_name}</span>}
            description={<span className="flex flex-wrap items-center gap-2">{e.job_title ?? "No title"}{e.team_name && <> · {e.team_name}</>}<StatusBadge status={e.status} />{e.on_leave_today && <Badge tone="warning">on leave today</Badge>}</span>}
            actions={
              <>
                {(self || e.can_manage) && <Button variant="secondary" onClick={() => setDialog("leave")}><CalendarPlus /> Request leave</Button>}
                {can("team.manage") && <Button onClick={() => setDialog("edit")}><Pencil /> Edit</Button>}
              </>
            } />
          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <CountTile label="Open tasks" value={e.open_tasks} href={e.user_id ? `${b}/work/tasks?assignee=${e.user_id}&view=all` : undefined} />
            {bal ? (
              <CountTile label={`Annual leave left, ${bal.year}`} value={bal.remaining != null ? `${bal.remaining} days` : "Not set"} hint={`${bal.taken} taken · ${bal.pending} pending`} tone={bal.remaining != null && bal.remaining < 0 ? "critical" : "neutral"} />
            ) : <CountTile label="Leave" value="Private" />}
            <CountTile label="Direct reports" value={(e.direct_reports ?? []).length} />
            <CountTile label="Assets held" value={(e.assets ?? []).length} href={`${b}/assets?custodian_id=${e.id}`} />
          </div>
          <div className="grid gap-6 xl:grid-cols-3">
            <div className="grid content-start gap-6 xl:col-span-2">
              <Card>
                <CardHeader><div><CardTitle>Checklists</CardTitle><CardDescription>Onboarding, offboarding and other runs about this person</CardDescription></div></CardHeader>
                <CardContent>
                  {(e.checklists ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No checklists.</p> : (
                    <ul className="grid gap-3">
                      {(e.checklists ?? []).map((c) => (
                        <li key={c.id}>
                          <Link href={`${b}/checklists/${c.id}`} className="-mx-2 block rounded-md px-2 py-1.5 hover:bg-muted/60">
                            <div className="flex justify-between text-sm"><span className="font-medium">{c.number} {c.name}</span><StatusBadge status={c.status} /></div>
                            <div className="mt-1 flex items-center gap-3"><Progress bp={c.steps_total ? Math.round((c.steps_done / c.steps_total) * 10000) : 0} className="flex-1" /><span className="text-xs tabular text-muted-foreground">{c.steps_done}/{c.steps_total}</span></div>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><div><CardTitle>Leave</CardTitle>{bal && <CardDescription>{bal.note}</CardDescription>}</div>
                  <Link className="text-sm font-semibold hover:underline" href={`${b}/team/leave?employee_id=${e.id}`}>All</Link></CardHeader>
                <CardContent>
                  {(e.leave ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No leave requests, or you may not see them.</p> : (
                    <ul className="grid gap-2">
                      {(e.leave ?? []).slice(0, 8).map((l) => (
                        <li key={l.id} className="flex items-center justify-between gap-3 text-sm">
                          <span><span className="font-medium capitalize">{label(l.leave_type)}</span> <span className="text-muted-foreground">{date(l.start_date)} to {date(l.end_date)} · {l.days} days</span></span>
                          <StatusBadge status={l.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
              {e.can_manage && <Comments entityType="employee" entityId={id} />}
            </div>
            <div className="grid content-start gap-6">
              <Card>
                <CardHeader><CardTitle>Details</CardTitle></CardHeader>
                <CardContent>
                  <DetailList cols={1} items={[
                    ["Email", e.email && <a className="hover:underline" href={`mailto:${e.email}`}>{e.email}</a>],
                    ["Phone", e.phone && <a className="hover:underline" href={`tel:${e.phone}`}>{e.phone}</a>],
                    ["Reports to", e.manager_id && <Link className="hover:underline" href={`${b}/team/${e.manager_id}`}>{e.manager_name}</Link>],
                    ["Team", e.team_name],
                    ["Business role", e.role],
                    ...(e.details_visible ? [
                      ["Employment", label(e.employment_type)] as [string, string],
                      ["Started", e.start_date ? date(e.start_date) : null] as [string, string | null],
                      ["Ends", e.end_date ? date(e.end_date) : null] as [string, string | null],
                      ["Annual leave", e.annual_leave_days != null ? `${e.annual_leave_days} days a year` : null] as [string, string | null],
                    ] : []),
                  ]} />
                </CardContent>
              </Card>
              {(e.direct_reports ?? []).length > 0 && (
                <Card>
                  <CardHeader><CardTitle>Direct reports</CardTitle></CardHeader>
                  <CardContent>
                    <ul className="grid gap-2">
                      {(e.direct_reports ?? []).map((r) => (
                        <li key={r.id}><Link href={`${b}/team/${r.id}`} className="flex items-center gap-3 text-sm hover:underline"><Avatar name={r.full_name} />{r.full_name}<span className="text-muted-foreground">{r.job_title}</span></Link></li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}
              {(e.assets ?? []).length > 0 && (
                <Card>
                  <CardHeader><CardTitle>Assets held</CardTitle></CardHeader>
                  <CardContent>
                    <ul className="grid gap-2 text-sm">
                      {(e.assets ?? []).map((a) => <li key={a.id} className="flex justify-between"><Link className="hover:underline" href={`${b}/assets/${a.id}`}>{a.tag} {a.name}</Link><StatusBadge status={a.status} /></li>)}
                    </ul>
                  </CardContent>
                </Card>
              )}
              {e.details_visible && <DocumentsCard linkedType="employee" linkedId={id} />}
            </div>
          </div>
          {dialog === "edit" && <EmployeeDialog employee={e} onClose={() => setDialog("")} />}
          {dialog === "leave" && <LeaveDialog employeeId={self ? undefined : id} onClose={() => setDialog("")} />}
        </>
      )}
    </>
  );
}
