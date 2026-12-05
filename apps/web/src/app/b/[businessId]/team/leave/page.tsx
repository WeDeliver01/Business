"use client";
import { CalendarPlus, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { DecideLeaveDialog, label, LeaveDialog } from "@/components/biz/team";
import { TeamNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { addDays, date, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan, useMe } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["view", "status", "employee_id", "request"] as const;

export default function LeavePage() {
  const { businessID, path } = useBiz();
  const f = useFilters(keys);
  const calendar = f.values.view === "calendar";
  const b = `/b/${businessID}`;
  return (
    <>
      <PageHeader eyebrow="People" title="Leave" description="Requests, approvals and who is away. Approvers see everyone's leave; others see their own and their reports'."
        actions={<Button onClick={() => f.set({ request: "1" })}><CalendarPlus /> Request leave</Button>} />
      <TeamNav />
      <div className="mb-4 flex gap-1 self-start rounded-lg bg-muted p-1" role="tablist" aria-label="Leave view">
        {[["", "Requests"], ["calendar", "Calendar"]].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={f.values.view === k} onClick={() => f.set({ view: k })}
            className={cn("rounded-md px-3 py-1.5 text-sm font-medium", f.values.view === k ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>{l}</button>
        ))}
      </div>
      {calendar ? <Calendar b={b} /> : <Requests status={f.values.status} employeeId={f.values.employee_id} onStatus={(status) => f.set({ status })} b={b} path={path} />}
      {f.values.request && <LeaveDialog onClose={() => f.set({ request: "" })} />}
    </>
  );
}

function Requests({ status, employeeId, onStatus, b, path }: { status: string; employeeId: string; onStatus: (s: string) => void; b: string; path: { businessID: string } }) {
  const { data: me } = useMe();
  const can = useCan();
  const myEmployee = $api.useQuery("get", "/api/v1/businesses/{businessID}/employees/me", { params: { path } }, { retry: false, staleTime: 5 * 60_000 }).data?.id;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/leave-requests", { params: { path, query: { status: status || undefined, employee_id: employeeId || undefined } } });
  const [deciding, setDeciding] = useState<{ r: Schemas["LeaveRequest"]; d: "approve" | "reject" } | null>(null);
  const rows = q.data?.data ?? [];
  const cancel = async (id: string) => {
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/leave-requests/{id}/cancel", { params: { path: { ...path, id } } });
      toast.success("Leave cancelled");
      q.refetch();
    } catch (e) { applyApiError(e); }
  };
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-3">
        <Select aria-label="Status" className="h-9 w-44" value={status} onChange={(e) => onStatus(e.target.value)}>
          <option value="">Any status</option>{["pending", "approved", "rejected", "cancelled"].map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="No leave requests" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Who</TH><TH>Type</TH><TH>Dates</TH><TH numeric>Days</TH><TH>Status</TH><TH>Decision</TH><TH /></TR></THead>
            <TBody>
              {rows.map((r) => {
                const raised = r.requested_by === me?.id;
                // Nobody approves their own leave, except the owner; the API enforces the rest.
                const decide = r.employee_id !== myEmployee || can("business.manage");
                return (
                  <TR key={r.id}>
                    <TD><Link className="font-medium hover:underline" href={`${b}/team/${r.employee_id}`}>{r.employee_name}</Link><div className="text-xs text-muted-foreground">{r.team_name}</div></TD>
                    <TD className="capitalize">{label(r.leave_type)}{r.reason && <div className="max-w-xs truncate text-xs normal-case text-muted-foreground">{r.reason}</div>}</TD>
                    <TD className="tabular">{date(r.start_date)}{r.end_date !== r.start_date && <> to {date(r.end_date)}</>}</TD>
                    <TD numeric>{r.days}</TD>
                    <TD><StatusBadge status={r.status} /></TD>
                    <TD className="text-xs text-muted-foreground">{r.decided_by_name ? <>{r.decided_by_name}, {date(r.decided_at)}{r.decision_note && <div>{r.decision_note}</div>}</> : "-"}</TD>
                    <TD className="text-right whitespace-nowrap">
                      {r.status === "pending" && decide && (
                        <span className="inline-flex gap-2">
                          <Button size="sm" onClick={() => setDeciding({ r, d: "approve" })}>Approve</Button>
                          <Button size="sm" variant="secondary" onClick={() => setDeciding({ r, d: "reject" })}>Reject</Button>
                        </span>
                      )}
                      {(r.status === "pending" || (r.status === "approved" && r.start_date > today())) && (raised || r.employee_id === myEmployee) && <Button size="sm" variant="ghost" onClick={() => cancel(r.id)}>Cancel</Button>}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
      {deciding && <DecideLeaveDialog request={deciding.r} decision={deciding.d} onClose={() => setDeciding(null)} />}
    </>
  );
}

/** Four weeks from a Monday, one row per person with leave in the window. */
function Calendar({ b }: { b: string }) {
  const { path } = useBiz();
  const [start, setStart] = useState(() => monday(today()));
  const days = useMemo(() => Array.from({ length: 28 }, (_, i) => addDays(start, i)), [start]);
  const end = days[days.length - 1];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/leave-calendar", { params: { path, query: { from: start, to: end } } });
  const rows = q.data?.data ?? [];
  const people = [...new Map(rows.map((r) => [r.employee_id, { id: r.employee_id, name: r.employee_name, team: r.team_name }])).values()];
  const fmt = new Intl.DateTimeFormat("en-ZA", { day: "numeric" });
  const wk = new Intl.DateTimeFormat("en-ZA", { weekday: "narrow" });
  const t = today();
  return (
    <Card>
      <CardContent className="p-4">
        <div className="mb-4 flex items-center justify-between">
          <p className="text-sm font-semibold">{date(start)} to {date(end)}</p>
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" aria-label="Previous four weeks" onClick={() => setStart(addDays(start, -28))}><ChevronLeft /></Button>
            <Button size="sm" variant="ghost" onClick={() => setStart(monday(today()))}>Today</Button>
            <Button size="sm" variant="ghost" aria-label="Next four weeks" onClick={() => setStart(addDays(start, 28))}><ChevronRight /></Button>
          </div>
        </div>
        <ErrorNote error={q.error} className="mb-4" />
        {q.isPending ? <Skeleton className="h-40" /> : people.length === 0 ? <Empty title="Nobody is away in these four weeks" /> : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr>
                  <th scope="col" className="w-44 px-2 py-1 text-left font-medium text-muted-foreground">Person</th>
                  {days.map((d) => {
                    const we = isWeekend(d);
                    return <th key={d} scope="col" className={cn("min-w-6 px-0.5 py-1 text-center font-normal", we ? "text-muted-foreground/60" : "text-muted-foreground", d === t && "font-bold text-foreground")}>{wk.format(new Date(d))}<br />{fmt.format(new Date(d))}</th>;
                  })}
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} className="border-t">
                    <th scope="row" className="px-2 py-1.5 text-left font-normal"><Link className="font-medium hover:underline" href={`${b}/team/${p.id}`}>{p.name}</Link>{p.team && <div className="text-muted-foreground">{p.team}</div>}</th>
                    {days.map((d) => {
                      const e = rows.find((r) => r.employee_id === p.id && r.start_date <= d && r.end_date >= d);
                      return (
                        <td key={d} className={cn("p-0.5", isWeekend(d) && "bg-muted/50")}>
                          {e && !isWeekend(d) && <div title={`${label(e.leave_type) || "Away"}, ${e.status}`} className={cn("h-5 rounded-sm", e.status === "approved" ? "bg-series-1" : "border border-dashed border-series-1 bg-series-1/20")} />}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 flex gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-5 rounded-sm bg-series-1" /> Approved</span>
              <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-5 rounded-sm border border-dashed border-series-1 bg-series-1/20" /> Pending</span>
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function monday(d: string) {
  const day = new Date(`${d}T00:00:00Z`).getUTCDay();
  return addDays(d, day === 0 ? -6 : 1 - day);
}
function isWeekend(d: string) {
  const day = new Date(`${d}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}
