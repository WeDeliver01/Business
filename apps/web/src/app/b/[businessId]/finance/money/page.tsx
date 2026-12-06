"use client";
import { ArrowLeftRight, PiggyBank, Plus, RefreshCw, TrendingUp, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { accountTypeLabel, BankAccountDialog } from "@/components/banking/bank-account-dialog";
import { BalanceDialog, IncomeDialog, TransferDialog } from "@/components/money/dialogs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, type Schemas } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

type Dialog = "income" | "account" | "transfer" | null;

export default function MoneyPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const router = useRouter();
  const sp = useSearchParams();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/money", { params: { path } });
  const s = q.data;
  const open = (sp.get("new") as Dialog) ?? null;
  const setOpen = (d: Dialog) => router.replace(d ? `?new=${d}` : "?", { scroll: false });
  const [updating, setUpdating] = useState<Schemas["MoneyAccount"] | null>(null);
  const b = `/b/${businessID}`;
  const accounts = s?.accounts ?? [];
  const canIncome = can("transactions.manage");
  const canBank = can("banking.manage");

  return (
    <>
      <PageHeader eyebrow="Money in and out" title="Money"
        description="What the business has in each account, what came in and where it came from. Enter balances and income by hand, or import statements in Banking."
        actions={<>
          {canBank && <Button variant="secondary" onClick={() => setOpen("account")}><Plus /> Add account</Button>}
          {canBank && accounts.length > 1 && <Button variant="secondary" onClick={() => setOpen("transfer")}><ArrowLeftRight /> Move money</Button>}
          {canIncome && <Button onClick={() => setOpen("income")}><Plus /> Record income</Button>}
        </>}
      />
      <ErrorNote error={q.error} className="mb-6" />
      {q.isPending ? <div className="grid gap-4"><Skeleton className="h-28" /><Skeleton className="h-64" /></div> : s && (
        <div className="grid gap-6">
          {accounts.length === 0 ? (
            <GettingStarted canBank={canBank} canIncome={canIncome} onAccount={() => setOpen("account")} onIncome={() => setOpen("income")} />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
                <Tile icon={Wallet} label="Available cash" value={s.available_cents} hint="Current, cheque and cash accounts" />
                <Tile icon={PiggyBank} label="Savings" value={s.savings_cents} />
                <Tile icon={TrendingUp} label="Investments" value={s.investments_cents} hint="Not counted as cash in bank" />
                <Tile label="Owed on cards" value={s.cards_owed_cents} negative />
                <Tile label="Net position" value={s.net_cents} hint="Everything above, less cards" strong />
              </div>

              <Card>
                <CardHeader><div><CardTitle>Accounts</CardTitle><CardDescription>Balances from the books as at {date(s.as_of)}. Update one when your statement or app shows a different figure.</CardDescription></div></CardHeader>
                <Table>
                  <THead><TR><TH>Account</TH><TH>Type</TH><TH>Last entry</TH><TH numeric>Balance</TH><TH /></TR></THead>
                  <TBody>
                    {accounts.map((a) => (
                      <TR key={a.id}>
                        <TD>
                          <Link className="font-medium hover:underline" href={`${b}/finance/transactions?account_id=${a.ledger_account_id}`}>{a.name}</Link>
                          {a.bank_name && <span className="block text-xs text-muted-foreground">{a.bank_name}</span>}
                        </TD>
                        <TD><Badge tone={a.account_type === "investment" ? "accent" : "neutral"}>{accountTypeLabel[a.account_type] ?? a.account_type}</Badge></TD>
                        <TD className="text-muted-foreground">{a.last_entry_date ? date(a.last_entry_date) : "None"}</TD>
                        <TD numeric className={cn("font-semibold", a.account_type === "credit_card" && a.balance_cents > 0 && "text-critical")}>
                          {a.account_type === "credit_card" ? `${money(a.balance_cents)} owed` : money(a.balance_cents)}
                        </TD>
                        <TD className="text-right">{canBank && <Button size="sm" variant="ghost" onClick={() => setUpdating(a)}><RefreshCw /> Update balance</Button>}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </Card>
            </>
          )}

          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader>
                <div><CardTitle>Money received</CardTitle><CardDescription>Income recorded by hand and customer payments, newest first</CardDescription></div>
                <Link href={`${b}/finance/expenses/spend?kind=income`} className="text-sm font-semibold hover:underline">All income</Link>
              </CardHeader>
              <CardContent>
                <div className="mb-5 grid grid-cols-2 gap-4 border-b pb-5">
                  <Figure label="Received this month" value={s.received_month_cents} />
                  <Figure label="Received this financial year" value={s.received_year_cents} />
                </div>
                {(s.recent_receipts ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing received yet. {canIncome && <button type="button" className="font-semibold text-foreground hover:underline" onClick={() => setOpen("income")}>Record income</button>}</p>
                ) : (
                  <ul className="grid divide-y">
                    {(s.recent_receipts ?? []).map((r) => (
                      <li key={`${r.kind}-${r.id}`} className="flex items-center justify-between gap-4 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{r.from ?? r.description}</p>
                          <p className="truncate text-xs text-muted-foreground">{date(r.date)} · {r.source} · into {r.bank_account_name}</p>
                        </div>
                        <span className="shrink-0 text-sm font-semibold tabular">{money(r.amount_cents)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
            <IncomeSources s={s} businessId={businessID} />
          </div>
        </div>
      )}
      {open === "income" && <IncomeDialog onClose={() => setOpen(null)} />}
      {open === "account" && <BankAccountDialog onClose={() => setOpen(null)} />}
      {open === "transfer" && <TransferDialog onClose={() => setOpen(null)} />}
      {updating && <BalanceDialog account={updating} onClose={() => setUpdating(null)} />}
    </>
  );
}

function Tile({ label, value, hint, icon: Icon, negative, strong }: { label: string; value: number; hint?: string; icon?: typeof Wallet; negative?: boolean; strong?: boolean }) {
  return (
    <Card className={cn("p-5", strong && "border-foreground/20")}>
      <p className="flex items-center gap-2 text-sm text-muted-foreground">{Icon && <Icon className="size-4" aria-hidden />}{label}</p>
      <p className={cn("mt-2 text-stats-number tabular", negative && value > 0 && "text-critical")}>{money(value, { whole: true })}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

function Figure({ label, value }: { label: string; value: number }) {
  return <div><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 text-xl font-semibold tabular">{money(value, { whole: true })}</p></div>;
}

/** Income by source, this month and this financial year, from the books (excluding VAT). */
function IncomeSources({ s, businessId }: { s: Schemas["CashbookSummary"]; businessId: string }) {
  const sources = (s.sources ?? []).filter((x) => x.year_cents !== 0 || x.month_cents !== 0);
  const max = Math.max(1, ...sources.map((x) => Math.abs(x.year_cents)));
  return (
    <Card>
      <CardHeader><div><CardTitle>Income by source</CardTitle><CardDescription>Earned this financial year, excluding VAT</CardDescription></div></CardHeader>
      <CardContent>
        <div className="mb-5 grid grid-cols-2 gap-4 border-b pb-5">
          <Figure label="Earned this month" value={s.earned_month_cents} />
          <Figure label="Earned this year" value={s.earned_year_cents} />
        </div>
        {sources.length === 0 ? <p className="text-sm text-muted-foreground">No income yet. Each income source you record against shows here.</p> : (
          <ul className="grid gap-3">
            {sources.map((x) => (
              <li key={x.account_id} title={`${x.name}: ${money(x.year_cents)} this year, ${money(x.month_cents)} this month`}>
                <Link href={`/b/${businessId}/finance/transactions?account_id=${x.account_id}&from=${s.year_from}&to=${s.as_of}`} className="block hover:opacity-80">
                  <div className="flex justify-between gap-3 text-sm"><span className="truncate">{x.name}</span><span className="shrink-0 font-semibold tabular">{money(x.year_cents, { whole: true })}</span></div>
                  <div className="mt-1.5 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full bg-series-1" style={{ width: `${Math.max(2, (Math.abs(x.year_cents) / max) * 100)}%` }} /></div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function GettingStarted({ canBank, canIncome, onAccount, onIncome }: { canBank: boolean; canIncome: boolean; onAccount: () => void; onIncome: () => void }) {
  return (
    <Card>
      <CardHeader><div><CardTitle>Start with where your money is</CardTitle><CardDescription>No statements needed. You can import them later in Banking and reconcile.</CardDescription></div></CardHeader>
      <CardContent>
        <ol className="grid gap-4 md:grid-cols-3">
          {[
            ["Add your accounts", "Your business cheque account, savings, investments, cash on hand and credit cards, each with today's balance.", canBank && <Button size="sm" onClick={onAccount}><Plus /> Add account</Button>],
            ["Record income as it comes in", "How much, which account it went into, what it was for and who paid. Add your own income sources as you go.", canIncome && <Button size="sm" variant="secondary" onClick={onIncome}><Plus /> Record income</Button>],
            ["Keep balances current", "When a statement shows interest, fees or a change in an investment's value, update the balance and the difference is recorded.", null],
          ].map(([title, body, action], i) => (
            <li key={String(title)} className="rounded-lg border p-4">
              <p className="label-caps text-[11px] text-on-tertiary-fixed-variant">Step {i + 1}</p>
              <p className="mt-1 font-semibold">{title}</p>
              <p className="mt-1 text-sm text-muted-foreground">{body}</p>
              {action && <div className="mt-3">{action}</div>}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
