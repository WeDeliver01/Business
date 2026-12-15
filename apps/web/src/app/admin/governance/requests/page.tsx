"use client";
import { Suspense, useState } from "react";
import { GovernanceNav } from "@/components/admin/funding";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["status"] as const;
const kinds: Record<string, string> = { access: "Access", correction: "Correction", objection: "Objection", deletion: "Deletion", withdrawal: "Withdrawal", complaint: "Complaint", other: "Other" };

export default function RequestsPage() {
  return <Suspense><Requests /></Suspense>;
}

function Requests() {
  const { values, set, query } = useFilters(keys);
  const q = $api.useQuery("get", "/api/v1/admin/governance/requests", { params: { query } });
  const [open, setOpen] = useState<Schemas["PrivacyRequest"] | null>(null);
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Privacy requests" description="Access, correction, objection, deletion and complaint requests. Each is due 30 days after it was received." />
      <GovernanceNav />
      <FilterBar active={!!values.status} onClear={() => set({ status: "" })}>
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })} options={[
          { value: "", label: "All" }, { value: "received", label: "Received" }, { value: "in_progress", label: "In progress" }, { value: "completed", label: "Completed" }, { value: "declined", label: "Declined" }]} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No requests" /> : (
          <Table>
            <THead><TR><TH>Reference</TH><TH>From</TH><TH>Kind</TH><TH>Status</TH><TH>Due</TH><TH /></TR></THead>
            <TBody>{rows.map((r) => (
              <TR key={r.id}>
                <TD className="font-mono">{r.reference}</TD>
                <TD>{r.user_name}<p className="text-xs text-muted-foreground">{r.user_email}{r.business_name ? `, ${r.business_name}` : ""}</p></TD>
                <TD>{kinds[r.kind] ?? r.kind}</TD>
                <TD><Badge tone={r.status === "completed" ? "good" : r.status === "declined" ? "neutral" : "accent"}>{r.status.replace("_", " ")}</Badge>{r.assigned_to && <p className="text-xs text-muted-foreground">{r.assigned_to}</p>}</TD>
                <TD>{r.overdue ? <Badge tone="critical">Overdue {date(r.due_at)}</Badge> : date(r.due_at)}</TD>
                <TD><Button size="sm" variant="ghost" onClick={() => setOpen(r)}>Open</Button></TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      {open && <RequestDialog r={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function RequestDialog({ r, onClose }: { r: Schemas["PrivacyRequest"]; onClose: () => void }) {
  const [status, setStatus] = useState(r.status);
  const [action, setAction] = useState(r.action_taken ?? "");
  return (
    <FormDialog wide title={`${kinds[r.kind] ?? r.kind} request ${r.reference}`} description={`From ${r.user_name}, received ${date(r.received_at)}`} success="Request updated" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/admin/governance/requests/{requestID}", { params: { path: { requestID: r.id } }, body: { status, action_taken: action || null, assign_to_me: !r.assigned_to } })}>
      <p className="whitespace-pre-wrap rounded-lg bg-muted/50 p-3 text-sm">{r.detail}</p>
      <Field label="Status" htmlFor="status"><Select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="received">Received</option><option value="in_progress">In progress</option><option value="completed">Completed</option><option value="declined">Declined</option></Select></Field>
      <Field label="What was done, or why it was declined (the person sees this)" htmlFor="action"><Textarea id="action" rows={4} value={action} onChange={(e) => setAction(e.target.value)} /></Field>
    </FormDialog>
  );
}
