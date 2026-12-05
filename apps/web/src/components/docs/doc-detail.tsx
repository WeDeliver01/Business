"use client";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { Schemas } from "@/lib/api/client";
import { date, money, pct } from "@/lib/format";

type Line = Schemas["DoclinesLine"];

export function DocHeaderFacts({ facts }: { facts: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-4">
      {facts.map(([k, v]) => (
        <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="mt-0.5 text-sm font-medium">{v}</dd></div>
      ))}
    </dl>
  );
}

export function DocLines({ lines, subtotal, tax, total, paid, balance }: {
  lines: Line[]; subtotal: number; tax: number; total: number; paid: number; balance: number;
}) {
  return (
    <Card>
      <Table>
        <THead><TR className="hover:bg-transparent"><TH>Description</TH><TH>Account</TH><TH numeric>Qty</TH><TH numeric>Unit price</TH><TH numeric>VAT</TH><TH numeric>Amount</TH></TR></THead>
        <TBody>
          {lines.map((l) => (
            <TR key={l.id}>
              <TD>{l.description}{l.discount_bp ? <span className="block text-xs text-muted-foreground">{pct(l.discount_bp)} discount</span> : null}</TD>
              <TD className="text-muted-foreground">{l.account_name}</TD>
              <TD numeric>{l.quantity}</TD>
              <TD numeric>{money(l.unit_price_cents)}</TD>
              <TD numeric className="text-muted-foreground">{money(l.tax_cents)}<span className="ml-1 text-xs">({pct(l.tax_rate_bp, 0)})</span></TD>
              <TD numeric className="font-medium">{money(l.subtotal_cents)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <dl className="ml-auto grid max-w-xs gap-1.5 border-t px-6 py-4 text-sm">
        <div className="flex justify-between"><dt className="text-muted-foreground">Subtotal</dt><dd className="tabular">{money(subtotal)}</dd></div>
        <div className="flex justify-between"><dt className="text-muted-foreground">VAT</dt><dd className="tabular">{money(tax)}</dd></div>
        <div className="flex justify-between font-semibold"><dt>Total</dt><dd className="tabular">{money(total)}</dd></div>
        <div className="flex justify-between"><dt className="text-muted-foreground">Paid</dt><dd className="tabular">{money(-paid)}</dd></div>
        <div className="flex justify-between border-t pt-1.5 text-base font-bold"><dt>Balance due</dt><dd className="tabular">{money(balance)}</dd></div>
      </dl>
    </Card>
  );
}

export function PaymentsCard({ payments }: { payments: Schemas["PaymentRef"][] }) {
  if (payments.length === 0) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Payments</CardTitle></CardHeader>
      <CardContent>
        <ul className="grid gap-2">
          {payments.map((p) => (
            <li key={p.payment_id} className="flex items-center justify-between gap-4 text-sm">
              <span>{date(p.payment_date)} <span className="text-muted-foreground">{p.reference}</span> {p.status !== "posted" && <StatusBadge status={p.status} />}</span>
              <span className="tabular font-medium">{money(p.amount_cents)}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
