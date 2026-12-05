"use client";
import { Download } from "lucide-react";
import { BankingNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

export default function ImportsPage() {
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/bank-imports", { params: { path } });
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Banking" description="Each statement file imported, with what was read from it. The original file is kept." />
      <BankingNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="No imports yet" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Imported</TH><TH>File</TH><TH>Account</TH><TH>Covers</TH><TH numeric>New</TH><TH numeric>Duplicates</TH><TH numeric>Failed</TH><TH>By</TH></TR></THead>
            <TBody>
              {rows.map((i) => (
                <TR key={i.id}>
                  <TD className="whitespace-nowrap">{date(i.created_at)}</TD>
                  <TD>
                    {i.document_id ? <a className="inline-flex items-center gap-1 hover:underline" href={`/api/v1/businesses/${businessID}/documents/${i.document_id}/download`}><Download className="size-3.5" aria-hidden />{i.filename}</a> : i.filename}
                    <span className="block font-mono text-[11px] text-muted-foreground" title="SHA-256 of the file">{i.file_sha256.slice(0, 16)}</span>
                  </TD>
                  <TD className="text-muted-foreground">{i.bank_account_name}</TD>
                  <TD className="whitespace-nowrap text-muted-foreground">{i.first_date ? `${date(i.first_date)} to ${date(i.last_date)}` : "-"}</TD>
                  <TD numeric>{i.rows_imported}</TD>
                  <TD numeric className="text-muted-foreground">{i.rows_duplicate}</TD>
                  <TD numeric className={i.rows_failed ? "font-semibold text-critical" : "text-muted-foreground"} title={(i.errors ?? []).map((e) => `Line ${e.line}: ${e.message}`).join("\n")}>{i.rows_failed}</TD>
                  <TD className="text-muted-foreground">{i.imported_by}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
