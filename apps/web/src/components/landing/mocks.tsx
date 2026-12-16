import { AlertTriangle, Check, ChevronDown, CornerDownRight, MousePointer2, ShieldCheck, Store } from "lucide-react";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

/*
 * Product vignettes for the landing page. They are drawn from the app's own screens and use the demo business that
 * `scripts/seed-demo.mjs` creates (Harbour & Vine). Figures are illustrative but internally consistent: every total
 * here is the sum of the lines shown with it.
 */

const R = (rand: number) => money(Math.round(rand * 100));

export const lift = "shadow-[0_50px_100px_-20px_rgb(3_8_19/0.22),0_30px_60px_-30px_rgb(3_8_19/0.30)]";

export function Frame({ className, children, title }: { className?: string; children: React.ReactNode; title?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-xl bg-white text-foreground ring-1 ring-foreground/[0.06]", lift, className)}>
      {title && (
        <div className="flex items-center gap-2 border-b bg-background px-4 py-2.5">
          <span className="flex gap-1.5" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-2 rounded-full bg-foreground/15" />)}</span>
          <span className="ml-2 truncate text-[11px] font-semibold text-muted-foreground">{title}</span>
        </div>
      )}
      {children}
    </div>
  );
}

function Tile({ label, value, note, tone, className }: { label: string; value: string; note?: string; tone?: "good" | "warning"; className?: string }) {
  return (
    <div className={cn("@container min-w-0 rounded-lg border p-3", className)}>
      <p className="text-[clamp(8.5px,7.5cqi,10px)] font-bold uppercase tracking-[0.08em] text-muted-foreground">{label}</p>
      <p className="tabular mt-1 whitespace-nowrap text-[clamp(12px,13cqi,17px)] font-semibold tracking-[-0.02em]">{value}</p>
      {note && <p className={cn("mt-0.5 text-[10.5px] font-semibold", tone === "good" ? "text-good" : tone === "warning" ? "text-warning" : "text-muted-foreground")}>{note}</p>}
    </div>
  );
}

