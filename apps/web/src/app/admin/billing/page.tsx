"use client";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Banknote } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { InvoiceStatus } from "@/components/billing/billing-view";
import { FormDialog } from "@/components/forms/form-dialog";
import { Brand } from "@/components/shell/brand";
import { Badge } from "@/components/ui/badge";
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
const memberTone = { trialing: "accent", active: "good", lifetime: "good", lapsed: "critical" } as const;

/**
 * The platform's payments desk: match EFTs in the bank account to membership invoices by
 * reference and record them, which extends each member's access at once.
 */
export default function AdminBillingPage() {
  const [status, setStatus] = useState<string>("awaiting_payment");
  const q = $api.useQuery("get", "/api/v1/admin/billing/invoices", { params: { query: status ? { status } : {} } }, { retry: false });
  const [paying, setPaying] = useState<Schemas["AdminInvoice"] | null>(null);
  const qc = useQueryClient();
  const rows = q.data?.data ?? [];

  async function cancel(inv: Schemas["AdminInvoice"]) {
    try {
      await fetchClient.POST("/api/v1/admin/billing/invoices/{invoiceID}/cancel", { params: { path: { invoiceID: inv.id } } });
      toast.success(`${inv.number} cancelled`);
      qc.invalidateQueries({ queryKey: ["get", "/api/v1/admin/billing/invoices"] });
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center gap-4 border-b px-4 md:px-8">
        <Brand />
        <div className="flex-1" />
        <Link href="/businesses" className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden /> Your businesses</Link>
      </header>
      <main className="mx-auto max-w-[1200px] px-4 py-8 md:px-8 md:py-10">
        <p className="label-caps text-on-tertiary-fixed-variant">Platform administration</p>
        <h1 className="mt-1 text-headline-sm md:text-[28px]">Membership payments</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Match each EFT in the bank account to its invoice by the reference, then record it. The member&apos;s access is extended immediately and they are emailed a receipt.</p>
        <div role="tablist" aria-label="Invoice status" className="mt-6 flex flex-wrap gap-1">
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
                      <TD><p className="font-medium">{i.member_name}</p><p className="text-xs text-muted-foreground">{i.member_email}</p></TD>
                      <TD>{date(i.issued_at)}</TD>
                      <TD>{i.kind === "lifetime" ? "Lifetime" : "One month"}</TD>
                      <TD><InvoiceStatus status={i.status} /></TD>
                      <TD><Badge tone={memberTone[i.member_status as keyof typeof memberTone] ?? "neutral"}>{i.member_status}</Badge></TD>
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
      </main>
      {paying && <RecordPaymentDialog inv={paying} onClose={() => setPaying(null)} />}
    </div>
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
