"use client";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { StatementSection, StatementTable, StatementTotal } from "@/components/data/statement";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { Schemas } from "@/lib/api/client";
import { drillHref } from "@/lib/drill";
import { date, money, pct } from "@/lib/format";
import { cn } from "@/lib/utils";

const Check = ({ ok, good, bad }: { ok: boolean; good: string; bad: string }) => (
  <p className={cn("mt-4 flex items-center gap-2 text-sm", ok ? "text-good" : "font-semibold text-critical")}>
    {ok ? <CheckCircle2 className="size-4" aria-hidden /> : <AlertTriangle className="size-4" aria-hidden />}{ok ? good : bad}
  </p>
);

const Linked = ({ href, children, className }: { href: string | null; children: React.ReactNode; className?: string }) =>
  href ? <Link href={href} className={cn("hover:underline", className)}>{children}</Link> : <span className={className}>{children}</span>;

export function ProfitAndLossView({ r, businessId }: { r: Schemas["ProfitAndLoss"]; businessId: string }) {
  const c = r.comparison;
  const cmp = c ? `${date(c.from)} to ${date(c.to)}` : undefined;
  const s = (sec: Schemas["ReportsSection"], prior: Schemas["ReportsSection"] | undefined, sign: 1 | -1 = 1) =>
    <StatementSection section={sec} businessId={businessId} compare={c ? prior ?? null : undefined} sign={sign} />;
  return (
    <Card><CardContent className="pt-4">
      <StatementTable currentLabel={`${date(r.from)} to ${date(r.to)}`} compareLabel={cmp}>
        {s(r.revenue, c?.revenue)}
        {s(r.cost_of_sales, c?.cost_of_sales)}
        <StatementTotal label="Gross profit" cents={r.gross_profit_cents} compare={c ? c.gross_profit_cents : undefined} note={r.gross_margin_bp === null ? undefined : `${pct(r.gross_margin_bp)} margin`} />
        {s(r.operating_expenses, c?.operating_expenses)}
        <StatementTotal label="Operating profit" cents={r.operating_profit_cents} compare={c ? c.operating_profit_cents : undefined} note={`EBITDA ${money(r.ebitda_cents)}`} />
        {s(r.other_income, c?.other_income)}
        {s(r.other_expenses, c?.other_expenses)}
        <StatementTotal label="Profit before tax" cents={r.profit_before_tax_cents} compare={c ? c.profit_before_tax_cents : undefined} />
        {s(r.income_tax, c?.income_tax)}
        <StatementTotal strong label="Net profit" cents={r.net_profit_cents} compare={c ? c.net_profit_cents : undefined} note={r.net_margin_bp === null ? undefined : `${pct(r.net_margin_bp)} margin`} />
      </StatementTable>
    </CardContent></Card>
  );
}

export function BalanceSheetView({ r, businessId }: { r: Schemas["BalanceSheet"]; businessId: string }) {
  const c = r.comparison;
  const s = (sec: Schemas["ReportsSection"], prior: Schemas["ReportsSection"] | undefined) =>
    <StatementSection section={sec} businessId={businessId} compare={c ? prior ?? null : undefined} />;
  return (
    <Card><CardContent className="pt-4">
      <StatementTable currentLabel={date(r.as_of)} compareLabel={c ? date(c.as_of) : undefined}>
        {s(r.non_current_assets, c?.non_current_assets)}
        {s(r.current_assets, c?.current_assets)}
        <StatementTotal strong label="Total assets" cents={r.total_assets_cents} compare={c ? c.total_assets_cents : undefined} />
        {s(r.non_current_liabilities, c?.non_current_liabilities)}
        {s(r.current_liabilities, c?.current_liabilities)}
        <StatementTotal label="Total liabilities" cents={r.total_liabilities_cents} compare={c ? c.total_liabilities_cents : undefined} />
        {s(r.equity, c?.equity)}
        <StatementTotal strong label="Total liabilities and equity" cents={r.total_liabilities_and_equity_cents} compare={c ? c.total_liabilities_and_equity_cents : undefined} />
      </StatementTable>
      <div className="mt-4 flex flex-wrap gap-6 text-sm">
        <span><span className="text-muted-foreground">Current ratio</span> <span className="tabular font-semibold">{r.current_ratio_bp === null ? "-" : (r.current_ratio_bp / 10000).toFixed(2)}</span></span>
        <span><span className="text-muted-foreground">Debt to equity</span> <span className="tabular font-semibold">{r.debt_to_equity_bp === null ? "-" : (r.debt_to_equity_bp / 10000).toFixed(2)}</span></span>
        <span className="text-muted-foreground">Current year earnings run from {date(r.financial_year_start)}</span>
      </div>
      <Check ok={r.balanced} good="Assets equal liabilities plus equity." bad="Assets do not equal liabilities plus equity. Report this with the request ID." />
    </CardContent></Card>
  );
}

