"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Building2, Clock, FileText, HandCoins, Lock, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { FormDialog } from "@/components/forms/form-dialog";
import { categoryLabels, fundingTypeLabels, interestTone, purposeLabels, timeframeLabels } from "@/components/funding/labels";
import { AcknowledgeDialog } from "@/components/privacy/policy-banner";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan, useMe } from "@/lib/hooks/business";

type Interest = Schemas["Interest"];

export default function FundingPage() {
  const { path, businessID } = useBiz();
  const can = useCan();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/funding", { params: { path } });
  const o = q.data;
  const manage = can("funding.manage");
  const open = o?.interest && !["closed", "withdrawn"].includes(o.interest.status) ? o.interest : null;
  return (
    <>
      <PageHeader eyebrow="Funding" title={<span className="inline-flex flex-wrap items-center gap-3">Funding Opportunities {o?.stage === "coming_soon" && <Badge tone="accent">Coming soon</Badge>}</span>}
        description="We are working with participating financial institutions to help businesses find suitable funding. Register your interest and our funding team will follow up." />
      {q.error ? <ErrorNote error={q.error} /> : !o ? <Skeleton className="h-96" /> : (
        <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
          <div className="grid content-start gap-6">
            {open ? <InterestCard interest={open} businessId={businessID} manage={manage} /> : (
              o.interest_open ? (
                manage ? <InterestForm overview={o} businessId={businessID} /> : (
                  <Card><Empty icon={Lock} title="Ask an owner or administrator" body="Registering funding interest needs the Manage funding permission." /></Card>
                )
              ) : (
                <Card>
                  <Empty icon={Clock} title="Registration of interest opens soon" body={o.interest_closed_note || "The funding services disclosure is being finalised."} />
                </Card>
              )
            )}
            {o.stage === "available" && <Opportunities items={o.opportunities ?? []} />}
            {o.sharing_available && <Authorisations businessId={businessID} manage={manage} />}
            {o.interest && !open && <PastInterest interest={o.interest} />}
          </div>
          <aside className="grid content-start gap-4">
            <Card>
              <CardHeader><div><CardTitle>What this is, and is not</CardTitle></div></CardHeader>
              <CardContent className="grid gap-3 text-sm text-muted-foreground">
                <p>Registering interest is not a loan application or a credit assessment, and it does not guarantee funding.</p>
                <p>Nothing about your business is sent to a bank, lender or funder. Sharing would need a separate authorisation naming the recipient, the information and the purpose, which you can withdraw.</p>
                <p><Link className="font-semibold text-foreground underline-offset-4 hover:underline" href="/legal/financial_intelligence_disclosure" target="_blank">Read the disclosure</Link>{o.disclosure && <> (version {o.disclosure.version})</>}</p>
              </CardContent>
            </Card>
            {can("intelligence.view") && (
              <Card>
                <CardHeader><div><CardTitle>Prepare your records</CardTitle><CardDescription>Funders ask for complete, reconciled records. See what is ready and what is missing.</CardDescription></div></CardHeader>
                <CardContent><Button asChild variant="secondary"><Link href={`/b/${businessID}/finance/profile`}>Open the financial profile</Link></Button></CardContent>
              </Card>
            )}
          </aside>
        </div>
      )}
    </>
  );
}

