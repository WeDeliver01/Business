"use client";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BookOpen, Check, Paperclip, Trash2, Undo2, Wallet } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { DocHeaderFacts, DocLines } from "@/components/docs/doc-detail";
import { DocumentsCard } from "@/components/docs/documents-card";
import { VoidDialog } from "@/components/docs/void-dialog";
import { PaymentDialog } from "@/components/forms/payment-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, fetchClient } from "@/lib/api/client";
import { date } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";

export default function BillPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const router = useRouter();
  const qc = useQueryClient();
  const [paying, setPaying] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [busy, setBusy] = useState(false);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/bills/{id}", { params: { path: { ...path, id } } });
  const bill = q.data;
  if (q.isPending) return <Skeleton className="h-96" />;
  if (!bill) return <ErrorNote error={q.error} />;
  const open = ["posted", "partially_paid"].includes(bill.status);
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); toast.success(done); qc.invalidateQueries(); } catch (e) { applyApiError(e); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader eyebrow="Bill" title={`${bill.number} · ${bill.supplier_name}`}
        description={<span className="inline-flex items-center gap-2"><StatusBadge status={bill.days_overdue > 0 && open ? "overdue" : bill.status} />{bill.supplier_reference && <span>Supplier ref {bill.supplier_reference}</span>}</span>}
        actions={
          <>
            {bill.journal_entry_id && <Button asChild variant="ghost"><Link href={`/b/${businessID}/finance/transactions/${bill.journal_entry_id}`}><BookOpen /> Journal</Link></Button>}
            {bill.status === "draft" && can("purchases.manage") && (
              <>
                <Button variant="ghost" disabled={busy} onClick={() => act(async () => {
                  await fetchClient.DELETE("/api/v1/businesses/{businessID}/bills/{id}", { params: { path: { ...path, id } } });
                  router.replace(`/b/${businessID}/finance/expenses`);
                }, "Draft deleted")}><Trash2 /> Delete draft</Button>
                <Button loading={busy} onClick={() => act(() => fetchClient.POST("/api/v1/businesses/{businessID}/bills/{id}/post", { params: { path: { ...path, id } } }), `${bill.number} posted`)}>
                  <Check /> Post
                </Button>
              </>
            )}
            {open && can("purchases.manage") && bill.amount_paid_cents === 0 && <Button variant="secondary" onClick={() => setVoiding(true)}><Undo2 /> Void</Button>}
            {open && can("payments.manage") && <Button onClick={() => setPaying(true)}><Wallet /> Record payment</Button>}
          </>
        } />
      <div className="grid gap-6">
        {bill.match_status === "variance" && (
          <div role="alert" className="flex gap-3 rounded-xl border border-critical-wash bg-critical-wash/40 px-4 py-3.5">
            <AlertTriangle className="mt-0.5 size-[18px] shrink-0 text-critical" aria-hidden />
            <div className="text-sm">
              <p className="font-semibold">This bill does not match its purchase order</p>
              <p className="whitespace-pre-line text-muted-foreground">{bill.match_notes}</p>
              <p className="mt-1 text-muted-foreground">It stays a draft until someone with purchasing rights reviews and posts it.</p>
            </div>
          </div>
        )}
        <Card>
          <CardContent className="pt-6">
            <DocHeaderFacts facts={[
              ["Bill date", date(bill.bill_date)], ["Due", date(bill.due_date)],
              ["Purchase order", bill.purchase_order_id ? <Link className="hover:underline" href={`/b/${businessID}/procurement/orders/${bill.purchase_order_id}`}>View order</Link> : "-"],
              ["Three-way match", bill.match_status ? <StatusBadge status={bill.match_status} /> : "Not from an order"],
            ]} />
          </CardContent>
        </Card>
        <DocLines lines={bill.lines ?? []} subtotal={bill.subtotal_cents} tax={bill.tax_cents} total={bill.total_cents} paid={bill.amount_paid_cents} balance={bill.balance_cents} />
        <DocumentsCard linkedType="bill" linkedId={bill.id} icon={Paperclip} title="Supplier invoice" />
      </div>
      {paying && <PaymentDialog open={paying} onOpenChange={setPaying} kind="bill"
        doc={{ id: bill.id, number: bill.number, balance_cents: bill.balance_cents, contact_id: bill.supplier_id, contact_name: bill.supplier_name }} />}
      <VoidDialog open={voiding} onOpenChange={setVoiding} title={`Void ${bill.number}`}
        onConfirm={(reason, d) => fetchClient.POST("/api/v1/businesses/{businessID}/bills/{id}/void", { params: { path: { ...path, id } }, body: { reason, date: d } })} />
    </>
  );
}
