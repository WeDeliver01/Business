"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ArrowLeft, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { CatalogueDialog } from "@/components/docs/catalogue-dialog";
import { DocHeaderFacts } from "@/components/docs/doc-detail";
import { SupplierDialog } from "@/components/docs/supplier-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";

export default function SupplierPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/suppliers/{id}", { params: { path: { ...path, id } } });
  const bills = $api.useQuery("get", "/api/v1/businesses/{businessID}/bills", { params: { path, query: { supplier_id: id } } });
  const cat = $api.useQuery("get", "/api/v1/businesses/{businessID}/supplier-products", { params: { path, query: { supplier_id: id } } });
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const s = q.data;
  if (q.error) return <ErrorNote error={q.error} />;
  if (!s) return <Skeleton className="h-96" />;
  const b = `/b/${businessID}`;
  const manage = can("procurement.manage");

  async function toggle() {
    try {
      await fetchClient.PATCH("/api/v1/businesses/{businessID}/suppliers/{id}", { params: { path: { ...path, id } }, body: { is_active: !s!.is_active } });
      toast.success(s!.is_active ? "Supplier archived" : "Supplier restored");
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <>
      <Link href={`${b}/suppliers`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Suppliers</Link>
      <PageHeader title={s.name} description={s.category ?? undefined}
        actions={manage && <>
          <Button variant="ghost" onClick={toggle}>{s.is_active ? <><Archive /> Archive</> : <><ArchiveRestore /> Restore</>}</Button>
          <Button variant="secondary" onClick={() => setEditing(true)}><Pencil /> Edit</Button>
        </>} />
      <div className="grid gap-6">
        <Card>
          <CardContent className="pt-6">
            <DocHeaderFacts facts={[
              ["Owed", <Link key="o" className="hover:underline" href={`${b}/finance/expenses?supplier_id=${id}&status=outstanding`}>{money(s.outstanding_cents)}</Link>],
              ["Overdue", <Link key="d" className={s.overdue_cents ? "font-semibold text-critical hover:underline" : "hover:underline"} href={`${b}/finance/expenses?supplier_id=${id}&status=overdue`}>{money(s.overdue_cents)}</Link>],
              ["Spend, 12 months", <Link key="s" className="hover:underline" href={`${b}/finance/transactions?supplier_id=${id}&type=expense,asset`}>{money(s.spend_12m_cents)}</Link>],
              ["Terms", `${s.payment_terms_days} days${s.lead_time_days !== null ? `, ${s.lead_time_days} days lead time` : ""}`],
            ]} />
            <dl className="mt-5 grid gap-x-8 gap-y-2 border-t pt-4 text-sm sm:grid-cols-2">
              {[["Email", s.email], ["Phone", s.phone], ["VAT number", s.vat_number], ["Address", s.address], ["Notes", s.notes]].filter(([, x]) => x).map(([k, x]) => (
                <div key={k as string}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="whitespace-pre-line">{x}</dd></div>
              ))}
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="items-center">
            <CardTitle>Catalogue</CardTitle>
            {manage && <Button size="sm" variant="secondary" onClick={() => setAdding(true)}><Plus /> Add item</Button>}
          </CardHeader>
          {(cat.data?.data ?? []).length === 0 ? <CardContent><p className="text-sm text-muted-foreground">No catalogue items. Add their price list to compare suppliers.</p></CardContent> : (
            <Table>
              <THead><TR className="hover:bg-transparent"><TH>Item</TH><TH numeric>Price</TH><TH numeric>Last paid</TH><TH numeric>Min order</TH><TH>Updated</TH></TR></THead>
              <TBody>
                {(cat.data?.data ?? []).map((c) => (
                  <TR key={c.id}>
                    <TD>{c.name}{!c.in_stock && <Badge tone="warning" className="ml-2">out of stock</Badge>}{c.product_name && <span className="block text-xs text-muted-foreground">{c.product_name}</span>}</TD>
                    <TD numeric>{money(c.unit_price_cents)} / {c.unit}{c.price_includes_vat && <span className="block text-xs text-muted-foreground">incl. VAT</span>}</TD>
                    <TD numeric className="text-muted-foreground">{c.last_paid_unit_cents === null ? "-" : money(c.last_paid_unit_cents)}</TD>
                    <TD numeric className="text-muted-foreground">{Number(c.min_order_qty)}</TD>
                    <TD className="text-muted-foreground">{date(c.updated_at)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader><CardTitle>Bills</CardTitle></CardHeader>
          {(bills.data?.data ?? []).length === 0 ? <CardContent><p className="text-sm text-muted-foreground">No bills from this supplier.</p></CardContent> : (
            <Table>
              <THead><TR className="hover:bg-transparent"><TH>Bill</TH><TH>Date</TH><TH>Due</TH><TH>Status</TH><TH numeric>Total</TH><TH numeric>Balance</TH></TR></THead>
              <TBody>
                {(bills.data?.data ?? []).slice(0, 25).map((bl) => (
                  <TR key={bl.id} className="relative">
                    <TD><Link className="font-medium after:absolute after:inset-0 hover:underline" href={`${b}/finance/expenses/${bl.id}`}>{bl.number}</Link></TD>
                    <TD>{date(bl.bill_date)}</TD><TD>{date(bl.due_date)}</TD><TD><StatusBadge status={bl.status} /></TD>
                    <TD numeric>{money(bl.total_cents)}</TD><TD numeric className="font-medium">{money(bl.balance_cents)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      </div>
      {editing && <SupplierDialog supplier={s} onClose={() => setEditing(false)} />}
      {adding && <CatalogueDialog supplierId={id} onClose={() => setAdding(false)} />}
    </>
  );
}