export function CashFlowView({ r, businessId }: { r: Schemas["CashFlow"]; businessId: string }) {
  return (
    <Card><CardContent className="pt-4">
      <StatementTable currentLabel={`${date(r.from)} to ${date(r.to)}`}>
        <StatementTotal label="Cash at the start" cents={r.opening_cash_cents} />
        <StatementSection section={r.operating} businessId={businessId} />
        <StatementSection section={r.investing} businessId={businessId} />
        <StatementSection section={r.financing} businessId={businessId} />
        <StatementTotal label="Net change in cash" cents={r.net_change_cents} note={`${money(r.cash_in_cents)} in, ${money(r.cash_out_cents)} out`} />
        <StatementTotal strong label="Cash at the end" cents={r.closing_cash_cents} />
      </StatementTable>
      <p className="mt-3 text-xs text-muted-foreground">Direct method: every bank movement, classified by the account on the other side of the entry.</p>
      <Check ok={r.reconciles} good="Opening cash plus the net change equals the bank balance at the end." bad="The movements do not explain the closing bank balance." />
    </CardContent></Card>
  );
}

export function TrialBalanceView({ r, businessId }: { r: Schemas["TrialBalance"]; businessId: string }) {
  return (
    <Card>
      <Table>
        <THead><TR className="hover:bg-transparent"><TH className="w-20">Code</TH><TH>Account</TH><TH numeric>Debits</TH><TH numeric>Credits</TH><TH numeric>Debit balance</TH><TH numeric>Credit balance</TH></TR></THead>
        <TBody>
          {(r.lines ?? []).map((l) => (
            <TR key={l.account_id}>
              <TD className="tabular text-muted-foreground">{l.code}</TD>
              <TD><Linked href={drillHref(businessId, l.drill)}>{l.name}</Linked></TD>
              <TD numeric className="text-muted-foreground">{money(l.debit_cents)}</TD>
              <TD numeric className="text-muted-foreground">{money(l.credit_cents)}</TD>
              <TD numeric>{l.balance_debit_cents ? money(l.balance_debit_cents) : ""}</TD>
              <TD numeric>{l.balance_credit_cents ? money(l.balance_credit_cents) : ""}</TD>
            </TR>
          ))}
          <TR className="font-semibold hover:bg-transparent"><TD colSpan={4}>Totals</TD><TD numeric>{money(r.total_debit_cents)}</TD><TD numeric>{money(r.total_credit_cents)}</TD></TR>
        </TBody>
      </Table>
      <div className="px-5 pb-5"><Check ok={r.balanced} good="Debits equal credits." bad="Debits and credits differ." /></div>
    </Card>
  );
}

