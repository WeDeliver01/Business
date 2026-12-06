"use client";
import { ArrowLeft, Printer } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { InvoiceStatus } from "@/components/billing/billing-view";
import { Brand } from "@/components/shell/brand";
import { Button } from "@/components/ui/button";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, type Schemas } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useMe } from "@/lib/hooks/business";

/**
 * A membership invoice as a printable document. Platform administrators can open anyone's
 * invoice from the payments desk; everyone else sees only their own.
 */
export default function MembershipInvoicePage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe().data;
  const admin = !!me?.platform_admin;
  const own = $api.useQuery("get", "/api/v1/me/billing/invoices/{invoiceID}", { params: { path: { invoiceID: id } } }, { enabled: !!me && !admin, retry: false });
  const any = $api.useQuery("get", "/api/v1/admin/billing/invoices/{invoiceID}", { params: { path: { invoiceID: id } } }, { enabled: admin, retry: false });
  const q = admin ? any : own;
  return (
    <div className="min-h-screen bg-muted/40 print:bg-white">
      <header className="flex h-16 items-center gap-4 border-b bg-background px-4 md:px-8 print:hidden">
        <Link href={admin ? "/admin/billing" : "/billing"} className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> {admin ? "Membership payments" : "Membership and billing"}
        </Link>
        <div className="flex-1" />
        {q.data && <Button variant="secondary" onClick={() => window.print()}><Printer /> Print or save as PDF</Button>}
      </header>
      <main className="mx-auto max-w-[820px] px-4 py-8 md:py-12 print:p-0">
        {q.error ? <ErrorNote error={q.error} /> : !q.data ? <Skeleton className="h-[640px]" /> : <InvoiceDocument inv={q.data} />}
      </main>
    </div>
  );
}

function InvoiceDocument({ inv }: { inv: Schemas["BillingInvoice"] }) {
  const s = inv.seller;
  const excl = inv.total_cents - inv.vat_cents;
  const bank = s.bank_name && s.account_number;
  return (
    <article className="rounded-xl border bg-card p-8 shadow-ambient md:p-12 print:rounded-none print:border-0 print:p-0 print:shadow-none" aria-label={`Invoice ${inv.number}`}>
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <Brand size="lg" />
          <div className="mt-4 grid gap-0.5 text-sm text-muted-foreground">
            <p className="font-semibold text-foreground">{s.name}</p>
            {s.address && <p className="whitespace-pre-line">{s.address}</p>}
            {s.registration_number && <p>Registration {s.registration_number}</p>}
            {s.vat_number && <p>VAT number {s.vat_number}</p>}
            {s.email && <p>{s.email}</p>}
          </div>
        </div>
        <div className="text-right">
          <h1 className="text-2xl font-semibold">{inv.tax_invoice ? "Tax invoice" : "Invoice"}</h1>
          <p className="mt-1 font-mono text-lg font-semibold">{inv.number}</p>
          <div className="mt-2 print:hidden"><InvoiceStatus status={inv.status} /></div>
          <dl className="mt-3 grid grid-cols-[auto_auto] justify-end gap-x-4 gap-y-0.5 text-sm">
            <dt className="text-muted-foreground">Issued</dt><dd>{date(inv.issued_at)}</dd>
            {inv.status === "awaiting_payment" && <><dt className="text-muted-foreground">Due</dt><dd>{date(inv.due_at)}</dd></>}
            {inv.paid_at && <><dt className="text-muted-foreground">Paid</dt><dd>{date(inv.payment?.received_on ?? inv.paid_at)}</dd></>}
            {inv.cancelled_at && <><dt className="text-muted-foreground">Cancelled</dt><dd>{date(inv.cancelled_at)}</dd></>}
          </dl>
        </div>
      </div>

      <div className="mt-10">
        <p className="label-caps text-[11px] text-muted-foreground">Bill to</p>
        <div className="mt-1 grid gap-0.5 text-sm">
          <p className="font-semibold">{inv.bill_to_name}</p>
          <p className="text-muted-foreground">{inv.bill_to_email}</p>
          {inv.bill_to_vat_number && <p className="text-muted-foreground">VAT number {inv.bill_to_vat_number}</p>}
          {inv.bill_to_address && <p className="whitespace-pre-line text-muted-foreground">{inv.bill_to_address}</p>}
        </div>
      </div>

      <table className="mt-10 w-full text-sm">
        <thead><tr className="border-b text-left text-muted-foreground"><th className="pb-2 font-medium">Description</th><th className="pb-2 text-right font-medium">Amount</th></tr></thead>
        <tbody>
          <tr className="border-b">
            <td className="py-3">
              <p className="font-medium">{inv.description}</p>
              {inv.period_start && inv.period_end && <p className="text-muted-foreground">{date(inv.period_start)} to {date(inv.period_end)}</p>}
              {inv.kind === "monthly" && !inv.period_start && <p className="text-muted-foreground">Starts when payment is received, or when your current period ends if that is later</p>}
            </td>
            <td className="py-3 text-right tabular">{money(inv.total_cents)}</td>
          </tr>
        </tbody>
        <tfoot>
          {inv.tax_invoice && (
            <>
              <tr><td className="pt-3 text-right text-muted-foreground">Total excluding VAT</td><td className="pt-3 text-right tabular">{money(excl)}</td></tr>
              <tr><td className="text-right text-muted-foreground">VAT at 15%</td><td className="text-right tabular">{money(inv.vat_cents)}</td></tr>
            </>
          )}
          <tr><td className="pt-2 text-right font-semibold">Total{inv.tax_invoice ? " including VAT" : ""}</td><td className="pt-2 text-right text-lg font-semibold tabular">{money(inv.total_cents)}</td></tr>
          {inv.payment && <tr><td className="text-right text-muted-foreground">Paid by EFT on {date(inv.payment.received_on)}</td><td className="text-right tabular">{money(-inv.payment.amount_cents)}</td></tr>}
          {inv.payment && <tr><td className="pt-1 text-right font-semibold">Balance due</td><td className="pt-1 text-right font-semibold tabular">{money(inv.total_cents - inv.payment.amount_cents)}</td></tr>}
        </tfoot>
      </table>

      {inv.status === "awaiting_payment" && (
        <section className="mt-10 rounded-lg border p-5 text-sm">
          <p className="font-semibold">Pay by EFT</p>
          {bank ? (
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
              <dt className="text-muted-foreground">Bank</dt><dd>{s.bank_name}</dd>
              <dt className="text-muted-foreground">Account holder</dt><dd>{s.account_holder}</dd>
              <dt className="text-muted-foreground">Account number</dt><dd className="tabular">{s.account_number}</dd>
              <dt className="text-muted-foreground">Branch code</dt><dd className="tabular">{s.branch_code}</dd>
              {s.account_type && <><dt className="text-muted-foreground">Account type</dt><dd>{s.account_type}</dd></>}
              <dt className="text-muted-foreground">Reference</dt><dd className="font-mono font-semibold">{inv.reference}</dd>
            </dl>
          ) : <p className="mt-2 text-muted-foreground">Bank details were not set up when this invoice was issued. Use reference <span className="font-mono font-semibold text-foreground">{inv.reference}</span>.</p>}
          {s.email && <p className="mt-3 text-muted-foreground">Send proof of payment to {s.email}.</p>}
        </section>
      )}
    </article>
  );
}
