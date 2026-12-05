"use client";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, Send, Trash2, Undo2, Wallet } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { DocHeaderFacts, DocLines, PaymentsCard } from "@/components/docs/doc-detail";
import { VoidDialog } from "@/components/docs/void-dialog";
import { PaymentDialog } from "@/components/forms/payment-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, fetchClient } from "@/lib/api/client";
import { date, count } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const router = useRouter();
  const qc = useQueryClient();
  const [paying, setPaying] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [busy, setBusy] = useState(false);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/invoices/{id}", { params: { path: { ...path, id } } });
  const inv = q.data;
  if (q.isPending) return <Skeleton className="h-96" />;
  if (!inv) return <ErrorNote error={q.error} />;

  const open = ["issued", "partially_paid"].includes(inv.status);
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      qc.invalidateQueries();
    } catch (e) {
      applyApiError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader eyebrow="Invoice" title={`${inv.number} · ${inv.customer_name}`}
        description={<span className="inline-flex items-center gap-2"><StatusBadge status={inv.days_overdue > 0 && open ? "overdue" : inv.status} />{inv.days_overdue > 0 && open && `${count(inv.days_overdue, "day")} overdue`}</span>}
        actions={
          <>
            {inv.journal_entry_id && <Button asChild variant="ghost"><Link href={`/b/${businessID}/finance/transactions/${inv.journal_entry_id}`}><BookOpen /> Journal</Link></Button>}
            {inv.status === "draft" && can("sales.manage") && (
              <>
                <Button variant="ghost" disabled={busy} onClick={() => act(async () => {
                  await fetchClient.DELETE("/api/v1/businesses/{businessID}/invoices/{id}", { params: { path: { ...path, id } } });
                  router.replace(`/b/${businessID}/finance/invoices`);
                }, "Draft deleted")}><Trash2 /> Delete draft</Button>
                <Button loading={busy} onClick={() => act(() => fetchClient.POST("/api/v1/businesses/{businessID}/invoices/{id}/issue", { params: { path: { ...path, id } } }), `${inv.number} issued and posted`)}>
                  <Send /> Issue
                </Button>
              </>
            )}
            {open && can("sales.manage") && inv.amount_paid_cents === 0 && <Button variant="secondary" onClick={() => setVoiding(true)}><Undo2 /> Void</Button>}
            {open && can("payments.manage") && <Button onClick={() => setPaying(true)}><Wallet /> Record receipt</Button>}
          </>
        } />
      <div className="grid gap-6">
        <Card>
          <CardContent className="pt-6">
            <DocHeaderFacts facts={[
              ["Issued", date(inv.issue_date)], ["Due", date(inv.due_date)], ["Reference", inv.reference || "-"],
              ["Prices", inv.prices_include_tax ? "Include VAT" : "Exclude VAT"],
            ]} />
          </CardContent>
        </Card>
        <DocLines lines={inv.lines ?? []} subtotal={inv.subtotal_cents} tax={inv.tax_cents} total={inv.total_cents} paid={inv.amount_paid_cents} balance={inv.balance_cents} />
        <PaymentsCard payments={inv.payments ?? []} />
        {inv.notes && <Card><CardContent className="pt-6 text-sm"><p className="mb-1 text-xs text-muted-foreground">Notes</p>{inv.notes}</CardContent></Card>}
      </div>
      {paying && <PaymentDialog open={paying} onOpenChange={setPaying} kind="invoice"
        doc={{ id: inv.id, number: inv.number, balance_cents: inv.balance_cents, contact_id: inv.customer_id, contact_name: inv.customer_name }} />}
      <VoidDialog open={voiding} onOpenChange={setVoiding} title={`Void ${inv.number}`}
        onConfirm={(reason, d) => fetchClient.POST("/api/v1/businesses/{businessID}/invoices/{id}/void", { params: { path: { ...path, id } }, body: { reason, date: d } })} />
    </>
  );
}
