"use client";
import { Landmark, Plus, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { BankAccountDialog } from "@/components/banking/bank-account-dialog";
import { ImportDialog } from "@/components/banking/import-dialog";
import { BankingNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { date, money, pct } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useBankAccounts } from "@/lib/hooks/lookups";
import { cn } from "@/lib/utils";

export default function BankingPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const router = useRouter();
  const sp = useSearchParams();
  const [adding, setAdding] = useState(false);
  const importing = sp.get("import") === "1";
  const accounts = useBankAccounts();
  const status = $api.useQuery("get", "/api/v1/businesses/{businessID}/reconciliation/status", { params: { path } });
  const byId = new Map((status.data?.data ?? []).map((s) => [s.bank_account_id, s]));
  const list = accounts.data?.data ?? [];
  const b = `/b/${businessID}`;
  const closeImport = () => router.replace(`${b}/finance/banking`, { scroll: false });

  return (
    <>
      <PageHeader title="Banking" description="Bank balances from the ledger beside the balances your statements report. A difference means something is not yet recorded."
        actions={can("banking.manage") && (
          <>
            <Button variant="secondary" onClick={() => setAdding(true)}><Plus /> Add account</Button>
            <Button onClick={() => router.replace(`${b}/finance/banking?import=1`, { scroll: false })} disabled={list.length === 0}><Upload /> Import statement</Button>
          </>
        )} />
      <BankingNav />
      <ErrorNote error={accounts.error ?? status.error} className="mb-4" />
      {accounts.isPending ? <Skeleton className="h-64" /> : list.length === 0 ? (
        <Card><Empty icon={Landmark} title="No bank accounts yet" body="Add the accounts the business banks with, then import statements to reconcile them." /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {list.map((a) => {
            const s = byId.get(a.id);
            const diff = s?.difference_cents ?? null;
            return (
              <Card key={a.id} className={cn("p-6", !a.is_active && "opacity-60")}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold">{a.name}</h2>
                    <p className="text-sm text-muted-foreground">
                      {[a.bank_name, a.account_number_last4 && `ending ${a.account_number_last4}`, a.account_type.replace("_", " ")].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  {!a.is_active ? <Badge>closed</Badge> : diff === null ? <Badge tone="warning">no statement yet</Badge> : diff === 0 ? <Badge tone="good">in agreement</Badge> : <Badge tone="critical">difference</Badge>}
                </div>
                <dl className="mt-5 grid grid-cols-2 gap-4">
                  <div>
                    <dt className="text-xs text-muted-foreground">Ledger balance</dt>
                    <dd><Link href={`${b}/finance/transactions?account_id=${a.ledger_account_id}`} className="tabular text-xl font-semibold hover:underline">{money(a.ledger_balance_cents)}</Link></dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Statement balance{a.statement_balance_date ? ` at ${date(a.statement_balance_date)}` : ""}</dt>
                    <dd className="tabular text-xl font-semibold">{a.statement_balance_cents === null ? <span className="text-muted-foreground">-</span> : money(a.statement_balance_cents)}</dd>
                  </div>
                </dl>
                {s && (
                  <div className="mt-5 border-t pt-4 text-sm">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-muted-foreground">Reconciled, last 90 days</span>
                      <span className="tabular font-semibold">{pct(s.reconciled_pct_bp, 0)} <span className="font-normal text-muted-foreground">({s.reconciled_last_90_days} of {s.lines_last_90_days})</span></span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                      <div className="h-full rounded-full bg-good-mark" style={{ width: `${Math.min(100, (s.reconciled_pct_bp ?? 0) / 100)}%` }} />
                    </div>
                    <ul className="mt-4 grid gap-1.5">
                      <li className="flex justify-between gap-2">
                        <Link className="hover:underline" href={`${b}/finance/banking/reconcile?bank_account_id=${a.id}`}>On the statement, not in the ledger ({s.unrecorded_count})</Link>
                        <span className="tabular">{money(s.unrecorded_cents)}</span>
                      </li>
                      <li className="flex justify-between gap-2">
                        <span>In the ledger, not on the statement ({s.unpresented_count})</span>
                        <span className="tabular">{money(s.unpresented_cents)}</span>
                      </li>
                      {diff !== null && diff !== 0 && (
                        <li className="flex justify-between gap-2 font-semibold text-critical"><span>Unexplained difference</span><span className="tabular">{money(diff)}</span></li>
                      )}
                    </ul>
                    {s.oldest_unreconciled && <p className="mt-3 text-xs text-muted-foreground">Oldest unreconciled line: {date(s.oldest_unreconciled)}</p>}
                  </div>
                )}
                <div className="mt-5 flex flex-wrap gap-2">
                  <Button size="sm" asChild><Link href={`${b}/finance/banking/reconcile?bank_account_id=${a.id}`}>Reconcile{a.unreconciled_count ? ` ${a.unreconciled_count}` : ""}</Link></Button>
                  <Button size="sm" variant="secondary" asChild><Link href={`${b}/finance/banking/transactions?bank_account_id=${a.id}`}>Statement lines</Link></Button>
                  {a.last_import_at && <span className="self-center text-xs text-muted-foreground">Last import {date(a.last_import_at)}</span>}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {adding && <BankAccountDialog onClose={() => setAdding(false)} />}
      {importing && list.length > 0 && <ImportDialog onClose={closeImport} />}
    </>
  );
}
