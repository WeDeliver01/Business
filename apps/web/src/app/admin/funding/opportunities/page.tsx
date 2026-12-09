"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FundingAdminNav, opportunityStatusLabels } from "@/components/admin/funding";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { fundingTypeLabels } from "@/components/funding/labels";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents } from "@/lib/format";
import { applyApiError } from "@/lib/forms";

type Opportunity = Schemas["Opportunity"];

export default function OpportunitiesPage() {
  const q = $api.useQuery("get", "/api/v1/admin/funding/opportunities");
  const [dialog, setDialog] = useState<{ o?: Opportunity; status?: boolean } | null>(null);
  const rows = q.data?.data ?? [];
  async function notify(o: Opportunity) {
    try {
      const { data } = await fetchClient.POST("/api/v1/admin/funding/opportunities/{opportunityID}/notify", { params: { path: { opportunityID: o.id } } });
      toast.success(`Emailed ${data?.sent ?? 0} businesses that asked for funding updates`);
    } catch (err) {
      applyApiError(err);
    }
  }
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Funding opportunities"
        description="Products from providers. Only published opportunities from verified, active providers are shown to businesses, and only once the funding marketplace is switched on."
        actions={<Button onClick={() => setDialog({})}><Plus /> Add opportunity</Button>} />
      <FundingAdminNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No opportunities yet" /> : (
          <Table>
            <THead><TR><TH>Opportunity</TH><TH>Provider</TH><TH>Amount</TH><TH>Dates</TH><TH>Status</TH><TH /></TR></THead>
            <TBody>{rows.map((o) => (
              <TR key={o.id}>
                <TD><p className="font-medium">{o.title}</p><p className="text-xs text-muted-foreground">{fundingTypeLabels[o.funding_type] ?? o.funding_type}</p></TD>
                <TD>{o.provider_name ?? <span className="text-muted-foreground">None</span>}</TD>
                <TD>{o.min_amount_cents ? money(o.min_amount_cents, { whole: true }) : "Any"} to {o.max_amount_cents ? money(o.max_amount_cents, { whole: true }) : "any"}</TD>
                <TD>{o.start_date ? date(o.start_date) : "Open"} to {o.end_date ? date(o.end_date) : "open"}</TD>
                <TD><Badge tone={o.status === "published" ? "good" : o.status === "withdrawn" || o.status === "expired" ? "neutral" : "accent"}>{opportunityStatusLabels[o.status] ?? o.status}</Badge></TD>
                <TD><div className="flex flex-wrap justify-end gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ o })}>Edit</Button>
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ o, status: true })}>Status</Button>
                  {o.status === "published" && <Button size="sm" variant="ghost" onClick={() => notify(o)}>Email opt-ins</Button>}
                </div></TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      {dialog && !dialog.status && <EditOpportunity o={dialog.o} onClose={() => setDialog(null)} />}
      {dialog?.status && dialog.o && <StatusDialog o={dialog.o} onClose={() => setDialog(null)} />}
    </>
  );
}

function EditOpportunity({ o, onClose }: { o?: Opportunity; onClose: () => void }) {
  const providers = $api.useQuery("get", "/api/v1/admin/funding/providers");
  const [f, setF] = useState({
    title: o?.title ?? "", description: o?.description ?? "", funding_type: o?.funding_type ?? "", provider_id: o?.provider_id ?? "",
    min: o?.min_amount_cents ? String(o.min_amount_cents / 100) : "", max: o?.max_amount_cents ? String(o.max_amount_cents / 100) : "",
    interest_rate_info: o?.interest_rate_info ?? "", repayment_info: o?.repayment_info ?? "", fees_info: o?.fees_info ?? "",
    eligibility: Array.isArray(o?.eligibility) ? (o.eligibility as string[]).join("\n") : "",
    application_url: o?.application_url ?? "", start_date: o?.start_date ?? "", end_date: o?.end_date ?? "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const body = {
    title: f.title, description: f.description, funding_type: f.funding_type, provider_id: orNull(f.provider_id),
    min_amount_cents: f.min ? parseCents(f.min) : null, max_amount_cents: f.max ? parseCents(f.max) : null,
    interest_rate_info: f.interest_rate_info, repayment_info: f.repayment_info, fees_info: f.fees_info,
    eligibility: f.eligibility.split("\n").map((s) => s.trim()).filter(Boolean), application_method: "external_link",
    application_url: f.application_url, start_date: orNull(f.start_date), end_date: orNull(f.end_date),
  };
  return (
    <FormDialog wide title={o ? "Edit opportunity" : "Add opportunity"} success="Opportunity saved" onClose={onClose}
      onSubmit={() => o ? fetchClient.PATCH("/api/v1/admin/funding/opportunities/{opportunityID}", { params: { path: { opportunityID: o.id } }, body })
        : fetchClient.POST("/api/v1/admin/funding/opportunities", { body })}>
      <Field label="Title" htmlFor="title"><Input id="title" value={f.title} onChange={set("title")} /></Field>
      <Field label="Description" htmlFor="desc"><Textarea id="desc" rows={3} value={f.description} onChange={set("description")} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type" htmlFor="type"><Select id="type" value={f.funding_type} onChange={set("funding_type")}>
          <option value="">Choose</option>{Object.entries(fundingTypeLabels).filter(([k]) => k !== "not_sure").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Provider" htmlFor="prov"><Select id="prov" value={f.provider_id} onChange={set("provider_id")}>
          <option value="">None yet</option>{(providers.data?.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.verification_status})</option>)}</Select></Field>
        <Field label="Minimum amount (R)" htmlFor="min"><Input id="min" inputMode="decimal" value={f.min} onChange={set("min")} /></Field>
        <Field label="Maximum amount (R)" htmlFor="max"><Input id="max" inputMode="decimal" value={f.max} onChange={set("max")} /></Field>
        <Field label="Interest rate" htmlFor="rate"><Input id="rate" value={f.interest_rate_info} onChange={set("interest_rate_info")} /></Field>
        <Field label="Repayment" htmlFor="rep"><Input id="rep" value={f.repayment_info} onChange={set("repayment_info")} /></Field>
        <Field label="Fees" htmlFor="fees"><Input id="fees" value={f.fees_info} onChange={set("fees_info")} /></Field>
        <Field label="Application link" htmlFor="url"><Input id="url" value={f.application_url} onChange={set("application_url")} placeholder="https://" /></Field>
        <Field label="Start date" htmlFor="start"><Input id="start" type="date" value={f.start_date} onChange={set("start_date")} /></Field>
        <Field label="End date" htmlFor="end"><Input id="end" type="date" value={f.end_date} onChange={set("end_date")} /></Field>
      </div>
      <Field label="Eligibility, one per line" htmlFor="elig"><Textarea id="elig" rows={3} value={f.eligibility} onChange={set("eligibility")} /></Field>
    </FormDialog>
  );
}

function StatusDialog({ o, onClose }: { o: Opportunity; onClose: () => void }) {
  const [status, setStatus] = useState(o.status);
  return (
    <FormDialog title="Change status" description="Publishing needs a verified, active provider." success="Status changed" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/admin/funding/opportunities/{opportunityID}/status", { params: { path: { opportunityID: o.id } }, body: { status } })}>
      <Field label="Status" htmlFor="status"><Select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
        {Object.entries(opportunityStatusLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
    </FormDialog>
  );
}
