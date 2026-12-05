"use client";
import { Plus, Search } from "lucide-react";
import Link from "next/link";
import { CountTile } from "@/components/biz/detail";
import { Avatar } from "@/components/biz/people";
import { EmployeeDialog, employeeStatuses, label, useTeams } from "@/components/biz/team";
import { TeamNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["status", "team_id", "q", "new"] as const;

export default function TeamDirectoryPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const f = useFilters(keys);
  const { new: _n, ...query } = f.query;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/employees", { params: { path, query } });
  const all = $api.useQuery("get", "/api/v1/businesses/{businessID}/employees", { params: { path, query: { status: "all" } } });
  const teams = useTeams().data?.data ?? [];
  const rows = q.data?.data ?? [];
  const everyone = all.data?.data ?? [];
  const b = `/b/${businessID}`;
  const count = (s: string) => everyone.filter((e) => e.status === s).length;
  return (
    <>
      <PageHeader eyebrow="People" title="Team" description="Who works here, what they do and who they report to. Employment details are visible to managers and the person themselves."
        actions={can("team.manage") && <Button onClick={() => f.set({ new: "1" })}><Plus /> Add employee</Button>} />
      <TeamNav />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <CountTile label="Active" value={count("active")} href={`${b}/team?status=active`} />
        <CountTile label="Onboarding" value={count("onboarding")} href={`${b}/team?status=onboarding`} tone={count("onboarding") > 0 ? "attention" : "neutral"} />
        <CountTile label="Offboarding" value={count("offboarding")} href={`${b}/team?status=offboarding`} />
        <CountTile label="On leave today" value={everyone.filter((e) => e.on_leave_today).length} href={`${b}/team/leave?view=calendar`} />
      </div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="relative">
          <span className="sr-only">Search people</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input className="h-9 w-56 pl-9" placeholder="Name or job title" defaultValue={f.values.q} onKeyDown={(e) => e.key === "Enter" && f.set({ q: e.currentTarget.value })} onBlur={(e) => f.set({ q: e.target.value })} />
        </label>
        <Select aria-label="Status" className="h-9 w-40" value={f.values.status} onChange={(e) => f.set({ status: e.target.value })}>
          <option value="">Current staff</option>{employeeStatuses.map((s) => <option key={s} value={s}>{s}</option>)}<option value="all">Everyone</option>
        </Select>
        <Select aria-label="Team" className="h-9 w-44" value={f.values.team_id} onChange={(e) => f.set({ team_id: e.target.value })}>
          <option value="">All teams</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="Nobody here yet" body="Add employees to manage teams, leave and onboarding." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Name</TH><TH>Team</TH><TH>Reports to</TH><TH>Employment</TH><TH>Status</TH><TH numeric>Open tasks</TH></TR></THead>
            <TBody>
              {rows.map((e) => (
                <TR key={e.id}>
                  <TD>
                    <Link href={`${b}/team/${e.id}`} className="flex items-center gap-3">
                      <Avatar name={e.full_name} />
                      <span><span className="block font-medium hover:underline">{e.full_name}</span><span className="block text-xs text-muted-foreground">{e.job_title ?? "No title"}</span></span>
                    </Link>
                  </TD>
                  <TD>{e.team_name ?? <span className="text-muted-foreground">-</span>}</TD>
                  <TD>{e.manager_id ? <Link className="hover:underline" href={`${b}/team/${e.manager_id}`}>{e.manager_name}</Link> : <span className="text-muted-foreground">-</span>}</TD>
                  <TD className="text-muted-foreground">{e.details_visible ? label(e.employment_type) : "-"}</TD>
                  <TD><span className="flex items-center gap-2"><StatusBadge status={e.status} />{e.on_leave_today && <Badge tone="warning">on leave</Badge>}</span></TD>
                  <TD numeric>{e.user_id ? <Link className="hover:underline" href={`${b}/work/tasks?assignee=${e.user_id}&view=all`}>{e.open_tasks}</Link> : "-"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {f.values.new && <EmployeeDialog onClose={() => f.set({ new: "" })} />}
    </>
  );
}