function InterestForm({ overview, businessId }: { overview: Schemas["FundingOverview"]; businessId: string }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const opts = overview.options;
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [f, setF] = useState({
    amount: "", funding_type: "", funding_purpose: "", desired_timeframe: "", preferred_term_months: "", additional_information: "",
    contact_name: me?.full_name ?? "", contact_email: me?.email ?? "", contact_phone: "",
    consent_to_keep: false, allow_review: false, funding_updates: overview.funding_updates === "granted",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseCents(f.amount);
    if (cents === null || cents <= 0) {
      setFields({ requested_amount_cents: "enter the amount you need, in rand" });
      return;
    }
    setBusy(true);
    setFields({});
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/funding/interests", { params: { path: { businessID: businessId } }, body: {
        requested_amount_cents: cents, funding_type: f.funding_type, funding_purpose: f.funding_purpose, desired_timeframe: f.desired_timeframe,
        preferred_term_months: f.preferred_term_months ? Number(f.preferred_term_months) : null, additional_information: f.additional_information,
        contact_name: f.contact_name, contact_email: f.contact_email, contact_phone: f.contact_phone, consent_to_keep: f.consent_to_keep,
        allow_review: f.allow_review, funding_updates: f.funding_updates, disclosure_document_id: overview.disclosure?.id ?? null,
      } });
      toast.success("Interest registered. We have emailed a confirmation.");
      await qc.invalidateQueries();
    } catch (err) {
      const fl = (err as { fields?: Record<string, string> }).fields;
      if (fl && Object.keys(fl).length) setFields(fl);
      else applyApiError(err);
    } finally {
      setBusy(false);
    }
  }
  const err = (k: string) => fields[k];
  return (
    <Card>
      <CardHeader><div><CardTitle>Register your interest</CardTitle><CardDescription>Tell us what you need. It takes about two minutes.</CardDescription></div></CardHeader>
      <CardContent>
        {!overview.disclosure_acknowledged && (
          <div role="status" className="mb-5 rounded-lg bg-warning-wash/60 p-4 text-sm">
            <p>The Financial Intelligence and Funding Services Disclosure has changed. Please acknowledge the current version before registering interest.</p>
            <Button className="mt-3" size="sm" onClick={() => setAck(true)}>Review the disclosure</Button>
          </div>
        )}
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Amount needed (R)" htmlFor="amount" error={err("requested_amount_cents")}>
              <Input id="amount" inputMode="decimal" value={f.amount} onChange={set("amount")} placeholder="250 000" />
            </Field>
            <Field label="Type of funding" htmlFor="funding_type" error={err("funding_type")}>
              <Select id="funding_type" value={f.funding_type} onChange={set("funding_type")}>
                <option value="">Choose</option>
                {(opts.funding_types ?? []).map((t) => <option key={t} value={t}>{fundingTypeLabels[t] ?? t}</option>)}
              </Select>
            </Field>
            <Field label="What it is for" htmlFor="funding_purpose" error={err("funding_purpose")}>
              <Select id="funding_purpose" value={f.funding_purpose} onChange={set("funding_purpose")}>
                <option value="">Choose</option>
                {(opts.purposes ?? []).map((t) => <option key={t} value={t}>{purposeLabels[t] ?? t}</option>)}
              </Select>
            </Field>
            <Field label="When you need it" htmlFor="desired_timeframe" error={err("desired_timeframe")}>
              <Select id="desired_timeframe" value={f.desired_timeframe} onChange={set("desired_timeframe")}>
                <option value="">Choose</option>
                {(opts.timeframes ?? []).map((t) => <option key={t} value={t}>{timeframeLabels[t] ?? t}</option>)}
              </Select>
            </Field>
            <Field label="Preferred term in months (optional)" htmlFor="term" error={err("preferred_term_months")}>
              <Input id="term" inputMode="numeric" value={f.preferred_term_months} onChange={set("preferred_term_months")} />
            </Field>
          </div>
          <Field label="Anything else we should know (optional)" htmlFor="info" error={err("additional_information")}>
            <Textarea id="info" rows={3} value={f.additional_information} onChange={set("additional_information")} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Contact person" htmlFor="contact_name" error={err("contact_name")}><Input id="contact_name" value={f.contact_name} onChange={set("contact_name")} autoComplete="name" /></Field>
            <Field label="Email" htmlFor="contact_email" error={err("contact_email")}><Input id="contact_email" type="email" value={f.contact_email} onChange={set("contact_email")} autoComplete="email" /></Field>
            <Field label="Phone (optional)" htmlFor="contact_phone" error={err("contact_phone")}><Input id="contact_phone" type="tel" value={f.contact_phone} onChange={set("contact_phone")} autoComplete="tel" /></Field>
          </div>
          <fieldset className="grid gap-3 rounded-lg border p-4">
            <legend className="px-1 text-sm font-semibold">Your permissions</legend>
            <Tick id="consent_to_keep" checked={f.consent_to_keep} onChange={set("consent_to_keep")} error={err("consent_to_keep")}>
              <span className="font-medium text-foreground">Required.</span> I allow Mind your Business to keep this information and contact me about funding. This is not an application, and nothing is sent to a funder.
            </Tick>
            <Tick id="allow_review" checked={f.allow_review} onChange={set("allow_review")}>
              <span className="font-medium text-foreground">Optional.</span> Let the Mind your Business funding team read a financial health summary taken now, to suggest suitable options. It stays inside Mind your Business, and withdrawing this deletes the summary.
            </Tick>
            <Tick id="funding_updates" checked={f.funding_updates} onChange={set("funding_updates")}>
              <span className="font-medium text-foreground">Optional.</span> Email me when funding opportunities that match become available.
            </Tick>
          </fieldset>
          <div className="flex justify-end"><Button type="submit" loading={busy}><HandCoins /> Register interest</Button></div>
        </form>
      </CardContent>
      {ack && <AcknowledgeDialog onClose={() => setAck(false)} />}
    </Card>
  );
}

