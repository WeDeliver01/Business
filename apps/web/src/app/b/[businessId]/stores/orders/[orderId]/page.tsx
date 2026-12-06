"use client";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { BackLink, DetailList } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";

const qty = (s: string) => s.replace(/\.?0+$/, "");
const when = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** One store order as the store reported it, and what it changed here. */
export default function StoreOrderPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/store-orders/{id}", { params: { path: { ...path, id: orderId } } });
  const o = q.data;
  const b = `/b/${businessID}`;
  const zar = o?.currency === "ZAR";
  const amt = (c: number) => (zar ? money(c) : `${o?.currency} ${(c / 100).toFixed(2)}`);

  return (
    <>
      {o ? <BackLink href={`${b}/stores/${o.store_id}`}>{o.store_name}</BackLink> : <BackLink href={`${b}/stores`}>Online stores</BackLink>}
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : o && (
        <>
          <PageHeader eyebrow={`${o.store_name} order`} title={`Order #${o.number}`}
            description={<>Placed {when.format(new Date(o.placed_at))} · <StatusBadge status={o.state} />{o.platform_status !== o.state && <span className="ml-1 text-xs text-muted-foreground">({o.platform_status.replace(/[_-]/g, " ")} in the store)</span>}</>} />

          {o.post_note && (
            <div role="note" className="mb-6 flex gap-3 rounded-lg border border-warning-wash bg-warning-wash/50 px-4 py-3 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <div><p className="font-semibold text-warning">Not recorded in the books</p><p>{o.post_note}</p></div>
            </div>
          )}

          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader><div><CardTitle>Items</CardTitle><CardDescription>{qty(o.item_count)} items, amounts include VAT</CardDescription></div></CardHeader>
              <Table>
                <THead><TR><TH>Item</TH><TH>SKU</TH><TH numeric>Quantity</TH><TH numeric>Unit price</TH><TH numeric>Total</TH></TR></THead>
                <TBody>
                  {(o.lines ?? []).map((l) => (
                    <TR key={l.line_no}>
                      <TD className="font-medium">{l.product_id ? <Link href={`${b}/inventory/${l.product_id}`} className="hover:underline">{l.name}</Link> : l.name}</TD>
                      <TD className="text-muted-foreground">{l.sku ?? "-"}</TD>
                      <TD numeric>{qty(l.quantity)}</TD>
                      <TD numeric>{amt(l.unit_price_cents)}</TD>
                      <TD numeric>{amt(l.total_cents)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <CardContent className="border-t pt-4">
                <dl className="ml-auto grid max-w-xs gap-1.5 text-sm">
                  {([
                    ["Items", o.subtotal_cents],
                    o.discount_cents ? ["Discount", -o.discount_cents] : null,
                    ["Shipping", o.shipping_cents],
                    ["VAT included", o.tax_cents],
                  ].filter(Boolean) as [string, number][]).map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-4"><dt className="text-muted-foreground">{k}</dt><dd className="tabular">{amt(v)}</dd></div>
                  ))}
                  <div className="flex justify-between gap-4 border-t pt-1.5 font-semibold"><dt>Total</dt><dd className="tabular">{amt(o.total_cents)}</dd></div>
                  {o.refunded_cents > 0 && <div className="flex justify-between gap-4 text-muted-foreground"><dt>Refunded</dt><dd className="tabular">{amt(-o.refunded_cents)}</dd></div>}
                </dl>
              </CardContent>
            </Card>

            <div className="grid content-start gap-6">
              <Card>
                <CardHeader><CardTitle>Buyer</CardTitle></CardHeader>
                <CardContent>
                  <DetailList cols={1} items={[
                    ["Name", o.customer_id ? <Link key="c" href={`${b}/crm/customers/${o.customer_id}`} className="font-medium hover:underline">{o.customer_name ?? o.customer_email}</Link> : (o.customer_name ?? "Guest")],
                    ["Email", o.customer_email],
                  ]} />
                </CardContent>
              </Card>
              <Card>
                <CardHeader><div><CardTitle>In the books</CardTitle><CardDescription>Entries this order made</CardDescription></div></CardHeader>
                <CardContent>
                  {(o.entries ?? []).length === 0 ? <p className="text-sm text-muted-foreground">{o.post_note ? "None." : "None. This store's orders are not recorded in the books, or the order is not paid yet."}</p> : (
                    <ul className="grid divide-y">
                      {(o.entries ?? []).map((e) => (
                        <li key={e.id} className="py-2.5 text-sm">
                          {can("ledger.view") ? <Link href={`${b}/finance/transactions/${e.id}`} className="font-medium hover:underline">Entry {e.entry_number}</Link> : <span className="font-medium">Entry {e.entry_number}</span>}
                          <span className="ml-2 text-xs text-muted-foreground">{date(e.entry_date)} · {e.source_type === "store_refund" ? "refund" : "sale"}</span>
                          <p className="text-muted-foreground">{e.description}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </>
      )}
    </>
  );
}
