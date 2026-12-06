"use client";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, C, ChartFrame, TooltipCard } from "@/components/charts/chart-kit";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { Schemas } from "@/lib/api/client";
import { count, date, money, moneyCompact } from "@/lib/format";

const day = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short" });
const label = (iso: string) => day.format(new Date(`${iso}T12:00:00`));

/** Sales by day for the last 30 days. One series, so the card title names it and no legend is drawn. */
export function DailySales({ days }: { days: Schemas["DayPoint"][] }) {
  const data = days.map((d) => ({ label: label(d.date), sales: d.sales_cents, orders: d.orders }));
  return (
    <ChartFrame
      table={
        <Table>
          <THead><TR><TH>Day</TH><TH numeric>Orders</TH><TH numeric>Sales</TH></TR></THead>
          <TBody>{[...days].reverse().filter((d) => d.orders > 0).map((d) => (
            <TR key={d.date}><TD>{date(d.date)}</TD><TD numeric>{d.orders}</TD><TD numeric>{money(d.sales_cents)}</TD></TR>
          ))}</TBody>
        </Table>
      }>
      <div className="h-56" role="img" aria-label="Store sales by day for the last 30 days">
        <ResponsiveContainer>
          <BarChart data={data} barCategoryGap={2} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="label" {...axisProps} interval="preserveStartEnd" minTickGap={24} />
            <YAxis {...axisProps} axisLine={false} width={64} tickFormatter={moneyCompact} allowDecimals={false} />
            <Tooltip cursor={{ fill: "var(--color-muted)" }}
              content={({ active, payload, label: l }) => active && payload?.length ? (
                <TooltipCard title={String(l)} rows={[
                  { name: "sales", color: C.s1, value: money(Number(payload[0]?.payload.sales)), key: "bar" },
                  { name: count(Number(payload[0]?.payload.orders), "order").replace(/^\d+ /, ""), color: "transparent", value: String(payload[0]?.payload.orders), key: "bar" },
                ]} />) : null} />
            <Bar dataKey="sales" fill={C.s1} maxBarSize={16} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}
