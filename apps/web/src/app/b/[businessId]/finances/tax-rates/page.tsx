"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FinancesNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { fetchClient } from "@/lib/api/client";
import { pct } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useTaxRates } from "@/lib/hooks/lookups";

const kinds: Record<string, string> = { standard: "Standard rated", zero: "Zero rated", exempt: "Exempt", no_vat: "Outside the VAT system" };

export default function TaxRatesPage() {
  const can = useCan();
  const q = useTaxRates();
  const [adding, setAdding] = useState(false);
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Finances" description="VAT rates applied to invoice, bill and transaction lines. The VAT return groups by these."
        actions={can("accounts.manage") && <Button variant="secondary" onClick={() => setAdding(true)}><Plus /> New rate</Button>} />
      <FinancesNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-40" /></div> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Code</TH><TH>Name</TH><TH>Treatment</TH><TH numeric>Rate</TH></TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD className="tabular text-muted-foreground">{r.code}</TD>
                  <TD className="font-medium">{r.name}{!r.is_active && <Badge className="ml-2">archived</Badge>}</TD>
                  <TD className="text-muted-foreground">{kinds[r.kind] ?? r.kind}</TD>
                  <TD numeric>{pct(r.rate_bp, 2)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {adding && <TaxRateDialog onClose={() => setAdding(false)} />}
    </>
  );
}

function TaxRateDialog({ onClose }: { onClose: () => void }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const [v, setV] = useState({ code: "", name: "", kind: "standard", rate: "15" });
  const [busy, setBusy] = useState(false);
  const bp = Math.round(Number(v.rate.replace(",", ".")) * 100);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="New VAT rate">
        <form className="grid gap-4" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await fetchClient.POST("/api/v1/businesses/{businessID}/tax-rates", { params: { path }, body: { code: v.code, name: v.name, kind: v.kind, rate_bp: v.kind === "standard" ? bp : 0 } });
            toast.success("VAT rate added");
            qc.invalidateQueries();
            onClose();
          } catch (err) {
            applyApiError(err);
          } finally {
            setBusy(false);
          }
        }}>
          <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
            <Field label="Code" htmlFor="tr-code"><Input id="tr-code" required value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} /></Field>
            <Field label="Name" htmlFor="tr-name"><Input id="tr-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Treatment" htmlFor="tr-kind">
              <Select id="tr-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
            </Field>
            {v.kind === "standard" && <Field label="Rate (%)" htmlFor="tr-rate"><Input id="tr-rate" inputMode="decimal" required value={v.rate} onChange={(e) => setV({ ...v, rate: e.target.value })} /></Field>}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={v.kind === "standard" && !(bp > 0)}>Add rate</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
