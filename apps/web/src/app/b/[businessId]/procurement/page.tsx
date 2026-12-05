"use client";
import { TrendingUp } from "lucide-react";
import Link from "next/link";
import { RankedBars } from "@/components/charts/ranked-bars";
import { ProcurementNav } from "@/components/docs/navs";
import { type Metric, MetricTile } from "@/components/metric";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { money, pct } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

const m = (key: string, label: string, value: number, unit: string, drill: Metric["drill"], hint = ""): Metric => ({ key, label, value, unit, drill, hint, previous: null });

export default function ProcurementPage() {
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/procurement/summary", { params: { path } });
  const s = q.data;
  const b = `/b/${businessID}`;
  return (
    <>
      <PageHeader title="Procurement" description="Requests, quotes, approvals, orders and deliveries, each checked against what the supplier bills." />
      <ProcurementNav />
      <ErrorNote error={q.error} className="mb-4" />
      {!s ? <Skeleton className="h-96" /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricTile businessId={businessID} m={m("orders_awaiting_approval_cents", `Awaiting approval (${s.orders_awaiting_approval})`, s.orders_awaiting_approval_cents, "cents", { kind: "purchase_orders", params: { status: "pending_approval" } }, "Orders above the approval threshold, waiting for someone with approval rights.")} />
            <MetricTile businessId={businessID} m={m("open_commitments", `Committed on open orders (${s.open_orders})`, s.open_commitments_cents, "cents", { kind: "purchase_orders", params: { status: "approved" } }, "Approved orders not yet fully billed. This money is promised but not yet in payables.")} />
            <MetricTile businessId={businessID} m={m("requests", "Requests awaiting a decision", s.requests_awaiting_decision, "count", null)} />
            <MetricTile businessId={businessID} m={m("variance", "Bills that do not match their order", s.bills_with_match_variance, "count", { kind: "bills", params: { status: "draft" } }, "Price or quantity differs from the order or the goods received. These stay in draft until reviewed.")} />
          </div>
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Spend by supplier, last 12 months</CardTitle></CardHeader>
              <CardContent>
                <RankedBars businessId={businessID} empty="No supplier spend yet."
                  items={(s.spend_by_supplier_12m ?? []).map((r) => ({ id: r.id ?? r.name, name: r.name, amount_cents: r.amount_cents, drill: r.id ? { kind: "ledger", params: { supplier_id: r.id, type: "expense,asset" } } : null }))} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Spend by cost centre, last 12 months</CardTitle></CardHeader>
              <CardContent>
                <RankedBars businessId={businessID} color="var(--color-series-3)" empty="Tag bill lines with cost centres to see this."
                  items={(s.spend_by_cost_centre_12m ?? []).map((r) => ({ id: r.id ?? r.name, name: r.name, amount_cents: r.amount_cents, drill: r.id ? { kind: "ledger", params: { cost_centre_id: r.id, type: "expense" } } : null }))} />
              </CardContent>
            </Card>
          </div>
          <Card className="mt-6">
            <CardHeader><CardTitle className="flex items-center gap-2"><TrendingUp className="size-4 text-critical" aria-hidden /> Price increases on the catalogue</CardTitle></CardHeader>
            <CardContent>
              {(s.price_increases ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No catalogue price is above what you last paid.</p> : (
                <ul className="grid gap-2">
                  {(s.price_increases ?? []).map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 border-b pb-2 text-sm last:border-0">
                      <span><span className="font-medium">{o.name}</span> <span className="text-muted-foreground">from {o.supplier_name}</span></span>
                      <span className="tabular">
                        {o.last_paid_unit_cents !== null && <span className="text-muted-foreground">{money(o.last_paid_unit_cents)} to </span>}
                        <span className="font-semibold">{money(o.unit_price_cents)}</span> / {o.unit}
                        {o.price_change_vs_last_paid_bp !== null && <span className="ml-2 font-semibold text-critical">+{pct(o.price_change_vs_last_paid_bp)}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <Link href={`${b}/procurement/compare`} className="mt-3 inline-block text-sm font-semibold hover:underline">Compare suppliers</Link>
            </CardContent>
          </Card>
        </>
      )}
    </>
  );
}
