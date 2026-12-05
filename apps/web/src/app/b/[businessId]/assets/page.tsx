"use client";
import { Plus, Search } from "lucide-react";
import Link from "next/link";
import { assetCategories, AssetDialog, assetStatuses } from "@/components/biz/assets";
import { CountTile } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["status", "category", "q", "attention", "custodian_id", "new"] as const;

export default function AssetsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const f = useFilters(keys);
  const { new: _n, ...query } = f.query;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/asset-register", { params: { path, query } });
  const all = $api.useQuery("get", "/api/v1/businesses/{businessID}/asset-register", { params: { path } }).data?.data ?? [];
  const rows = q.data?.data ?? [];
  const b = `/b/${businessID}`;
  const team = can("assets.view");
  return (
    <>
      <PageHeader eyebrow="Operations" title={team ? "Asset register" : "My assets"}
        description={team ? "Equipment, vehicles and tools: where they are, who holds them and when they are due for a service." : "Equipment the business has issued to you."}
        actions={can("assets.manage") && <Button onClick={() => f.set({ new: "1" })}><Plus /> Register asset</Button>} />
      {team && (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <CountTile label="In use" value={all.length} href={`${b}/assets`} />
          <CountTile label="Service due" value={all.filter((a) => a.maintenance_due).length} href={`${b}/assets?attention=maintenance`} tone={all.some((a) => a.maintenance_due) ? "attention" : "neutral"} />
          <CountTile label="Warranty ending in 30 days" value={all.filter((a) => a.warranty_expiring_soon).length} href={`${b}/assets?attention=warranty`} />
          <CountTile label="Not assigned to anyone" value={all.filter((a) => !a.custodian_id).length} />
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="relative">
          <span className="sr-only">Search assets</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input className="h-9 w-56 pl-9" placeholder="Tag, name, serial, location" defaultValue={f.values.q} onKeyDown={(e) => e.key === "Enter" && f.set({ q: e.currentTarget.value })} onBlur={(e) => f.set({ q: e.target.value })} />
        </label>
        <Select aria-label="Status" className="h-9 w-40" value={f.values.status} onChange={(e) => f.set({ status: e.target.value })}>
          <option value="">In use</option>{assetStatuses.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}<option value="all">All</option>
        </Select>
        <Select aria-label="Category" className="h-9 w-40" value={f.values.category} onChange={(e) => f.set({ category: e.target.value })}>
          <option value="">Any category</option>{assetCategories.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <Select aria-label="Needs attention" className="h-9 w-48" value={f.values.attention} onChange={(e) => f.set({ attention: e.target.value })}>
          <option value="">Everything</option><option value="maintenance">Service due</option><option value="warranty">Warranty ending</option>
        </Select>
        {f.values.custodian_id && <Button variant="ghost" size="sm" onClick={() => f.set({ custodian_id: "" })}>Held by {rows[0]?.custodian_name ?? "one person"} · clear</Button>}
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="No assets here" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Asset</TH><TH>Category</TH><TH>Held by</TH><TH>Location</TH><TH>Next service</TH><TH>Status</TH></TR></THead>
            <TBody>
              {rows.map((a) => (
                <TR key={a.id}>
                  <TD><Link className="font-medium hover:underline" href={`${b}/assets/${a.id}`}>{a.name}</Link><div className="text-xs text-muted-foreground">{a.tag}{a.serial_number && ` · ${a.serial_number}`}</div></TD>
                  <TD className="capitalize">{a.category}</TD>
                  <TD>{a.custodian_id ? <Link className="hover:underline" href={`${b}/team/${a.custodian_id}`}>{a.custodian_name}</Link> : <span className="text-muted-foreground">-</span>}</TD>
                  <TD className="text-muted-foreground">{a.location ?? "-"}</TD>
                  <TD className={cn("tabular", a.maintenance_due ? "font-semibold text-warning" : "text-muted-foreground")}>{a.next_maintenance_date ? date(a.next_maintenance_date) : "-"}</TD>
                  <TD><span className="flex flex-wrap items-center gap-1.5"><StatusBadge status={a.status} />{a.warranty_expiring_soon && <Badge tone="warning">warranty</Badge>}</span></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {f.values.new && <AssetDialog onClose={() => f.set({ new: "" })} />}
    </>
  );
}