export function VATView({ r, businessId }: { r: Schemas["VATReport"]; businessId: string }) {
  return (
    <div className="grid gap-6">
      {!r.vat_registered && <p className="rounded-xl bg-warning-wash/60 px-4 py-3 text-sm">This business is not marked as VAT registered. Figures show VAT captured on documents for reference only.</p>}
      <dl className="grid grid-cols-1 gap-4 rounded-xl border bg-card p-5 shadow-ambient sm:grid-cols-3">
        <div><dt className="text-xs text-muted-foreground">Output VAT (on sales)</dt><dd><Linked href={drillHref(businessId, r.output_drill)} className="tabular text-xl font-semibold">{money(r.output_vat_cents)}</Linked></dd></div>
        <div><dt className="text-xs text-muted-foreground">Input VAT (on purchases)</dt><dd><Linked href={drillHref(businessId, r.input_drill)} className="tabular text-xl font-semibold">{money(r.input_vat_cents)}</Linked></dd></div>
        <div><dt className="text-xs text-muted-foreground">{r.net_payable_cents >= 0 ? "Payable to SARS" : "Refund due from SARS"}</dt><dd className={cn("tabular text-xl font-semibold", r.net_payable_cents > 0 && "text-critical")}>{money(Math.abs(r.net_payable_cents))}</dd></div>
      </dl>
      <Card>
        <Table>
          <THead><TR className="hover:bg-transparent"><TH>Rate</TH><TH numeric>Sales excl. VAT</TH><TH numeric>Output VAT</TH><TH numeric>Purchases excl. VAT</TH><TH numeric>Input VAT</TH></TR></THead>
          <TBody>
            {(r.rates ?? []).map((x) => (
              <TR key={x.tax_rate_id}>
                <TD><Linked href={drillHref(businessId, x.drill)}>{x.name}</Linked> <span className="text-xs text-muted-foreground">{pct(x.rate_bp)}</span></TD>
                <TD numeric>{money(x.output_base_cents)}</TD><TD numeric>{money(x.output_vat_cents)}</TD>
                <TD numeric>{money(x.input_base_cents)}</TD><TD numeric>{money(x.input_vat_cents)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Card>
      <Card><CardContent className="pt-5 text-sm">
        <p className="font-semibold">Check against the VAT accounts</p>
        <p className="mt-1 text-muted-foreground">Ledger output VAT {money(r.ledger_output_vat_cents)}, input VAT {money(r.ledger_input_vat_cents)}.</p>
        <Check ok={r.untagged_difference_cents === 0} good="Every VAT posting is linked to a rate." bad={`${money(r.untagged_difference_cents)} was posted to VAT without a rate, usually a manual journal. Review it before filing.`} />
        <p className="mt-3 text-xs text-muted-foreground">Prepare the VAT201 from these figures and file on SARS eFiling. Confirm the period matches your VAT category.</p>
      </CardContent></Card>
    </div>
  );
}

const buckets: [keyof Schemas["Buckets"], string][] = [["current_cents", "Not yet due"], ["days_1_30_cents", "1 to 30"], ["days_31_60_cents", "31 to 60"], ["days_61_90_cents", "61 to 90"], ["days_over_90_cents", "Over 90"], ["total_cents", "Total"]];

export function AgeingView({ r, businessId }: { r: Schemas["Ageing"]; businessId: string }) {
  const receivables = r.kind === "receivables";
  const doc = (id: string) => `/b/${businessId}/${receivables ? "invoices" : "expenses"}/${id}`;
  return (
    <div className="grid gap-4">
      <Card>
        <Table>
          <THead><TR className="hover:bg-transparent"><TH>{receivables ? "Customer" : "Supplier"}</TH>{buckets.map(([k, l]) => <TH key={k} numeric>{l}</TH>)}</TR></THead>
          <TBody>
            {(r.contacts ?? []).map((c) => (
              <TR key={c.contact_id}>
                <TD>
                  <details>
                    <summary className="cursor-pointer list-none"><Linked href={drillHref(businessId, c.drill)}>{c.contact_name}</Linked> <span className="text-xs text-muted-foreground">({(c.documents ?? []).length})</span></summary>
                    <ul className="mt-2 grid gap-1 text-xs">
                      {(c.documents ?? []).map((d) => (
                        <li key={d.id} className="flex justify-between gap-4"><Link className="hover:underline" href={doc(d.id)}>{d.number}</Link><span className="text-muted-foreground">due {date(d.due_date)}{d.days_overdue > 0 && `, ${d.days_overdue}d late`}</span><span className="tabular">{money(d.outstanding_cents)}</span></li>
                      ))}
                    </ul>
                  </details>
                </TD>
                {buckets.map(([k]) => <TD key={k} numeric className={cn(k === "total_cents" && "font-semibold", k === "days_over_90_cents" && c.buckets[k] > 0 && "text-critical")}>{c.buckets[k] ? money(c.buckets[k]) : ""}</TD>)}
              </TR>
            ))}
            <TR className="font-semibold hover:bg-transparent"><TD>Total</TD>{buckets.map(([k]) => <TD key={k} numeric>{money(r.totals[k])}</TD>)}</TR>
          </TBody>
        </Table>
      </Card>
      <div className="flex flex-wrap gap-6 text-sm">
        <span><span className="text-muted-foreground">Average days overdue, weighted by value</span> <span className="font-semibold tabular">{r.weighted_days_overdue}</span></span>
        <span><span className="text-muted-foreground">{receivables ? "Receivables" : "Payables"} control account</span> <Linked href={drillHref(businessId, r.control_drill)} className="font-semibold tabular">{money(r.control_account_cents)}</Linked></span>
      </div>
      <Check ok={r.difference_cents === 0} good="The ageing agrees with the control account in the ledger." bad={`The ageing differs from the control account by ${money(r.difference_cents)}. Unallocated payments or manual journals usually explain this.`} />
    </div>
  );
}

const dimLabel: Record<string, string> = { customer: "Customer", project: "Project", job: "Job", cost_centre: "Cost centre", product: "Product" };

export function ProfitabilityView({ r, businessId }: { r: Schemas["Profitability"]; businessId: string }) {
  const row = (x: Schemas["ProfitRow"], strong = false) => (
    <TR key={x.id ?? x.name} className={cn(strong && "font-semibold hover:bg-transparent")}>
      <TD>{strong ? x.name : <Linked href={drillHref(businessId, x.drill)}>{x.name}</Linked>}{x.quantity && <span className="block text-xs text-muted-foreground">{Number(x.quantity)} sold</span>}</TD>
      <TD numeric>{money(x.revenue_cents)}</TD>
      <TD numeric className="text-muted-foreground">{x.share_of_revenue_bp === null ? "" : pct(x.share_of_revenue_bp)}</TD>
      <TD numeric>{money(x.direct_costs_cents)}</TD>
      <TD numeric className={cn(x.gross_profit_cents < 0 && "text-critical")}>{money(x.gross_profit_cents)}</TD>
      <TD numeric className="text-muted-foreground">{x.gross_margin_bp === null ? "-" : pct(x.gross_margin_bp)}</TD>
      <TD numeric className="text-muted-foreground">{money(x.overheads_cents)}</TD>
      <TD numeric className={cn("font-medium", x.contribution_cents < 0 && "text-critical")}>{money(x.contribution_cents)}</TD>
    </TR>
  );
  return (
    <div className="grid gap-3">
      <Card>
        <Table>
          <THead><TR className="hover:bg-transparent"><TH>{dimLabel[r.dimension] ?? r.dimension}</TH><TH numeric>Revenue</TH><TH numeric>Share</TH><TH numeric>Direct costs</TH><TH numeric>Gross profit</TH><TH numeric>Margin</TH><TH numeric>Overheads</TH><TH numeric>After overheads</TH></TR></THead>
          <TBody>
            {(r.rows ?? []).map((x) => row(x))}
            {(r.unallocated.revenue_cents !== 0 || r.unallocated.direct_costs_cents !== 0) && row(r.unallocated)}
            {row(r.total, true)}
          </TBody>
        </Table>
      </Card>
      <p className="text-xs text-muted-foreground">{r.cost_basis}</p>
    </div>
  );
}

export function BreakEvenView({ r, businessId }: { r: Schemas["BreakEven"]; businessId: string }) {
  const row = (k: string, v: React.ReactNode, href?: string | null) => (
    <div className="flex justify-between gap-3 border-b py-2.5 last:border-0"><dt>{href ? <Link className="hover:underline" href={href}>{k}</Link> : k}</dt><dd className="tabular font-medium">{v}</dd></div>
  );
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card><CardContent className="pt-5">
        <dl className="text-sm">
          {row("Revenue", money(r.revenue_cents))}
          {row("Variable costs", money(r.variable_costs_cents), drillHref(businessId, r.variable_drill))}
          {row("Contribution", <>{money(r.contribution_cents)} {r.contribution_margin_bp !== null && <span className="text-muted-foreground">({pct(r.contribution_margin_bp)})</span>}</>)}
          {row("Fixed costs", money(r.fixed_costs_cents), drillHref(businessId, r.fixed_drill))}
          {row("Fixed costs per month", money(r.monthly_fixed_costs_cents))}
        </dl>
        {r.unclassified_costs_cents > 0 && (
          <p className="mt-4 rounded-lg bg-warning-wash/60 px-3 py-2 text-sm">{money(r.unclassified_costs_cents)} of costs sit on accounts with no cost behaviour and are treated as fixed. <Link className="font-semibold underline" href={`/b/${businessId}/finance/accounting/accounts`}>Classify them</Link> for a sharper answer.</p>
        )}
      </CardContent></Card>
      <Card><CardContent className="grid content-start gap-5 pt-5">
        <div>
          <p className="text-sm text-muted-foreground">Monthly revenue needed to break even</p>
          <p className="tabular text-stats-number">{r.monthly_break_even_revenue_cents === null ? "Not reachable" : money(r.monthly_break_even_revenue_cents, { whole: true })}</p>
          {!r.reachable && <p className="text-sm text-critical">Variable costs take all of revenue, so no level of sales covers fixed costs at current margins.</p>}
        </div>
        <div>
          <p className="text-sm text-muted-foreground">Margin of safety</p>
          <p className={cn("tabular text-2xl font-semibold", r.margin_of_safety_bp !== null && r.margin_of_safety_bp < 0 && "text-critical")}>{r.margin_of_safety_bp === null ? "-" : pct(r.margin_of_safety_bp)}</p>
          <p className="text-xs text-muted-foreground">How far revenue could fall before the business makes a loss, over these {r.days} days.</p>
        </div>
        {r.break_even_revenue_cents !== null && <Badge tone="accent" className="justify-self-start">Break-even for the period: {money(r.break_even_revenue_cents, { whole: true })}</Badge>}
      </CardContent></Card>
    </div>
  );
}
