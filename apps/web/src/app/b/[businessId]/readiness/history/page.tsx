"use client";
import { History } from "lucide-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, C, ChartFrame, TooltipCard } from "@/components/charts/chart-kit";
import { ReadinessNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

export default function ReadinessHistoryPage() {
  const { path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/readiness/assessments", { params: { path } });
  const rows = q.data?.data ?? [];
  const data = [...rows].reverse().map((r) => ({ at: r.assessed_at.slice(0, 10), score: r.score }));
  return (
    <>
      <PageHeader title="Financial Readiness" description="Recorded scores over time. Record one each month to show a funder a steady record." />
      <ReadinessNav />
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-72" /> : rows.length === 0 ? <Card><Empty icon={History} title="No scores recorded" body="Use Record today's score on the Score tab." /></Card> : (
        <div className="grid gap-6">
          {data.length > 1 && (
            <Card><CardContent className="pt-6">
              <ChartFrame table={<Table><THead><TR><TH>Date</TH><TH numeric>Score</TH></TR></THead><TBody>{data.map((d) => <TR key={d.at}><TD>{date(d.at)}</TD><TD numeric>{d.score}</TD></TR>)}</TBody></Table>}>
                <div className="h-56" role="img" aria-label="Readiness score over time">
                  <ResponsiveContainer>
                    <LineChart data={data} margin={{ top: 12, right: 12, bottom: 0, left: 0 }}>
                      <CartesianGrid vertical={false} stroke={C.grid} />
                      <XAxis dataKey="at" {...axisProps} tickFormatter={(d: string) => date(d)} />
                      <YAxis {...axisProps} axisLine={false} width={32} domain={[0, 100]} />
                      <Tooltip cursor={{ stroke: C.axis }} content={({ active, payload, label }) => active && payload?.length ? <TooltipCard title={date(String(label))} rows={[{ name: "Score", color: C.s1, value: String(payload[0]?.value), key: "line" }]} /> : null} />
                      <Line dataKey="score" stroke={C.s1} strokeWidth={2} dot={{ r: 3, fill: C.s1 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </ChartFrame>
            </CardContent></Card>
          )}
          <Card>
            <Table>
              <THead><TR className="hover:bg-transparent"><TH>Recorded</TH><TH>By</TH><TH numeric>Score</TH></TR></THead>
              <TBody>{rows.map((r) => <TR key={r.id}><TD>{date(r.assessed_at)}</TD><TD className="text-muted-foreground">{r.assessed_by}</TD><TD numeric className="font-semibold">{r.score}</TD></TR>)}</TBody>
            </Table>
          </Card>
        </div>
      )}
    </>
  );
}
