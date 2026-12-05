"use client";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { DecideLeaveDialog } from "@/components/biz/team";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, type Schemas } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const kinds: Record<string, string> = { purchase_request: "Purchase request", purchase_order: "Purchase order", leave_request: "Leave" };
const tabs: [string, string][] = [["", "Everything"], ["purchasing", "Purchasing"], ["leave", "Leave"]];

export default function ApprovalsPage() {
  const { businessID, path } = useBiz();
  const f = useFilters(["kind"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/approvals", { params: { path, query: f.query } });
  const [deciding, setDeciding] = useState<{ a: Schemas["Approval"]; d: "approve" | "reject" } | null>(null);
  const rows = q.data?.data ?? [];
  const counts = q.data?.counts ?? {};
  const b = `/b/${businessID}`;
  return (
    <>
      <PageHeader eyebrow="Business" title="Approvals" description="Everything waiting for your decision, oldest first. Purchase orders open in full; leave can be decided here." />
      <div role="tablist" aria-label="Approval type" className="mb-4 flex w-fit gap-1 rounded-lg bg-muted p-1">
        {tabs.map(([k, l]) => {
          const n = k === "" ? (counts.purchasing ?? 0) + (counts.leave ?? 0) : counts[k] ?? 0;
          return (
            <button key={k} type="button" role="tab" aria-selected={f.values.kind === k} onClick={() => f.set({ kind: k })}
              className={cn("flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium", f.values.kind === k ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {l}{n > 0 && <Badge tone="dark">{n}</Badge>}
            </button>
          );
        })}
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="Nothing is waiting for you" body={q.data?.note} /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>What</TH><TH>Requested by</TH><TH>Submitted</TH><TH>Needed by</TH><TH numeric>Amount</TH><TH /></TR></THead>
            <TBody>
              {rows.map((a) => (
                <TR key={`${a.kind}-${a.id}`}>
                  <TD>
                    <Link href={`${b}${a.href}`} className="font-medium hover:underline">{a.reference}</Link> <Badge>{kinds[a.kind] ?? a.kind}</Badge>
                    <p className="text-xs text-muted-foreground">{a.summary}</p>
                  </TD>
                  <TD>{a.requester_name}{a.own_request && <Badge className="ml-2">raised by you</Badge>}</TD>
                  <TD className="tabular text-muted-foreground">{date(a.submitted_at)}</TD>
                  <TD className="tabular">{a.needed_by ? date(a.needed_by) : "-"}</TD>
                  <TD numeric>{a.amount_cents != null ? money(a.amount_cents) : "-"}</TD>
                  <TD className="text-right whitespace-nowrap">
                    {a.kind === "leave_request" ? (
                      <span className="inline-flex gap-2">
                        <Button size="sm" onClick={() => setDeciding({ a, d: "approve" })}>Approve</Button>
                        <Button size="sm" variant="secondary" onClick={() => setDeciding({ a, d: "reject" })}>Reject</Button>
                      </span>
                    ) : (
                      <Button asChild size="sm" variant="secondary"><Link href={`${b}${a.href}`}>Review <ArrowRight /></Link></Button>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {deciding && <DecideLeaveDialog request={{ id: deciding.a.id, employee_name: deciding.a.reference, summary: deciding.a.summary }} decision={deciding.d} onClose={() => setDeciding(null)} />}
    </>
  );
}
