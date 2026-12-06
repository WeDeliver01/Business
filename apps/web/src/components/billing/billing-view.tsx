"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, CreditCard, FileText, Infinity as InfinityIcon, Receipt } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { applyApiError } from "@/lib/forms";

type Membership = Schemas["Membership"];
type Invoice = Schemas["BillingInvoice"];

export function useMembership() {
  return $api.useQuery("get", "/api/v1/me/membership", {}, { staleTime: 60_000 });
}

const statusLabel: Record<string, string> = { trialing: "Free trial", active: "Member", lifetime: "Lifetime member", lapsed: "Ended" };
const statusTone = { trialing: "accent", active: "good", lifetime: "good", lapsed: "critical" } as const;
const invoiceTone = { awaiting_payment: "warning", paid: "good", cancelled: "neutral" } as const;

export function InvoiceStatus({ status }: { status: string }) {
  return <Badge tone={invoiceTone[status as keyof typeof invoiceTone] ?? "neutral"}>{status === "awaiting_payment" ? "awaiting payment" : status}</Badge>;
}

/** The whole billing section: membership, paying, invoices, payments and invoice details. */
export function BillingView() {
  const m = useMembership();
  const invoices = $api.useQuery("get", "/api/v1/me/billing/invoices", {});
  const payments = $api.useQuery("get", "/api/v1/me/billing/payments", {});
  if (m.error) return <ErrorNote error={m.error} />;
  if (!m.data) return <div className="grid gap-6 lg:grid-cols-2"><Skeleton className="h-56" /><Skeleton className="h-56" /><Skeleton className="h-48 lg:col-span-2" /></div>;
  const ms = m.data;
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <StatusCard m={ms} />
      {ms.status === "lifetime" ? <LifetimeCard /> : ms.open_invoice ? <OpenInvoiceCard m={ms} inv={ms.open_invoice} /> : <PayCard m={ms} />}
      <Card className="lg:col-span-2">
        <CardHeader><div><CardTitle>Invoices</CardTitle><CardDescription>Every invoice issued to you. Open one to print or save it.</CardDescription></div></CardHeader>
        <CardContent className="p-0">
          {invoices.isPending ? <div className="p-6"><Skeleton className="h-24" /></div> : (invoices.data?.data ?? []).length === 0
            ? <Empty icon={FileText} title="No invoices yet" body="Pressing Pay for membership issues an invoice to pay by EFT." />
            : (
              <Table>
                <THead><TR><TH>Invoice</TH><TH>Issued</TH><TH>For</TH><TH>Status</TH><TH numeric>Amount</TH></TR></THead>
                <TBody>
                  {(invoices.data?.data ?? []).map((i) => (
                    <TR key={i.id}>
                      <TD><Link className="font-semibold hover:underline" href={`/billing/invoices/${i.id}`}>{i.number}</Link></TD>
                      <TD>{date(i.issued_at)}</TD>
                      <TD>{i.kind === "lifetime" ? "Lifetime access" : i.period_start && i.period_end ? `${date(i.period_start)} to ${date(i.period_end)}` : "One month"}</TD>
                      <TD><InvoiceStatus status={i.status} /></TD>
                      <TD numeric>{money(i.total_cents)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><div><CardTitle>Payments</CardTitle><CardDescription>EFTs received and confirmed against your invoices.</CardDescription></div></CardHeader>
        <CardContent className="p-0">
          {payments.isPending ? <div className="p-6"><Skeleton className="h-16" /></div> : (payments.data?.data ?? []).length === 0
            ? <Empty icon={Receipt} title="No payments yet" body="A payment shows here once it reflects in our account and is confirmed." />
            : (
              <Table>
                <THead><TR><TH>Received</TH><TH>Invoice</TH><TH>Method</TH><TH numeric>Amount</TH></TR></THead>
                <TBody>
                  {(payments.data?.data ?? []).map((p) => (
                    <TR key={p.id}>
                      <TD>{date(p.received_on)}</TD>
                      <TD><Link className="hover:underline" href={`/billing/invoices/${p.invoice_id}`}>{p.invoice_number}</Link></TD>
                      <TD className="uppercase">{p.method}</TD>
                      <TD numeric>{money(p.amount_cents)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
        </CardContent>
      </Card>
      <BillToCard m={ms} />
    </div>
  );
}

function StatusCard({ m }: { m: Membership }) {
  const until = m.access_until;
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>Membership</CardTitle><CardDescription>Everything in Mind your Business, for every business you own and the people you invite.</CardDescription></div>
        <Badge tone={statusTone[m.status as keyof typeof statusTone] ?? "neutral"}>{statusLabel[m.status] ?? m.status}</Badge>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {m.status === "trialing" && (
          <>
            <p className="text-2xl font-semibold tabular">{m.days_left} {m.days_left === 1 ? "day" : "days"} left</p>
            <p className="text-muted-foreground">Your {m.trial_days}-day free trial ends on {date(until)}. Pay for membership before then to keep full access.</p>
          </>
        )}
        {m.status === "active" && (
          <>
            <p className="text-2xl font-semibold">Paid up to {date(until)}</p>
            <p className="text-muted-foreground">{m.days_left} {m.days_left === 1 ? "day" : "days"} left. Renew any time: each payment adds a month after the last one.</p>
          </>
        )}
        {m.status === "lifetime" && (
          <>
            <p className="text-2xl font-semibold">Lifetime access</p>
            <p className="text-muted-foreground">Since {date(m.lifetime_since)}. There is nothing more to pay.</p>
          </>
        )}
        {m.status === "lapsed" && (
          <>
            <p className="text-2xl font-semibold">Ended on {date(until)}</p>
            <p className="text-muted-foreground">Your businesses are read-only: everything is still there to view and export, but nothing new can be recorded until you renew.</p>
          </>
        )}
        <p className="border-t pt-3 text-muted-foreground">
          {m.owned_businesses === 0 ? "You do not own a business yet. Businesses you work in through an invitation are covered by their owner." : `Covers the ${m.owned_businesses === 1 ? "business" : `${m.owned_businesses} businesses`} you own.`}
        </p>
      </CardContent>
    </Card>
  );
}

function LifetimeCard() {
  return (
    <Card>
      <CardHeader><div><CardTitle>Billing</CardTitle><CardDescription>You have lifetime access.</CardDescription></div></CardHeader>
      <CardContent><Empty icon={InfinityIcon} title="Nothing to pay" body="Your invoices and payments stay here for your records." /></CardContent>
    </Card>
  );
}

function PayCard({ m }: { m: Membership }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"monthly" | "lifetime" | null>(null);
  async function pay(kind: "monthly" | "lifetime") {
    setBusy(kind);
    try {
      await fetchClient.POST("/api/v1/me/billing/invoices", { body: { kind } });
      toast.success("Invoice issued. Pay it by EFT using the reference shown.");
      await qc.invalidateQueries({ queryKey: ["get", "/api/v1/me/membership"] });
      qc.invalidateQueries({ queryKey: ["get", "/api/v1/me/billing/invoices"] });
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(null);
    }
  }
  return (
    <Card>
      <CardHeader><div><CardTitle>{m.status === "lapsed" ? "Renew your membership" : "Pay for membership"}</CardTitle><CardDescription>One membership, no tiers. You get an invoice and pay it by EFT.</CardDescription></div></CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
          <div>
            <p className="font-semibold">Monthly</p>
            <p className="text-sm text-muted-foreground"><span className="text-lg font-semibold text-foreground tabular">{money(m.monthly_price_cents)}</span> a month</p>
          </div>
          <Button onClick={() => pay("monthly")} loading={busy === "monthly"} disabled={busy !== null}><CreditCard /> Pay for membership</Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
          <div>
            <p className="font-semibold">Lifetime</p>
            <p className="text-sm text-muted-foreground"><span className="text-lg font-semibold text-foreground tabular">{money(m.lifetime_price_cents)}</span> once, never again</p>
          </div>
          <Button variant="secondary" onClick={() => pay("lifetime")} loading={busy === "lifetime"} disabled={busy !== null}><InfinityIcon /> Buy lifetime access</Button>
        </div>
        {m.status === "trialing" && <p className="text-xs text-muted-foreground">Paying now does not shorten your trial: your first paid month starts when the trial ends.</p>}
      </CardContent>
    </Card>
  );
}

function OpenInvoiceCard({ m, inv }: { m: Membership; inv: Invoice }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const other = inv.kind === "monthly" ? "lifetime" : "monthly";
  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      await qc.invalidateQueries({ queryKey: ["get", "/api/v1/me/membership"] });
      qc.invalidateQueries({ queryKey: ["get", "/api/v1/me/billing/invoices"] });
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }
  const pay = m.pay_to;
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>Pay invoice {inv.number} by EFT</CardTitle><CardDescription>{inv.description}</CardDescription></div>
        <InvoiceStatus status={inv.status} />
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <div className="flex items-baseline justify-between rounded-lg bg-muted px-4 py-3">
          <span className="text-muted-foreground">Amount</span>
          <span className="text-2xl font-semibold tabular">{money(inv.total_cents)}</span>
        </div>
        {pay ? (
          <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-2" aria-label="Bank details">
            <Detail label="Bank" value={pay.bank_name} />
            <Detail label="Account holder" value={pay.account_holder} />
            <Detail label="Account number" value={pay.account_number} copy />
            <Detail label="Branch code" value={pay.branch_code} copy />
            {pay.account_type && <Detail label="Account type" value={pay.account_type} />}
            <Detail label="Reference" value={inv.reference} copy strong />
          </dl>
        ) : (
          <p className="rounded-lg border border-warning-wash bg-warning-wash/50 px-4 py-3">Bank details for EFT have not been set up on this server yet. Your reference is <strong>{inv.reference}</strong>.</p>
        )}
        <p className="text-muted-foreground">
          Use the reference exactly as shown. Your membership is extended as soon as the payment reflects and is confirmed, usually within one to two business days.
          {m.proof_of_payment_email && <> To have it confirmed sooner, email proof of payment to <a className="font-medium text-foreground underline" href={`mailto:${m.proof_of_payment_email}?subject=${encodeURIComponent(`Proof of payment ${inv.reference}`)}`}>{m.proof_of_payment_email}</a>.</>}
        </p>
        <div className="flex flex-wrap gap-2 border-t pt-4">
          <Button asChild variant="secondary" size="sm"><Link href={`/billing/invoices/${inv.id}`}><FileText /> View invoice</Link></Button>
          <Button variant="ghost" size="sm" disabled={busy}
            onClick={() => act(() => fetchClient.POST("/api/v1/me/billing/invoices", { body: { kind: other } }), "New invoice issued; the previous one is cancelled")}>
            {other === "lifetime" ? <><InfinityIcon /> Switch to lifetime ({money(m.lifetime_price_cents)})</> : <><CreditCard /> Switch to monthly ({money(m.monthly_price_cents)})</>}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy}
            onClick={() => act(() => fetchClient.POST("/api/v1/me/billing/invoices/{invoiceID}/cancel", { params: { path: { invoiceID: inv.id } } }), "Invoice cancelled")}>
            Cancel invoice
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function Detail({ label, value, copy, strong }: { label: string; value: string; copy?: boolean; strong?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={strong ? "font-mono text-base font-semibold tracking-wide" : "font-medium"}>{value}</dd>
      <dd>{copy ? <CopyButton value={value} label={label} /> : null}</dd>
    </>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" aria-label={`Copy ${label.toLowerCase()}`} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error("Could not copy; select the text instead");
        }
      }}>
      {done ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
    </button>
  );
}

function BillToCard({ m }: { m: Membership }) {
  const [open, setOpen] = useState(false);
  const b = m.bill_to;
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>Invoice details</CardTitle><CardDescription>Who new invoices are made out to. Issued invoices do not change.</CardDescription></div>
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>Edit</Button>
      </CardHeader>
      <CardContent className="grid gap-1 text-sm">
        <p className="font-medium">{b.name ?? "Your own name"}</p>
        {b.vat_number && <p className="text-muted-foreground">VAT number {b.vat_number}</p>}
        {b.address && <p className="whitespace-pre-line text-muted-foreground">{b.address}</p>}
        {!b.vat_number && !b.address && <p className="text-muted-foreground">Add a company name, VAT number or address if your invoices need them.</p>}
      </CardContent>
      {open && <BillToDialog bill={b} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function BillToDialog({ bill, onClose }: { bill: Schemas["BillTo"]; onClose: () => void }) {
  const [v, setV] = useState({ name: bill.name ?? "", vat_number: bill.vat_number ?? "", address: bill.address ?? "" });
  return (
    <FormDialog title="Invoice details" description="Leave a field empty to leave it off your invoices." success="Invoice details saved" onClose={onClose}
      onSubmit={() => fetchClient.PUT("/api/v1/me/membership/bill-to", { body: { name: orNull(v.name), vat_number: orNull(v.vat_number), address: orNull(v.address) } })}>
      <Field label="Name on invoices" htmlFor="bt-name" hint="For example your company's registered name. Empty uses your own name."><Input id="bt-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
      <Field label="VAT number" htmlFor="bt-vat"><Input id="bt-vat" inputMode="numeric" value={v.vat_number} onChange={(e) => setV({ ...v, vat_number: e.target.value })} /></Field>
      <Field label="Address" htmlFor="bt-addr"><Textarea id="bt-addr" rows={3} value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} /></Field>
    </FormDialog>
  );
}
