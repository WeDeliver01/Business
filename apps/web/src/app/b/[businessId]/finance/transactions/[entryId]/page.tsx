"use client";
import { ArrowLeft, ExternalLink, Undo2 } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { DocHeaderFacts } from "@/components/docs/doc-detail";
import { VoidDialog } from "@/components/docs/void-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { sourceHref } from "@/lib/sources";

export default function EntryPage() {
  const { entryId } = useParams<{ entryId: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const [reversing, setReversing] = useState(false);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/journal-entries/{entryID}", { params: { path: { ...path, entryID: entryId } } });
  const e = q.data;
  if (q.error) return <ErrorNote error={q.error} />;
  if (!e) return <Skeleton className="h-96" />;
  const lines = e.lines ?? [];
  const dr = lines.reduce((s, l) => s + l.debit_cents, 0);
  const cr = lines.reduce((s, l) => s + l.credit_cents, 0);
  const src = sourceHref(businessID, e.source_type, e.source_id);
  const b = `/b/${businessID}`;
  return (
    <>
      <Link href={`${b}/finance/transactions/journals`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Journal entries</Link>
      <PageHeader title={`Journal ${e.entry_number}`} description={e.description}
        actions={
          <>
            {src && <Button variant="secondary" asChild><Link href={src}><ExternalLink /> Source document</Link></Button>}
            {!e.reversed_by_entry_id && !e.reverses_entry_id && can("journals.reverse") && ["manual", "opening_balance", "depreciation"].includes(e.source_type) &&
              <Button variant="secondary" onClick={() => setReversing(true)}><Undo2 /> Reverse</Button>}
          </>
        } />
      <div className="grid gap-6">
        {(e.reversed_by_entry_id || e.reverses_entry_id) && (
          <div className="rounded-xl border bg-warning-wash/50 px-4 py-3 text-sm">
            {e.reversed_by_entry_id && <>This entry was reversed. <Link className="font-semibold underline" href={`${b}/finance/transactions/${e.reversed_by_entry_id}`}>See the reversal</Link>.</>}
            {e.reverses_entry_id && <>This entry reverses <Link className="font-semibold underline" href={`${b}/finance/transactions/${e.reverses_entry_id}`}>an earlier entry</Link>.</>}
          </div>
        )}
        <Card>
          <CardContent className="pt-6">
            <DocHeaderFacts facts={[
              ["Entry date", date(e.entry_date)],
              ["Source", <span key="s" className="capitalize">{e.source_type.replace(/_/g, " ")}</span>],
              ["Reference", e.reference || "-"],
              ["Posted", `${new Date(e.posted_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Johannesburg" })} by ${e.posted_by_name ?? "system"}`],
            ]} />
          </CardContent>
        </Card>
        <Card>
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Account</TH><TH>Line note</TH><TH numeric>Debit</TH><TH numeric>Credit</TH></TR></THead>
            <TBody>
              {lines.map((l) => (
                <TR key={l.id}>
                  <TD>
                    <Link href={`${b}/finance/transactions?account_id=${l.account_id}&to=${e.entry_date}`} className="hover:underline">
                      <span className="tabular text-xs text-muted-foreground">{l.account_code}</span> {l.account_name}
                    </Link>
                    <span className="flex flex-wrap gap-1">
                      {l.customer_id && <Badge>customer</Badge>}{l.supplier_id && <Badge>supplier</Badge>}{l.project_id && <Badge>project</Badge>}
                      {l.cost_centre_id && <Badge>cost centre</Badge>}{l.tax_rate_id && <Badge>VAT</Badge>}
                    </span>
                  </TD>
                  <TD className="text-muted-foreground">{l.description ?? ""}</TD>
                  <TD numeric>{l.debit_cents ? money(l.debit_cents) : ""}</TD>
                  <TD numeric>{l.credit_cents ? money(l.credit_cents) : ""}</TD>
                </TR>
              ))}
              <TR className="font-semibold hover:bg-transparent"><TD colSpan={2} className="text-right">Totals</TD><TD numeric>{money(dr)}</TD><TD numeric>{money(cr)}</TD></TR>
            </TBody>
          </Table>
        </Card>
      </div>
      <VoidDialog open={reversing} onOpenChange={setReversing} title={`Reverse journal ${e.entry_number}`} cta="Post reversal"
        onConfirm={(reason, d) => fetchClient.POST("/api/v1/businesses/{businessID}/journal-entries/{entryID}/reverse", { params: { path: { ...path, entryID: entryId } }, body: { reason, date: d } })} />
    </>
  );
}
