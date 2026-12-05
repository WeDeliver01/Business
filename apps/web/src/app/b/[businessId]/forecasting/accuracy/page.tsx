"use client";
import { Camera, Target } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ForecastingNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money, pct } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

export default function AccuracyPage() {
  const { path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/forecast/accuracy", { params: { path } });
  const [busy, setBusy] = useState(false);
  const a = q.data;
  const rows = a?.rows ?? [];
  const mae = Object.entries(a?.mean_absolute_error_bp_by_horizon ?? {}).sort(([x], [y]) => Number(x) - Number(y));

  async function snapshot() {
    setBusy(true);
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/forecast/snapshots", { params: { path } });
      toast.success("Today's forecast saved for checking later");
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Forecasting" description="Each saved forecast is checked against the bank balance once its date arrives, so you know how far to trust it."
        actions={can("forecasts.manage") && <Button variant="secondary" loading={busy} onClick={snapshot}><Camera /> Save today&apos;s forecast</Button>} />
      <ForecastingNav />
      <ErrorNote error={q.error} className="mb-4" />
      {!a ? <Skeleton className="h-60" /> : rows.length === 0 ? (
        <Card><Empty icon={Target} title="Nothing to check yet" body="Save today's forecast. Its 30, 60 and 90 day predictions are compared with the actual bank balance as those dates pass." /></Card>
      ) : (
        <div className="grid gap-6">
          {mae.length > 0 && (
            <dl className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-5 shadow-ambient md:grid-cols-4">
              {mae.map(([h, bp]) => (
                <div key={h}><dt className="text-xs text-muted-foreground">Average miss at {h} days</dt><dd className="tabular mt-1 text-lg font-semibold">{bp === null ? "-" : pct(bp)}</dd></div>
              ))}
            </dl>
          )}
          <Card>
            <CardHeader><CardTitle>Predicted against actual</CardTitle></CardHeader>
            <CardContent className="px-0">
              <Table>
                <THead><TR className="hover:bg-transparent"><TH>Forecast made</TH><TH>For</TH><TH numeric>Days ahead</TH><TH numeric>Predicted</TH><TH numeric>Actual</TH><TH numeric>Difference</TH></TR></THead>
                <TBody>
                  {rows.map((r) => (
                    <TR key={`${r.as_of}-${r.target_date}`}>
                      <TD>{date(r.as_of)}</TD><TD>{date(r.target_date)}</TD><TD numeric>{r.horizon_days}</TD>
                      <TD numeric>{money(r.predicted_cents)}</TD><TD numeric>{money(r.actual_cents)}</TD>
                      <TD numeric className={cn("font-medium", r.error_bp !== null && Math.abs(r.error_bp) > 2000 && "text-critical")}>
                        {money(r.error_cents, { sign: true })}{r.error_bp !== null && <span className="block text-xs text-muted-foreground">{pct(r.error_bp)}</span>}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
