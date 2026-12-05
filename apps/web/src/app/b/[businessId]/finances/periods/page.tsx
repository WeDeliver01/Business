"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Lock, LockOpen } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FinancesNav } from "@/components/docs/navs";
import { VoidDialog } from "@/components/docs/void-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { addMonths, date, month, startOfMonth, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";

export default function PeriodsPage() {
  const { path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/accounting-periods", { params: { path } });
  const rows = [...(q.data?.data ?? [])].sort((a, b) => b.start_date.localeCompare(a.start_date));
  const [closeMonth, setCloseMonth] = useState(addMonths(startOfMonth(today()), -1).slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [reopen, setReopen] = useState<{ id: string; label: string } | null>(null);

  async function close() {
    setBusy(true);
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/accounting-periods/close", { params: { path }, body: { month: closeMonth } });
      toast.success(`${month(closeMonth)} closed`);
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Finances" description="Closing a month locks it: nothing can be posted, voided or reversed with a date inside it. Reopening is recorded with its reason." />
      <FinancesNav />
      {can("periods.close") && (
        <Card className="mb-6 flex flex-wrap items-end gap-3 p-5">
          <div className="grid gap-1">
            <label htmlFor="close-month" className="text-xs font-medium text-muted-foreground">Month to close</label>
            <Input id="close-month" type="month" value={closeMonth} max={addMonths(startOfMonth(today()), -1).slice(0, 7)} onChange={(e) => setCloseMonth(e.target.value)} className="h-9 w-48" />
          </div>
          <Button onClick={close} loading={busy} disabled={!closeMonth}><Lock /> Close month</Button>
          <p className="basis-full text-xs text-muted-foreground sm:basis-auto">Reconcile the bank and review the month&apos;s reports first. Earlier months with activity must be closed before later ones.</p>
        </Card>
      )}
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={Lock} title="No months closed yet" body="Every month is open until you close it." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Month</TH><TH>From</TH><TH>To</TH><TH>Status</TH><TH>Closed</TH>{can("periods.close") && <TH className="w-px"><span className="sr-only">Actions</span></TH>}</TR></THead>
            <TBody>
              {rows.map((p) => (
                <TR key={p.id}>
                  <TD className="font-medium">{month(p.start_date)}</TD>
                  <TD>{date(p.start_date)}</TD>
                  <TD>{date(p.end_date)}</TD>
                  <TD><StatusBadge status={p.status} /></TD>
                  <TD className="text-muted-foreground">{p.closed_at ? date(p.closed_at) : "-"}</TD>
                  {can("periods.close") && (
                    <TD className="text-right">
                      {p.status === "closed" && <Button size="sm" variant="ghost" onClick={() => setReopen({ id: p.id, label: month(p.start_date) })}><LockOpen /> Reopen</Button>}
                    </TD>
                  )}
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {reopen && (
        <VoidDialog open onOpenChange={(o) => !o && setReopen(null)} title={`Reopen ${reopen.label}`} withDate={false} cta="Reopen month"
          onConfirm={(reason) => fetchClient.POST("/api/v1/businesses/{businessID}/accounting-periods/{periodID}/reopen", { params: { path: { ...path, periodID: reopen.id } }, body: { reason } })} />
      )}
    </>
  );
}