const revenue = [92, 104, 98, 121, 117, 136, 129, 148];
const months = ["May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function DashboardMock() {
  return (
    <Frame title="Finance overview · Harbour & Vine" className="w-full">
      <div className="grid gap-3 p-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-muted-foreground">Financial management</p>
            <p className="text-[15px] font-semibold">Finance overview</p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold">This month <ChevronDown className="size-3" /></span>
        </div>
        <div className="@container">
          <div className="grid grid-cols-2 gap-2.5 @[34rem]:grid-cols-4">
            <Tile label="Cash in bank" value={R(412860.2)} note="Opens the bank ledger" />
            <Tile label="Cash runway" value="7.4 months" note="Above 3 months" tone="good" />
            <Tile label="Owed to you" value={R(96410)} note={`${R(21300)} overdue`} tone="warning" />
            <Tile label="VAT owed" value={R(18233.4)} note="Opens the VAT ledger" />
          </div>
        </div>
        <div className="rounded-lg border p-3">
          <div className="flex items-baseline justify-between">
            <p className="text-[11px] font-semibold">Revenue by month</p>
            <p className="tabular text-[11px] text-muted-foreground">R thousand</p>
          </div>
          <div className="mt-3 flex h-[92px] items-end gap-2" aria-hidden>
            {revenue.map((v, i) => (
              <div key={months[i]} className="flex flex-1 flex-col items-center gap-1">
                <div className={cn("bar-grow w-full rounded-t-[3px]", i === revenue.length - 1 ? "bg-series-1" : "bg-primary-fixed-dim")}
                  style={{ height: `${(v / 150) * 76}px`, animationDelay: `${i * 60}ms` }} />
                <span className="text-[9px] text-muted-foreground">{months[i]}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 rounded-lg bg-warning-wash px-3 py-2 text-[11.5px] font-semibold text-warning">
          <AlertTriangle className="size-3.5 shrink-0" /> 3 bank lines older than 30 days are not reconciled
          <span className="ml-auto underline underline-offset-2">Open</span>
        </div>
      </div>
    </Frame>
  );
}

/** The readiness ring: 82 points is "nearly ready" (65 to 84). */
export function ReadinessMock({ className }: { className?: string }) {
  const score = 82;
  const c = 2 * Math.PI * 34;
  const cats = [["Record keeping", 26, 30], ["Compliance", 20, 20], ["Financial health", 22, 30], ["Reporting and controls", 14, 20]] as const;
  return (
    <Frame className={cn("w-[260px] p-4", className)}>
      <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-muted-foreground">Financial readiness</p>
      <div className="mt-3 flex items-center gap-4">
        <svg viewBox="0 0 80 80" className="size-[76px] -rotate-90" aria-hidden>
          <circle cx="40" cy="40" r="34" fill="none" stroke="var(--color-muted)" strokeWidth="8" />
          <circle cx="40" cy="40" r="34" fill="none" stroke="var(--color-on-tertiary-fixed-variant)" strokeWidth="8" strokeLinecap="round"
            strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} className="ring-draw" style={{ ["--ring-c" as string]: c }} />
        </svg>
        <div>
          <p className="tabular text-[28px] font-semibold leading-none tracking-[-0.03em]">{score}<span className="text-[13px] text-muted-foreground"> / 100</span></p>
          <p className="mt-1.5 inline-flex rounded-full bg-warning-wash px-2 py-0.5 text-[10.5px] font-bold text-warning">Nearly ready</p>
        </div>
      </div>
      <ul className="mt-4 grid gap-2">
        {cats.map(([name, got, of]) => (
          <li key={name}>
            <div className="flex justify-between text-[10.5px]"><span className="font-semibold">{name}</span><span className="tabular text-muted-foreground">{got} of {of}</span></div>
            <div className="mt-1 h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${(got / of) * 100}%` }} /></div>
          </li>
        ))}
      </ul>
    </Frame>
  );
}

const revenueLines = [
  ["02 Dec", "INV-0138", "Hollard Street Studios", 38500],
  ["04 Dec", "INV-0139", "Coastal Events", 27150],
  ["05 Dec", "Order 1001", "Online store", 1000],
  ["06 Dec", "INV-0140", "Kloof Wedding Co.", 52670],
  ["07 Dec", "INV-0141", "Bay Conference Centre", 29000],
] as const;

export function DrillMock() {
  const total = revenueLines.reduce((s, l) => s + l[3], 0);
  return (
    <div className="relative">
      <Frame className="w-full max-w-[360px] p-4">
        <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-muted-foreground">Revenue this month</p>
        <p className="tabular mt-1 inline-flex items-center gap-2 rounded-md bg-accent px-1.5 text-[24px] font-semibold tracking-[-0.03em]">
          {R(total)}
        </p>
        <p className="mt-1 text-[11px] font-semibold text-good">Up 9% on the same days last month</p>
        <MousePointer2 className="absolute left-[170px] top-[54px] size-5 fill-white text-foreground" aria-hidden />
      </Frame>
      <Frame className="relative -mt-3 ml-6 w-[calc(100%-1.5rem)] sm:ml-14 sm:w-[calc(100%-3.5rem)]">
        <div className="flex items-center gap-2 border-b px-4 py-2.5">
          <CornerDownRight className="size-3.5 text-muted-foreground" />
          <p className="text-[11.5px] font-semibold">Ledger · 4100 Sales · 1 to 7 Dec</p>
        </div>
        <table className="w-full text-[11px]">
          <tbody>
            {revenueLines.map(([d, ref, who, amt]) => (
              <tr key={ref} className="border-b last:border-0">
                <td className="tabular whitespace-nowrap py-2 pl-4 text-muted-foreground">{d}</td>
                <td className="whitespace-nowrap px-2 font-semibold">{ref}</td>
                <td className="hidden truncate px-2 text-muted-foreground sm:table-cell">{who}</td>
                <td className="tabular whitespace-nowrap py-2 pr-4 text-right">{R(amt)}</td>
              </tr>
            ))}
            <tr className="bg-background font-bold">
              <td className="py-2 pl-4" colSpan={2}>Total</td>
              <td className="hidden sm:table-cell" />
              <td className="tabular py-2 pr-4 text-right">{R(total)}</td>
            </tr>
          </tbody>
        </table>
      </Frame>
    </div>
  );
}

export function ReconcileMock() {
  return (
    <Frame className="w-full">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <p className="text-[11.5px] font-semibold">Reconcile · Business current account</p>
        <p className="tabular text-[10.5px] text-muted-foreground">12 of 14 matched</p>
      </div>
      {[["05 Dec", "CARD WOOLWORTHS FOOD", -2140.55, "Groceries for events"], ["06 Dec", "PAYMENT HOLLARD STREET", 38500, "INV-0138"]].map(([d, desc, amt, cat]) => (
        <div key={desc as string} className="flex items-center gap-3 border-b px-4 py-2 text-[11px] opacity-60">
          <Check className="size-3.5 shrink-0 text-good" /><span className="tabular whitespace-nowrap text-muted-foreground">{d}</span>
          <span className="min-w-0 truncate font-semibold">{desc}</span><span className="ml-auto hidden whitespace-nowrap text-muted-foreground xl:inline">{cat}</span>
          <span className="tabular ml-auto whitespace-nowrap xl:ml-0">{R(amt as number)}</span>
        </div>
      ))}
      <div className="p-4">
        <div className="flex items-center gap-3 text-[11.5px]">
          <span className="tabular whitespace-nowrap text-muted-foreground">07 Dec</span>
          <span className="min-w-0 truncate font-semibold">PAYMENT FROM COASTAL EVENTS</span>
          <span className="tabular ml-auto whitespace-nowrap font-semibold text-good">+{R(27150)}</span>
        </div>
        <div className="mt-3 rounded-lg border border-on-tertiary-fixed-variant/30 bg-accent/50 p-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-on-tertiary-fixed-variant">Suggested match</p>
          <div className="mt-1.5 flex items-center gap-3 text-[11.5px]">
            <div className="min-w-0">
              <p className="font-semibold">INV-0139 · Coastal Events</p>
              <p className="text-muted-foreground">Same amount, customer named in the reference</p>
            </div>
            <span className="ml-auto inline-flex shrink-0 rounded-md bg-primary px-2.5 py-1.5 text-[11px] font-semibold text-white">Match</span>
          </div>
        </div>
      </div>
    </Frame>
  );
}

export function InvoiceMock() {
  return (
    <Frame className="w-full p-4">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-[15px] font-semibold">INV-0142</p>
          <p className="text-[11px] text-muted-foreground">Bay Conference Centre · due 21 Dec</p>
        </div>
        <span className="rounded-full bg-good-wash px-2 py-0.5 text-[10.5px] font-bold text-good">Issued</span>
      </div>
      <table className="mt-3 w-full text-[11px]">
        <tbody>
          {[["Event catering, 120 guests", 21600], ["Service staff", 4400]].map(([d, a]) => (
            <tr key={d as string} className="border-b"><td className="py-1.5">{d}</td><td className="text-muted-foreground">15%</td><td className="tabular text-right">{R(a as number)}</td></tr>
          ))}
          <tr><td className="pt-2 text-muted-foreground" colSpan={2}>Subtotal</td><td className="tabular pt-2 text-right">{R(26000)}</td></tr>
          <tr><td className="text-muted-foreground" colSpan={2}>VAT 15%</td><td className="tabular text-right">{R(3900)}</td></tr>
          <tr className="font-bold"><td className="pt-1" colSpan={2}>Total</td><td className="tabular pt-1 text-right">{R(29900)}</td></tr>
        </tbody>
      </table>
    </Frame>
  );
}

export function ProcurementMock() {
  const steps = ["Request", "Quotes", "Order", "Received", "Billed"];
  return (
    <Frame className="w-full p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-[13px] font-semibold">PO-0057 · Cold room service</p>
        <span className="shrink-0 whitespace-nowrap rounded-full bg-warning-wash px-2 py-0.5 text-[10.5px] font-bold text-warning">Needs approval</span>
      </div>
      <ol className="mt-3 flex items-center gap-1" aria-label="Order progress">
        {steps.map((s, i) => (
          <li key={s} className="flex flex-1 flex-col gap-1">
            <span className={cn("h-1 rounded-full", i < 2 ? "bg-primary" : i === 2 ? "bg-warning-mark" : "bg-muted")} />
            <span className="text-[9.5px] text-muted-foreground">{s}</span>
          </li>
        ))}
      </ol>
      <table className="mt-3 w-full text-[10.5px]">
        <thead><tr className="text-left text-muted-foreground"><th className="font-semibold">Supplier quote</th><th className="font-semibold">Lead time</th><th className="text-right font-semibold">Price</th></tr></thead>
        <tbody>
          {[["Frost Line Refrigeration", "3 days", 8450, true], ["Cape Cool Services", "6 days", 7980, false], ["Polar Tech", "10 days", 9200, false]].map(([n, l, p, a]) => (
            <tr key={n as string} className={cn("border-t", a && "font-semibold")}>
              <td className="py-1.5">{n}{a && <span className="ml-1.5 rounded bg-accent px-1 text-[9px] text-on-tertiary-fixed">Accepted</span>}</td>
              <td>{l}</td><td className="tabular text-right">{R(p as number)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Frame>
  );
}

/** Daily projected balance over 90 days; the lowest point is marked as the forecast page marks it. */
export function ForecastMock() {
  const pts = [62, 58, 60, 54, 50, 47, 52, 44, 40, 34, 37, 30, 26, 33, 38, 36, 44, 49, 46, 53, 57, 55, 61, 66, 63, 70];
  const w = 300, h = 110, step = w / (pts.length - 1);
  const y = (v: number) => h - 10 - (v / 80) * (h - 20);
  const line = pts.map((v, i) => `${i ? "L" : "M"}${(i * step).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const low = pts.indexOf(Math.min(...pts));
  return (
    <Frame className="w-full p-4">
      <div className="flex items-baseline justify-between">
        <p className="text-[13px] font-semibold">Cash forecast · 90 days</p>
        <p className="text-[10.5px] text-muted-foreground">Base</p>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 w-full" aria-hidden>
        {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={w} y1={h * f} y2={h * f} stroke="var(--color-grid)" />)}
        <path d={`${line} L${w} ${h} L0 ${h} Z`} fill="var(--color-accent)" opacity="0.6" />
        <path d={line} fill="none" stroke="var(--color-foreground)" strokeWidth="2" className="line-draw" />
        <circle cx={low * step} cy={y(pts[low]!)} r="4" fill="white" stroke="var(--color-critical-mark)" strokeWidth="2" />
      </svg>
      <p className="mt-1 text-[11px]"><span className="font-semibold">Lowest {R(61240)}</span> <span className="text-muted-foreground">on 24 Jan</span></p>
    </Frame>
  );
}

const daily = [3, 5, 4, 6, 8, 5, 4, 7, 9, 6, 5, 8, 10, 7, 6, 9, 11, 8, 7, 10, 12, 9, 8, 11, 13, 10, 9, 12, 14, 11];

export function StoresMock() {
  return (
    <Frame className="w-full p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Store className="size-4 text-on-tertiary-fixed-variant" />
        <p className="text-[13px] font-semibold">Harbour & Vine Pantry</p>
        <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">WooCommerce</span>
        <span className="ml-auto inline-flex items-center gap-1 text-[10.5px] text-good"><span className="size-1.5 rounded-full bg-good-mark" />Read 4 minutes ago</span>
      </div>
      <div className="@container mt-3">
        <div className="grid grid-cols-2 gap-2 @[26rem]:grid-cols-3">
          <Tile label="Sales this month" value={R(18975)} className="col-span-2 @[26rem]:col-span-1" />
          <Tile label="Orders" value="33" />
          <Tile label="Awaiting payment" value="2" />
        </div>
      </div>
      <div className="mt-3 flex h-16 items-end gap-[3px]" aria-hidden>
        {daily.map((v, i) => <div key={i} className="bar-grow flex-1 rounded-t-[2px] bg-series-3" style={{ height: `${(v / 14) * 100}%`, animationDelay: `${i * 20}ms` }} />)}
      </div>
      <p className="mt-1 text-[10px] text-muted-foreground">Sales by day, last 30 days</p>
    </Frame>
  );
}

export function VatMock() {
  return (
    <Frame className="w-full p-4">
      <div className="flex items-center justify-between">
        <p className="text-[13px] font-semibold">VAT return · Oct to Nov</p>
        <ShieldCheck className="size-4 text-good" />
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {["Standard 15%", "Zero-rated", "Exempt", "No VAT"].map((t) => <span key={t} className="rounded-full border px-2 py-0.5 text-[10px] font-semibold">{t}</span>)}
      </div>
      <table className="mt-3 w-full text-[11.5px]">
        <tbody>
          <tr className="border-b"><td className="py-1.5">Output VAT on sales</td><td className="tabular text-right">{R(41827.5)}</td></tr>
          <tr className="border-b"><td className="py-1.5">Input VAT on purchases</td><td className="tabular text-right">-{R(23594.1)}</td></tr>
          <tr className="font-bold"><td className="pt-2">Payable to SARS</td><td className="tabular pt-2 text-right">{R(18233.4)}</td></tr>
        </tbody>
      </table>
    </Frame>
  );
}
