"use client";
import { Plus, Shapes } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { OperationsNav } from "@/components/docs/navs";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { fetchClient } from "@/lib/api/client";
import { titleCase } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useCostCentres } from "@/lib/hooks/lookups";

export default function CostCentresPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const q = useCostCentres();
  const [adding, setAdding] = useState(false);
  const [v, setV] = useState({ code: "", name: "", kind: "cost_centre" });
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Operations" description="Departments, branches, vehicles or teams. Tag lines to them to see where money is made and spent."
        actions={can("operations.manage") && <Button onClick={() => setAdding(true)}><Plus /> New cost centre</Button>} />
      <OperationsNav />
      <p className="-mt-2 mb-4 text-sm"><Link className="font-semibold hover:underline" href={`/b/${businessID}/finance/reports/profitability?dimension=cost_centre`}>Profitability by cost centre</Link></p>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-40" /></div> : rows.length === 0 ? <Empty icon={Shapes} title="No cost centres" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH className="w-28">Code</TH><TH>Name</TH><TH>Kind</TH></TR></THead>
            <TBody>
              {rows.map((c) => (
                <TR key={c.id}>
                  <TD className="tabular text-muted-foreground">{c.code}</TD>
                  <TD><Link className="font-medium hover:underline" href={`/b/${businessID}/finance/transactions?cost_centre_id=${c.id}`}>{c.name}</Link>{!c.is_active && <Badge className="ml-2">archived</Badge>}</TD>
                  <TD className="text-muted-foreground">{titleCase(c.kind)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {adding && (
        <FormDialog title="New cost centre" success="Cost centre created" onClose={() => setAdding(false)}
          onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/cost-centres", { params: { path }, body: v })}>
          <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
            <Field label="Code" htmlFor="cc-code"><Input id="cc-code" required value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} /></Field>
            <Field label="Name" htmlFor="cc-name"><Input id="cc-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
          </div>
          <Field label="Kind" htmlFor="cc-kind">
            <Select id="cc-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
              {["cost_centre", "department", "branch", "location", "vehicle", "team"].map((k) => <option key={k} value={k}>{titleCase(k)}</option>)}
            </Select>
          </Field>
        </FormDialog>
      )}
    </>
  );
}
