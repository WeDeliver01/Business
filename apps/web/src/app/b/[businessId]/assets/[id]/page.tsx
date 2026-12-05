"use client";
import { ArrowRight, Pencil, Wrench } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { AssetDialog, MaintenanceDialog } from "@/components/biz/assets";
import { Comments } from "@/components/biz/comments";
import { BackLink, CountTile, DetailList } from "@/components/biz/detail";
import { DocumentsCard } from "@/components/docs/documents-card";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

export default function AssetPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const b = `/b/${businessID}`;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/asset-register/{id}", { params: { path: { ...path, id } } });
  const [dialog, setDialog] = useState<"" | "edit" | "maint">("");
  const a = q.data;
  return (
    <>
      <BackLink href={`${b}/assets`}>Assets</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : a && (
        <>
          <PageHeader eyebrow={`${a.tag} · ${a.category}`} title={a.name}
            description={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={a.status} />{a.condition && <Badge>{a.condition}</Badge>}{a.maintenance_due && <Badge tone="warning">service due</Badge>}</span>}
            actions={a.can_manage && (
              <>
                <Button variant="secondary" onClick={() => setDialog("edit")}><Pencil /> Edit</Button>
                <Button onClick={() => setDialog("maint")}><Wrench /> Log maintenance</Button>
              </>
            )} />
          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <CountTile label="Held by" value={a.custodian_name ?? "Nobody"} href={a.custodian_id ? `${b}/team/${a.custodian_id}` : undefined} />
            <CountTile label="Next service" value={a.next_maintenance_date ? date(a.next_maintenance_date) : "Not scheduled"} tone={a.maintenance_due ? "attention" : "neutral"} hint={a.maintenance_interval_days ? `every ${a.maintenance_interval_days} days` : undefined} />
            <CountTile label="Warranty" value={a.warranty_expires ? date(a.warranty_expires) : "None recorded"} tone={a.warranty_expiring_soon ? "attention" : "neutral"} />
            <CountTile label="Services logged" value={(a.maintenance ?? []).length} />
          </div>
          <div className="grid gap-6 xl:grid-cols-3">
            <div className="grid content-start gap-6 xl:col-span-2">
              <Card>
                <CardHeader><div><CardTitle>Maintenance history</CardTitle><CardDescription>Costs here are a record; supplier bills are posted in Finance</CardDescription></div></CardHeader>
                {(a.maintenance ?? []).length === 0 ? <Empty title="No maintenance logged" /> : (
                  <Table>
                    <THead><TR className="hover:bg-transparent"><TH>Date</TH><TH>Type</TH><TH>What was done</TH><TH>By</TH><TH numeric>Cost</TH></TR></THead>
                    <TBody>
                      {(a.maintenance ?? []).map((m) => (
                        <TR key={m.id}>
                          <TD className="tabular">{date(m.performed_on)}</TD>
                          <TD className="capitalize">{m.kind}</TD>
                          <TD className="max-w-sm">{m.description}</TD>
                          <TD className="text-muted-foreground">{m.supplier_name ?? m.created_by_name}</TD>
                          <TD numeric>{m.bill_id ? <Link className="hover:underline" href={`${b}/finance/expenses/${m.bill_id}`}>{m.cost_cents != null ? money(m.cost_cents) : m.bill_number}</Link> : m.cost_cents != null ? money(m.cost_cents) : "-"}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                )}
              </Card>
              {a.can_manage && <Comments entityType="asset" entityId={id} />}
            </div>
            <div className="grid content-start gap-6">
              <Card>
                <CardHeader><CardTitle>Details</CardTitle></CardHeader>
                <CardContent>
                  <DetailList cols={1} items={[
                    ["Serial or registration", a.serial_number],
                    ["Location", a.location],
                    ["Supplier", a.supplier_id && <Link className="hover:underline" href={`${b}/suppliers/${a.supplier_id}`}>{a.supplier_name}</Link>],
                    ["Purchased", a.purchase_date ? date(a.purchase_date) : null],
                    ["Purchase price", a.purchase_value_cents != null ? money(a.purchase_value_cents) : null],
                    ["Notes", a.notes && <span className="whitespace-pre-line">{a.notes}</span>],
                  ]} />
                </CardContent>
              </Card>
              {a.fixed_asset && (
                <Card>
                  <CardHeader>
                    <div><CardTitle>In the books</CardTitle><CardDescription>Linked fixed asset</CardDescription></div>
                    <Link href={`${b}/finance/costing/assets`} className="inline-flex items-center gap-1 text-sm font-semibold hover:underline">Finance <ArrowRight className="size-4" /></Link>
                  </CardHeader>
                  <CardContent>
                    <DetailList cols={1} items={[
                      ["Fixed asset", a.fixed_asset.name],
                      ["Acquired", date(a.fixed_asset.acquisition_date)],
                      ["Cost", a.fixed_asset.cost_cents != null ? money(a.fixed_asset.cost_cents) : "Visible to finance roles"],
                      ["Status", a.fixed_asset.status],
                    ]} />
                  </CardContent>
                </Card>
              )}
              <DocumentsCard linkedType="asset_register" linkedId={id} category="asset_register" />
            </div>
          </div>
          {dialog === "edit" && <AssetDialog asset={a} onClose={() => setDialog("")} />}
          {dialog === "maint" && <MaintenanceDialog assetId={id} onClose={() => setDialog("")} />}
        </>
      )}
    </>
  );
}