function Tick({ id, error, children, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="flex items-start gap-3 text-sm leading-snug text-m3-secondary">
        <input id={id} type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--color-primary)]" aria-invalid={!!error} {...props} />
        <span>{children}</span>
      </label>
      {error && <p role="alert" className="mt-1 pl-7 text-xs text-destructive">{error}</p>}
    </div>
  );
}

function InterestCard({ interest: i, businessId, manage }: { interest: Interest; businessId: string; manage: boolean }) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<"edit" | "withdraw" | null>(null);
  const [busy, setBusy] = useState(false);
  const p = { path: { businessID: businessId, interestID: i.id } };
  async function review(allow: boolean) {
    setBusy(true);
    try {
      await fetchClient.PUT("/api/v1/businesses/{businessID}/funding/interests/{interestID}/review", { params: p, body: { allow } });
      toast.success(allow ? "Permission given. A summary was taken now." : "Permission withdrawn. The summary was deleted.");
      await qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex flex-wrap items-center gap-2">Your funding interest <Badge tone={interestTone[i.status] ?? "neutral"}>{i.status_label}</Badge></CardTitle>
          <CardDescription>Reference <span className="font-mono">{i.reference}</span>, registered {date(i.created_at)} by {i.submitted_by}</CardDescription>
        </div>
        {manage && i.editable && <Button variant="secondary" onClick={() => setDialog("edit")}>Update details</Button>}
      </CardHeader>
      <CardContent className="grid gap-6">
        <dl className="grid gap-4 sm:grid-cols-3">
          <Fact label="Amount">{money(i.requested_amount_cents, { whole: true })}</Fact>
          <Fact label="Type">{fundingTypeLabels[i.funding_type] ?? i.funding_type}</Fact>
          <Fact label="For">{purposeLabels[i.funding_purpose] ?? i.funding_purpose}</Fact>
          <Fact label="When">{timeframeLabels[i.desired_timeframe] ?? i.desired_timeframe}</Fact>
          <Fact label="Term">{i.preferred_term_months ? `${i.preferred_term_months} months` : "Not given"}</Fact>
          <Fact label="Contact">{i.contact_name}<br /><span className="text-muted-foreground">{i.contact_email}</span></Fact>
        </dl>
        <div className="rounded-lg border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-2 font-semibold"><ShieldCheck className="size-4" aria-hidden /> Funding team review</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {i.review_permission ? `The funding team may read a financial summary taken ${date(i.summary_taken_at)}.` : "The funding team sees only what you registered above, not your figures."}
              </p>
            </div>
            {manage && <Button size="sm" variant={i.review_permission ? "secondary" : "primary"} loading={busy} onClick={() => review(!i.review_permission)}>
              {i.review_permission ? "Withdraw permission" : "Allow review"}
            </Button>}
          </div>
        </div>
        <section>
          <h3 className="text-sm font-semibold">History</h3>
          <ol className="mt-3 grid gap-3 border-l pl-4">
            {(i.events ?? []).slice().reverse().map((e, n) => (
              <li key={n} className="text-sm">
                <p><span className="font-medium">{e.status_label}</span> <span className="text-muted-foreground">· {date(e.created_at)}{e.actor_name ? ` · ${e.actor_name}` : ""}</span></p>
                {e.note && <p className="mt-0.5 text-muted-foreground">{e.note}</p>}
              </li>
            ))}
          </ol>
        </section>
        {manage && <div><Button variant="ghost" onClick={() => setDialog("withdraw")}>Withdraw this interest</Button></div>}
      </CardContent>
      {dialog === "edit" && <EditDialog i={i} businessId={businessId} onClose={() => setDialog(null)} />}
      {dialog === "withdraw" && (
        <FormDialog title="Withdraw your funding interest?" description="The funding team stops work on it, and any financial summary is deleted. You can register again later."
          submitLabel="Withdraw" success="Interest withdrawn" onClose={() => setDialog(null)}
          onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/funding/interests/{interestID}/withdraw", { params: p })}>
          <span />
        </FormDialog>
      )}
    </Card>
  );
}

