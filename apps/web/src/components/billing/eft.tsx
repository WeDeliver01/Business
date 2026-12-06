"use client";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import type { Schemas } from "@/lib/api/client";
import { date, money } from "@/lib/format";

function Row({ label, value, copy }: { label: string; value: string; copy?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex items-center gap-1.5 text-right font-medium">
        <span className={copy ? "font-mono" : undefined}>{value}</span>
        {copy && (
          <button type="button" aria-label={`Copy ${label.toLowerCase()}`} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => navigator.clipboard.writeText(value).then(() => toast.success(`${label} copied`), () => undefined)}>
            <Copy className="size-3.5" aria-hidden />
          </button>
        )}
      </dd>
    </div>
  );
}

/** How to pay the subscription by EFT: the bank account and this business's own reference. */
export function EftDetails({ sub }: { sub: Schemas["Subscription"] }) {
  const e = sub.eft;
  if (!e) {
    return <p className="text-sm text-muted-foreground">Use <span className="font-mono font-semibold text-foreground">{sub.payment_reference}</span> as the reference on any payment. Bank details are not set up yet; contact support for them.</p>;
  }
  return (
    <div className="grid gap-3 text-sm">
      <p className="text-muted-foreground">Pay {money(sub.monthly_fee_cents)} a month by EFT. Always use your reference, so we can match the payment to this business.</p>
      <dl className="divide-y rounded-lg border px-4 py-1">
        <Row label="Reference" value={sub.payment_reference} copy />
        <Row label="Bank" value={e.bank_name} />
        <Row label="Account name" value={e.account_name} />
        <Row label="Account number" value={e.account_number} copy />
        <Row label="Branch code" value={e.branch_code} copy />
        {e.account_type && <Row label="Account type" value={e.account_type} />}
        {e.swift_code && <Row label="SWIFT code" value={e.swift_code} copy />}
      </dl>
      {e.billing_email && <p className="text-xs text-muted-foreground">Send proof of payment to <a href={`mailto:${e.billing_email}`} className="font-semibold text-foreground underline-offset-4 hover:underline">{e.billing_email}</a>. Payments show here once they are recorded, usually within one working day.</p>}
    </div>
  );
}

export function PaymentHistory({ sub }: { sub: Schemas["Subscription"] }) {
  const rows = sub.payments ?? [];
  if (rows.length === 0) return null;
  return (
    <ul className="divide-y text-sm">
      {rows.map((p) => (
        <li key={p.id} className="flex items-baseline justify-between gap-3 py-2">
          <span>{date(p.paid_on)}<span className="block text-xs text-muted-foreground">Covers {date(p.period_start)} to {date(p.period_end)}</span></span>
          <span className="tabular font-medium">{money(p.amount_cents)}</span>
        </li>
      ))}
    </ul>
  );
}
