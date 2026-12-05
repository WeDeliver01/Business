"use client";
import { Download, Printer } from "lucide-react";
import { ReadinessNav } from "@/components/docs/navs";
import { CheckRow } from "@/components/readiness/check-row";
import { AgeingView, BalanceSheetView, CashFlowView, ProfitAndLossView } from "@/components/reports/views";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, titleCase } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="break-before-page">
      <h2 className="mb-3 flex items-baseline gap-3 text-lg font-semibold"><span className="label-caps text-on-tertiary-fixed-variant">{String(n).padStart(2, "0")}</span>{title}</h2>
      {children}
    </section>
  );
}

export default function PackPage() {
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/readiness/pack", { params: { path } });
  const p = q.data;
  const biz = (p?.business ?? {}) as Record<string, string | null>;
  let n = 0;
  return (
    <>
      <PageHeader title="Funding pack" description="The statements a bank or investor asks for, in one document. Print it to PDF or share the figures from here."
        actions={<Button variant="secondary" className="print:hidden" onClick={() => window.print()}><Printer /> Print or save as PDF</Button>} />
      <div className="print:hidden"><ReadinessNav /></div>
      <ErrorNote error={q.error} className="mb-4" />
      {!p ? <Skeleton className="h-[40rem]" /> : (
        <div className="grid grid-cols-1 gap-10">
          <Card><CardContent className="grid gap-1 pt-6">
            <p className="label-caps text-on-tertiary-fixed-variant">Prepared {date(p.generated_at)} · figures as at {date(p.as_of)}</p>
            <p className="text-2xl font-semibold">{biz.legal_name}</p>
            <p className="text-sm text-muted-foreground">{[biz.trading_name, biz.registration_number && `Reg. ${biz.registration_number}`, biz.vat_number && `VAT ${biz.vat_number}`, biz.industry].filter(Boolean).join(" · ")}</p>
            {p.readiness && <p className="mt-2 text-sm">Financial readiness score <span className="font-semibold">{p.readiness.score}/100</span> ({titleCase(p.readiness.grade)})</p>}
          </CardContent></Card>
          {p.profit_and_loss_12_months && <Section n={++n} title="Profit and loss, last 12 months"><ProfitAndLossView r={p.profit_and_loss_12_months} businessId={businessID} /></Section>}
          {p.profit_and_loss_year_to_date && <Section n={++n} title="Profit and loss, financial year to date"><ProfitAndLossView r={p.profit_and_loss_year_to_date} businessId={businessID} /></Section>}
          {p.balance_sheet && <Section n={++n} title="Balance sheet"><BalanceSheetView r={p.balance_sheet} businessId={businessID} /></Section>}
          {p.cash_flow_12_months && <Section n={++n} title="Cash flow, last 12 months"><CashFlowView r={p.cash_flow_12_months} businessId={businessID} /></Section>}
          {p.aged_receivables && <Section n={++n} title="Aged receivables"><AgeingView r={p.aged_receivables} businessId={businessID} /></Section>}
          {p.aged_payables && <Section n={++n} title="Aged payables"><AgeingView r={p.aged_payables} businessId={businessID} /></Section>}
          {p.readiness && (
            <Section n={++n} title="Record-keeping checks">
              <Card><CardContent className="pt-2"><ul>{(p.readiness.checks ?? []).map((c) => <CheckRow key={c.key} c={c} businessId={businessID} />)}</ul></CardContent></Card>
            </Section>
          )}
          <Section n={++n} title="Supporting documents">
            <Card>
              {(p.supporting_documents ?? []).length === 0 ? <CardContent className="pt-6 text-sm text-muted-foreground">No supporting documents uploaded. Add bank statements, tax clearance and registration papers under Settings, Documents.</CardContent> : (
                <Table>
                  <THead><TR className="hover:bg-transparent"><TH>Document</TH><TH>Category</TH><TH>Period end</TH><TH>Uploaded</TH></TR></THead>
                  <TBody>
                    {(p.supporting_documents ?? []).map((d) => (
                      <TR key={d.id}>
                        <TD><a className="inline-flex items-center gap-1 hover:underline" href={`/api/v1/businesses/${businessID}/documents/${d.id}/download`}><Download className="size-3.5 print:hidden" aria-hidden />{d.filename}</a></TD>
                        <TD>{titleCase(d.category)}</TD><TD>{d.period_end ? date(d.period_end) : "-"}</TD><TD className="text-muted-foreground">{date(d.uploaded_at)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </Card>
          </Section>
        </div>
      )}
    </>
  );
}