function EditDialog({ i, businessId, onClose }: { i: Interest; businessId: string; onClose: () => void }) {
  const [f, setF] = useState({ amount: String(i.requested_amount_cents / 100), term: i.preferred_term_months ? String(i.preferred_term_months) : "",
    info: i.additional_information ?? "", timeframe: i.desired_timeframe, name: i.contact_name, email: i.contact_email, phone: i.contact_phone ?? "" });
  return (
    <FormDialog title="Update your funding interest" success="Details updated" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/businesses/{businessID}/funding/interests/{interestID}", { params: { path: { businessID: businessId, interestID: i.id } }, body: {
        requested_amount_cents: parseCents(f.amount) ?? 0, funding_type: i.funding_type, funding_purpose: i.funding_purpose, desired_timeframe: f.timeframe,
        preferred_term_months: f.term ? Number(f.term) : null, additional_information: f.info, contact_name: f.name, contact_email: f.email, contact_phone: f.phone } })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Amount (R)" htmlFor="e-amount"><Input id="e-amount" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Term in months" htmlFor="e-term"><Input id="e-term" inputMode="numeric" value={f.term} onChange={(e) => setF({ ...f, term: e.target.value })} /></Field>
        <Field label="When" htmlFor="e-when"><Select id="e-when" value={f.timeframe} onChange={(e) => setF({ ...f, timeframe: e.target.value })}>
          {Object.entries(timeframeLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Contact person" htmlFor="e-name"><Input id="e-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email" htmlFor="e-email"><Input id="e-email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Phone" htmlFor="e-phone"><Input id="e-phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      </div>
      <Field label="Anything else" htmlFor="e-info"><Textarea id="e-info" rows={3} value={f.info} onChange={(e) => setF({ ...f, info: e.target.value })} /></Field>
    </FormDialog>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="label-caps text-[11px] text-muted-foreground">{label}</dt><dd className="mt-1 text-sm font-medium">{children}</dd></div>;
}

function PastInterest({ interest: i }: { interest: Interest }) {
  return (
    <Card>
      <CardHeader><div><CardTitle className="flex items-center gap-2">Previous interest <Badge>{i.status_label}</Badge></CardTitle>
        <CardDescription><span className="font-mono">{i.reference}</span>, {money(i.requested_amount_cents, { whole: true })} for {(purposeLabels[i.funding_purpose] ?? i.funding_purpose).toLowerCase()}, registered {date(i.created_at)}</CardDescription></div></CardHeader>
    </Card>
  );
}

function Opportunities({ items }: { items: Schemas["Opportunity"][] }) {
  return (
    <Card>
      <CardHeader><div><CardTitle>Available opportunities</CardTitle><CardDescription>From providers whose regulatory status we have checked. Each funder decides on its own terms.</CardDescription></div></CardHeader>
      <CardContent>
        {items.length === 0 ? <Empty icon={Building2} title="No opportunities yet" body="We will list them here as participating institutions join." /> : (
          <ul className="grid gap-4">
            {items.map((o) => (
              <li key={o.id} className="rounded-lg border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{o.title}</p>
                  <Badge>{fundingTypeLabels[o.funding_type] ?? o.funding_type}</Badge>
                </div>
                <p className="mt-0.5 text-sm text-muted-foreground">{o.provider_name}</p>
                <p className="mt-2 text-sm">{o.description}</p>
                <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
                  {(o.min_amount_cents || o.max_amount_cents) && <Fact label="Amount">{o.min_amount_cents ? money(o.min_amount_cents, { whole: true }) : "Any"} to {o.max_amount_cents ? money(o.max_amount_cents, { whole: true }) : "any"}</Fact>}
                  {o.interest_rate_info && <Fact label="Interest">{o.interest_rate_info}</Fact>}
                  {o.fees_info && <Fact label="Fees">{o.fees_info}</Fact>}
                </dl>
                {o.application_url && <Button asChild size="sm" variant="secondary" className="mt-3"><a href={o.application_url} target="_blank" rel="noopener noreferrer">Visit the provider</a></Button>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function Authorisations({ businessId, manage }: { businessId: string; manage: boolean }) {
  const path = { businessID: businessId };
  const list = $api.useQuery("get", "/api/v1/businesses/{businessID}/funding/authorisations", { params: { path } });
  const logs = $api.useQuery("get", "/api/v1/businesses/{businessID}/funding/disclosures", { params: { path } });
  const [dialog, setDialog] = useState(false);
  const qc = useQueryClient();
  async function withdraw(id: string) {
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/funding/authorisations/{authorisationID}/withdraw", { params: { path: { businessID: businessId, authorisationID: id } } });
      toast.success("Authorisation withdrawn");
      await qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>Sharing with funders</CardTitle><CardDescription>Each authorisation names one funder, the information and an end date. Withdraw it at any time.</CardDescription></div>
        {manage && <Button variant="secondary" onClick={() => setDialog(true)}><FileText /> Authorise sharing</Button>}
      </CardHeader>
      <CardContent className="grid gap-4">
        {(list.data?.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No authorisations.</p> : (
          <ul className="divide-y">
            {(list.data?.data ?? []).map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-medium">{a.recipient_name} <Badge tone={a.state === "active" ? "good" : "neutral"}>{a.state}</Badge></p>
                  <p className="mt-0.5 text-sm text-muted-foreground">{(a.data_categories ?? []).map((c) => categoryLabels[c] ?? c).join(", ")}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">Given {date(a.authorised_at)} by {a.authorised_by}, ends {date(a.expires_at)} · shared {a.disclosures} {a.disclosures === 1 ? "time" : "times"}</p>
                </div>
                {manage && a.state === "active" && <Button size="sm" variant="secondary" onClick={() => withdraw(a.id)}>Withdraw</Button>}
              </li>
            ))}
          </ul>
        )}
        {(logs.data?.data ?? []).length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">Disclosure log</summary>
            <ul className="mt-2 grid gap-1 text-muted-foreground">
              {(logs.data?.data ?? []).map((l) => <li key={l.id}>{date(l.disclosed_at)}: {l.outcome} to {l.recipient_name ?? "unknown"}{l.reason ? ` (${l.reason})` : ""}</li>)}
            </ul>
          </details>
        )}
      </CardContent>
      {dialog && <AuthoriseDialog businessId={businessId} onClose={() => setDialog(false)} />}
    </Card>
  );
}

function AuthoriseDialog({ businessId, onClose }: { businessId: string; onClose: () => void }) {
  const path = { businessID: businessId };
  const recipients = $api.useQuery("get", "/api/v1/businesses/{businessID}/funding/recipients", { params: { path } });
  const notice = $api.useQuery("get", "/api/v1/legal/{documentType}", { params: { path: { documentType: "funding_application_authorisation" } } });
  const [recipient, setRecipient] = useState("");
  const [cats, setCats] = useState<string[]>([]);
  const [days, setDays] = useState("30");
  const [confirm, setConfirm] = useState(false);
  return (
    <FormDialog wide title="Authorise sharing with a funder" description="Choose exactly what to share, with whom, and for how long." submitLabel="Authorise" success="Authorisation recorded" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/funding/authorisations", { params: { path }, body: {
        recipient_id: recipient, data_categories: cats, expires_in_days: Number(days), notice_document_id: notice.data?.id ?? "", confirm } })}>
      <Field label="Funder" htmlFor="recipient">
        <Select id="recipient" value={recipient} onChange={(e) => setRecipient(e.target.value)}>
          <option value="">Choose</option>
          {(recipients.data?.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}{r.regulatory_status ? ` (${r.regulatory_status})` : ""}</option>)}
        </Select>
      </Field>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Information to share</legend>
        {Object.entries(categoryLabels).map(([k, v]) => (
          <label key={k} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={cats.includes(k)} onChange={(e) => setCats(e.target.checked ? [...cats, k] : cats.filter((c) => c !== k))} /> {v}
          </label>
        ))}
      </fieldset>
      <Field label="Valid for (days, up to 90)" htmlFor="days"><Input id="days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} /></Field>
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-primary)]" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
        <span>I have read the <Link className="font-semibold underline" href="/legal/funding_application_authorisation" target="_blank">Funding Application Authorisation</Link>{notice.data && <> (version {notice.data.version})</>} and authorise sharing the information above with this funder, for a funding assessment, until the end date.</span>
      </label>
    </FormDialog>
  );
}
