"use client";
import { PackagePlus, Settings2 } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { BackLink, CountTile, DetailList } from "@/components/biz/detail";
import { MovementDialog, qty, StockSettingsDialog } from "@/components/biz/inventory";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

export default function StockItemPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const b = `/b/${businessID}`;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/stock/{productID}", { params: { path: { ...path, productID: id } } });
  const [dialog, setDialog] = useState<"" | "move" | "settings">("");
  const s = q.data;
  return (
    <>
      <BackLink href={`${b}/inventory`}>Inventory</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : s && (
        <>
          <PageHeader eyebrow={s.sku ?? "Product"} title={s.name}
            description={<>{s.category ?? "Uncategorised"}{!s.track_stock && <Badge className="ml-2">not counted</Badge>}{s.below_reorder && <Badge tone="warning" className="ml-2">reorder</Badge>}</>}
            actions={s.can_manage && (
              <>
                <Button variant="secondary" onClick={() => setDialog("settings")}><Settings2 /> Settings</Button>
                {s.track_stock && <Button onClick={() => setDialog("move")}><PackagePlus /> Record movement</Button>}
              </>
            )} />
          <p className="-mt-4 mb-6 max-w-3xl text-xs text-muted-foreground">{s.disclaimer}</p>
          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <CountTile label="On hand" value={`${qty(s.on_hand)} ${s.unit}`} tone={Number(s.on_hand) < 0 ? "critical" : s.below_reorder ? "attention" : "neutral"} />
            <CountTile label="On order" value={`${qty(s.on_order)} ${s.unit}`} href={`${b}/procurement/orders?status=approved`} />
            <CountTile label="Reorder at" value={s.reorder_point ? qty(s.reorder_point) : "Not set"} hint={s.reorder_quantity ? `order ${qty(s.reorder_quantity)} at a time` : undefined} />
            <CountTile label="Last movement" value={s.last_movement_at ? date(s.last_movement_at) : "Never"} />
          </div>
          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader><CardTitle>Movements</CardTitle></CardHeader>
              {(s.movements ?? []).length === 0 ? <Empty title="No movements yet" /> : (
                <Table>
                  <THead><TR className="hover:bg-transparent"><TH>Date</TH><TH>Kind</TH><TH>Reason or source</TH><TH>By</TH><TH numeric>Quantity</TH></TR></THead>
                  <TBody>
                    {(s.movements ?? []).map((m) => (
                      <TR key={m.id}>
                        <TD className="tabular">{date(m.occurred_at)}</TD>
                        <TD className="capitalize">{m.kind}</TD>
                        <TD className="text-sm">
                          {m.purchase_order_id ? <Link className="hover:underline" href={`${b}/procurement/orders/${m.purchase_order_id}`}>{m.goods_receipt_number ?? "Goods received"}</Link> : m.reason ?? "-"}
                          {m.project_id && <> · <Link className="hover:underline" href={`${b}/work/projects/${m.project_id}`}>{m.project_name}</Link></>}
                        </TD>
                        <TD className="text-muted-foreground">{m.created_by_name}</TD>
                        <TD numeric className={cn(Number(m.quantity) < 0 ? "text-critical" : "text-good")}>{Number(m.quantity) > 0 ? "+" : ""}{qty(m.quantity)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </Card>
            <Card>
              <CardHeader><CardTitle>Purchasing</CardTitle></CardHeader>
              <CardContent>
                <DetailList cols={1} items={[
                  ["Preferred supplier", s.preferred_supplier_id && <Link className="hover:underline" href={`${b}/suppliers/${s.preferred_supplier_id}`}>{s.preferred_supplier_name}</Link>],
                  ["Unit", s.unit],
                  ["Status", s.is_active ? "Active" : "Archived"],
                ]} />
              </CardContent>
            </Card>
          </div>
          {dialog === "move" && <MovementDialog productId={id} items={[{ product_id: s.product_id, name: s.name, unit: s.unit }]} onClose={() => setDialog("")} />}
          {dialog === "settings" && <StockSettingsDialog item={s} onClose={() => setDialog("")} />}
        </>
      )}
    </>
  );
}
