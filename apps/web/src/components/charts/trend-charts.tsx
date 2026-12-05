"use client";
import { useRouter } from "next/navigation";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { Schemas } from "@/lib/api/client";
import { type Drill, drillHref } from "@/lib/drill";
import { date, money, moneyCompact, month, count } from "@/lib/format";
import { axisProps, C, ChartFrame, Legend, TooltipCard } from "./chart-kit";

type MonthPoint = Schemas["MonthPoint"];

/** Closing cash by month: one series, so the card title names it and no legend box is drawn. */
export function CashTrend({ months }: { months: MonthPoint[] }) {
  const data = months.map((m) => ({ label: month(m.month), cash: m.closing_cash_cents }));
  return (
    <ChartFrame
      table={
        <Table>
          <THead><TR><TH>Month</TH><TH numeric>Closing cash</TH><TH numeric>In</TH><TH numeric>Out</TH></TR></THead>
          <TBody>{months.map((m) => (
            <TR key={m.month}><TD>{month(m.month)}</TD><TD numeric>{money(m.closing_cash_cents)}</TD><TD numeric>{money(m.cash_in_cents)}</TD><TD numeric>{money(m.cash_out_cents)}</TD></TR>
          ))}</TBody>
        </Table>
      }>
      <div className="h-64" role="img" aria-label={`Closing cash by month, ${count(data.length, "month")}`}>
        <ResponsiveContainer>
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="label" {...axisProps} />
            <YAxis {...axisProps} axisLine={false} width={64} tickFormatter={moneyCompact} />
            <Tooltip cursor={{ stroke: C.axis, strokeWidth: 1 }}
              content={({ active, payload, label }) => active && payload?.length
                ? <TooltipCard title={String(label)} rows={[{ name: "Closing cash", color: C.s1, value: money(Number(payload[0]!.value)), key: "line" }]} />
                : null} />
            <Area type="monotone" dataKey="cash" stroke={C.s1} strokeWidth={2} fill={C.s1} fillOpacity={0.1}
              activeDot={{ r: 5, stroke: C.surface, strokeWidth: 2, fill: C.s1 }} dot={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}

/** Revenue against expenses by month. Each month is clickable through to its income statement. */
export function RevenueExpenses({ months, businessId }: { months: MonthPoint[]; businessId: string }) {
  const router = useRouter();
  const data = months.map((m) => ({ label: month(m.month), revenue: m.revenue_cents, expenses: m.expenses_cents, profit: m.net_profit_cents, drill: m.drill }));
  return (
    <ChartFrame
      legend={<Legend items={[{ name: "Revenue", color: C.s1 }, { name: "Expenses", color: C.s2 }]} />}
      table={
        <Table>
          <THead><TR><TH>Month</TH><TH numeric>Revenue</TH><TH numeric>Expenses</TH><TH numeric>Net profit</TH></TR></THead>
          <TBody>{months.map((m) => (
            <TR key={m.month}><TD>{month(m.month)}</TD><TD numeric>{money(m.revenue_cents)}</TD><TD numeric>{money(m.expenses_cents)}</TD><TD numeric>{money(m.net_profit_cents)}</TD></TR>
          ))}</TBody>
        </Table>
      }>
      <div className="h-64" role="img" aria-label="Revenue and expenses by month">
        <ResponsiveContainer>
          <BarChart data={data} barGap={2} barCategoryGap="28%" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
            onClick={(s) => {
              const i = typeof s?.activeTooltipIndex === "number" ? s.activeTooltipIndex : Number(s?.activeTooltipIndex);
              const href = Number.isFinite(i) ? drillHref(businessId, data[i]?.drill as Drill) : null;
              if (href) router.push(href);
            }}>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="label" {...axisProps} />
            <YAxis {...axisProps} axisLine={false} width={64} tickFormatter={moneyCompact} />
            <Tooltip cursor={{ fill: "var(--color-muted)" }}
              content={({ active, payload, label }) => active && payload?.length ? (
                <TooltipCard title={`${label} · click for the statement`} rows={[
                  { name: "Revenue", color: C.s1, value: money(Number(payload[0]?.payload.revenue)), key: "bar" },
                  { name: "Expenses", color: C.s2, value: money(Number(payload[0]?.payload.expenses)), key: "bar" },
                  { name: "Net profit", color: "transparent", value: money(Number(payload[0]?.payload.profit)), key: "bar" },
                ]} />) : null} />
            <Bar dataKey="revenue" fill={C.s1} maxBarSize={20} radius={[4, 4, 0, 0]} className="cursor-pointer" />
            <Bar dataKey="expenses" fill={C.s2} maxBarSize={20} radius={[4, 4, 0, 0]} className="cursor-pointer" />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}

/** Projected closing balance by day, against zero and the low-cash threshold. */
export function ForecastLine({ forecast, compare }: { forecast: Schemas["Forecast"]; compare?: Schemas["Forecast"] }) {
  const days = forecast.days ?? [];
  const other = new Map((compare?.days ?? []).map((d) => [d.date, d.closing_cents]));
  const data = days.map((d) => ({ date: d.date, base: d.closing_cents, scenario: other.get(d.date) ?? null, in: d.in_cents, out: d.out_cents }));
  const step = Math.max(1, Math.round(data.length / 6));
  const threshold = forecast.low_cash_threshold_cents;
  return (
    <ChartFrame
      legend={compare ? <Legend items={[{ name: forecast.scenario_name || "Base", color: C.s1, shape: "line" }, { name: compare.scenario_name, color: C.s2, shape: "line" }]} /> : undefined}
      table={
        <Table>
          <THead><TR><TH>Date</TH><TH numeric>In</TH><TH numeric>Out</TH><TH numeric>Closing</TH>{compare && <TH numeric>{compare.scenario_name}</TH>}</TR></THead>
          <TBody>{data.filter((d) => d.in !== 0 || d.out !== 0).map((d) => (
            <TR key={d.date}><TD>{date(d.date)}</TD><TD numeric>{money(d.in)}</TD><TD numeric>{money(-d.out)}</TD><TD numeric>{money(d.base)}</TD>{compare && <TD numeric>{money(d.scenario)}</TD>}</TR>
          ))}</TBody>
        </Table>
      }>
      <div className="h-72" role="img" aria-label={`Projected cash over ${forecast.horizon_days} days`}>
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 12, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="date" {...axisProps} interval={step - 1} tickFormatter={(d: string) => date(d).replace(/ \d{4}$/, "")} />
            <YAxis {...axisProps} axisLine={false} width={64} tickFormatter={moneyCompact} />
            <ReferenceLine y={0} stroke={C.axis} />
            {threshold > 0 && (
              <ReferenceLine y={threshold} stroke={C.critical} strokeWidth={1}
                label={{ value: `Low-cash line ${moneyCompact(threshold)}`, position: "insideBottomLeft", fill: C.ink2, fontSize: 11 }} />
            )}
            <Tooltip cursor={{ stroke: C.axis, strokeWidth: 1 }}
              content={({ active, payload, label }) => active && payload?.length ? (
                <TooltipCard title={date(String(label))} rows={[
                  { name: forecast.scenario_name || "Projected", color: C.s1, value: money(Number(payload[0]?.payload.base)), key: "line" },
                  ...(compare ? [{ name: compare.scenario_name, color: C.s2, value: money(Number(payload[0]?.payload.scenario)), key: "line" as const }] : []),
                ]} />) : null} />
            <Line type="stepAfter" dataKey="base" stroke={C.s1} strokeWidth={2} dot={false} activeDot={{ r: 5, stroke: C.surface, strokeWidth: 2 }} />
            {compare && <Line type="stepAfter" dataKey="scenario" stroke={C.s2} strokeWidth={2} dot={false} activeDot={{ r: 5, stroke: C.surface, strokeWidth: 2 }} />}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}
