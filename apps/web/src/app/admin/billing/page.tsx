"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Banknote } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { InvoiceStatus } from "@/components/billing/billing-view";
import { FormDialog } from "@/components/forms/form-dialog";
import { MembershipBadge } from "@/components/admin/shell";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { cn } from "@/lib/utils";

const filters = [
  { value: "awaiting_payment", label: "Awaiting payment" },
  { value: "paid", label: "Paid" },
  { value: "cancelled", label: "Cancelled" },
  { value: "", label: "All" },
] as const;

/**
 * The platform's payments desk: match EFTs in the bank account to membership invoices by
 * reference and record them, which extends each member's access at once.
 */
export default function AdminBillingPage() {
  return <Suspense><PaymentsDesk /></Suspense>;
}

function PaymentsDesk() {
  const [status, setStatus] = useState<string>(useSearchParams().get("status") ?? "awaiting_payment");
  const q = $api.useQuery("get", "/api/v1/admin/billing/invoices", { params: { query: status ? { status } : {} } }, { retry: false });
  const [paying, setPaying] = useState<Schemas["AdminInvoice"] | null>(null);
  const qc = useQueryClient();
  const rows = q.data?.data ?? [];

  async function cancel(inv: Schemas["AdminInvoice"]) {
    try {
      await fetchClient.POST("/api/v1/admin/billing/invoices/{invoiceID}/cancel", { params: { path: { invoiceID: inv.id } } });
      toast.success(`${inv.number} cancelled`);
      qc.invalidateQueries({ queryKey: ["get", "/api/v1/admin/billing/invoices"] });
      qc.invalidateQueries({ queryKey: ["get", "/api/v1/admin/overview"] });
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <>
      <PageHeader eyebrow="Platform console" title="Payments desk"
        description="Match each EFT in the bank account to its invoice by the reference, then record it. The member's access is extended immediately and they are emailed a receipt." />
        <div role="tablist" aria-label="Invoice status" className="flex flex-wrap gap-1">
          {filters.map((f) => (
            <button key={f.label} role="tab" aria-selected={status === f.value} onClick={() => setStatus(f.value)}
              className={cn("rounded-md px-3 py-1.5 text-sm font-semibold", status === f.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
              {f.label}
            </button>
          ))}
        </div>
        <Card className="mt-4">
          <CardContent className="p-0">
            {q.error ? <div className="p-6"><ErrorNote error={q.error} /></div> : q.isPending ? <div className="p-6"><Skeleton className="h-40" /></div> : rows.length === 0 ? (
              <Empty icon={Banknote} title="Nothing here" body={status === "awaiting_payment" ? "No invoices are waiting for payment." : "No invoices in this state."} />
            ) : (
              <Table>
                <THead><TR><TH>Reference</TH><TH>Member</TH><TH>Issued</TH><TH>For</TH><TH>Status</TH><TH>Membership</TH><TH numeric>Amount</TH><TH><span className="sr-only">Actions</span></TH></TR></THead>
                <TBody>
                  {rows.map((i) => (
                    <TR key={i.id}>
                      <TD><Link href={`/billing/invoices/${i.id}`} className="font-mono font-semibold hover:underline">{i.reference}</Link></TD>
                      <TD><Link href={`/admin/users/${i.user_id}`} className="font-medium hover:underline">{i.member_name}</Link><p className="text-xs text-muted-foreground">{i.member_email}</p></TD>
                      <TD className="whitespace-nowrap">{date(i.issued_at)}</TD>
                      <TD>{i.kind === "lifetime" ? "Lifetime" : "One month"}</TD>
                      <TD><InvoiceStatus status={i.status} /></TD>
                      <TD><MembershipBadge status={i.member_status} /></TD>
                      <TD numeric>{money(i.total_cents)}</TD>
                      <TD className="whitespace-nowrap text-right">
                        {i.status !== "paid" && i.member_status !== "lifetime" && <Button size="sm" onClick={() => setPaying(i)}>Record payment</Button>}
                        {i.status === "awaiting_payment" && <Button size="sm" variant="ghost" onClick={() => cancel(i)}>Cancel</Button>}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </CardContent>
        </Card>
      {paying && <RecordPaymentDialog inv={paying} onClose={() => setPaying(null)} />}
    </>
  );
}

function RecordPaymentDialog({ inv, onClose }: { inv: Schemas["AdminInvoice"]; onClose: () => void }) {
  const [v, setV] = useState({ received_on: today(), amount: (inv.total_cents / 100).toFixed(2), bank_reference: "" });
  const cents = parseCents(v.amount);
  return (
    <FormDialog title={`Record payment for ${inv.reference}`} description={`${inv.member_name}, ${inv.description}. The amount must match the invoice.`}
      submitLabel="Record payment" success="Payment recorded and membership extended" onClose={onClose} disabled={cents === null || cents <= 0}
      onSubmit={() => fetchClient.POST("/api/v1/admin/billing/invoices/{invoiceID}/payments", {
        params: { path: { invoiceID: inv.id } },
        body: { received_on: v.received_on, amount_cents: cents ?? 0, bank_reference: v.bank_reference.trim() || null },
      })}>
      <Field label="Date received" htmlFor="rp-date"><Input id="rp-date" type="date" max={today()} required value={v.received_on} onChange={(e) => setV({ ...v, received_on: e.target.value })} /></Field>
      <Field label="Amount received" htmlFor="rp-amount" hint={`Invoice total ${money(inv.total_cents)}`}><Input id="rp-amount" inputMode="decimal" required value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
      <Field label="Bank statement reference" htmlFor="rp-ref" hint="Optional: what the statement line says, to find it again later"><Input id="rp-ref" value={v.bank_reference} onChange={(e) => setV({ ...v, bank_reference: e.target.value })} /></Field>
    </FormDialog>
  );
}
