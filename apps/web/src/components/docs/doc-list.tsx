"use client";
import Link from "next/link";
import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { date, money, count } from "@/lib/format";
import { cn } from "@/lib/utils";

export type DocRow = {
  id: string; number: string; contact: string; date: string; due: string; status: string; total: number; balance: number; overdueDays: number; reference?: string | null;
};

/** Invoices and bills share one list: number, contact, dates, status, totals, with overdue made obvious. */
export function DocList({ rows, hrefBase, isPending, error, emptyTitle, emptyBody, emptyAction }: {
  rows: DocRow[]; hrefBase: string; isPending: boolean; error: unknown; emptyTitle: string; emptyBody?: string; emptyAction?: React.ReactNode;
}) {
  const outstanding = rows.reduce((s, r) => s + (["void", "draft"].includes(r.status) ? 0 : r.balance), 0);
  const overdue = rows.reduce((s, r) => s + (r.overdueDays > 0 && !["void", "draft", "paid"].includes(r.status) ? r.balance : 0), 0);
  return (
    <>
      <ErrorNote error={error} className="mb-4" />
      {rows.length > 0 && (
        <dl className="mb-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">
          <div><dt className="inline text-muted-foreground">Listed </dt><dd className="inline font-semibold">{rows.length}</dd></div>
          <div><dt className="inline text-muted-foreground">Outstanding </dt><dd className="tabular inline font-semibold">{money(outstanding)}</dd></div>
          <div><dt className="inline text-muted-foreground">Overdue </dt><dd className={cn("tabular inline font-semibold", overdue > 0 && "text-critical")}>{money(overdue)}</dd></div>
        </dl>
      )}
      <Card>
        {isPending ? <div className="grid gap-2 p-6">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          : rows.length === 0 ? <Empty title={emptyTitle} body={emptyBody} action={emptyAction} />
          : (
            <Table>
              <THead><TR className="hover:bg-transparent"><TH>Number</TH><TH>Contact</TH><TH>Date</TH><TH>Due</TH><TH>Status</TH><TH numeric>Total</TH><TH numeric>Balance</TH></TR></THead>
              <TBody>
                {rows.map((r) => {
                  const overdueNow = r.overdueDays > 0 && !["paid", "void", "draft"].includes(r.status);
                  return (
                    <TR key={r.id} className="relative">
                      <TD className="font-medium"><Link href={`${hrefBase}/${r.id}`} className="after:absolute after:inset-0 hover:underline">{r.number}</Link></TD>
                      <TD>{r.contact}{r.reference && <span className="block text-xs text-muted-foreground">{r.reference}</span>}</TD>
                      <TD className="whitespace-nowrap">{date(r.date)}</TD>
                      <TD className="whitespace-nowrap">{date(r.due)}{overdueNow && <span className="block text-xs font-semibold text-critical">{count(r.overdueDays, "day")} overdue</span>}</TD>
                      <TD><StatusBadge status={overdueNow ? "overdue" : r.status} /></TD>
                      <TD numeric>{money(r.total)}</TD>
                      <TD numeric className={cn(r.balance === 0 && "text-muted-foreground")}>{money(r.balance)}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
      </Card>
    </>
  );
}
