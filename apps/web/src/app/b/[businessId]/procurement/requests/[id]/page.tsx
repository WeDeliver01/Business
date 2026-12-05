"use client";
import { ArrowLeft, Check, FilePlus2, Star, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { DocHeaderFacts } from "@/components/docs/doc-detail";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents, today } from "@/lib/format";
import { useBiz, useCan, useMe } from "@/lib/hooks/business";
import { useAccounts, useSuppliers, useTaxRates } from "@/lib/hooks/lookups";
import { cn } from "@/lib/utils";

export default function RequestPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const me = useMe().data;
  const p = { params: { path: { ...path, id } } };
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/purchase-requests/{id}", p);
  const cmp = $api.useQuery("get", "/api/v1/businesses/{businessID}/purchase-requests/{id}/quotes", p);
  const [dialog, setDialog] = useState<"approve" | "reject" | "quote" | "cancel" | { accept: Schemas["Quote"] } | null>(null);
  const r = q.data;
  if (q.error) return <ErrorNote error={q.error} />;
  if (!r) return <Skeleton className="h-96" />;
  const quotes = cmp.data?.quotes ?? [];
  const best = cmp.data?.recommended_quote_id;
  const b = `/b/${businessID}`;
  const open = r.status === "submitted" || r.status === "approved";
  const mine = me?.id === r.requested_by;

  return (
    <>
      <Link href={`${b}/procurement/requests`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Requests</Link>
      <PageHeader title={`Request ${r.number}`} description={r.justification ?? undefined}
        actions={
          <>
            <StatusBadge status={r.status} />
            {r.status === "submitted" && can("procurement.approve") && <>
              <Button variant="secondary" onClick={() => setDialog("reject")}><X /> Reject</Button>
              <Button onClick={() => setDialog("approve")}><Check /> Approve</Button>
            </>}
            {open && (mine || can("procurement.manage")) && <Button variant="ghost" onClick={() => setDialog("cancel")}>Cancel request</Button>}
          </>
        } />
      <div className="grid gap-6">
        <Card>
          <CardContent className="pt-6">
            <DocHeaderFacts facts={[
              ["Requested", `${date(r.created_at)} by ${r.requested_by_name}`], ["Needed by", r.needed_by ? date(r.needed_by) : "-"],
              ["Estimate", money(r.estimated_cents)], ["Decision", r.decided_at ? `${date(r.decided_at)} by ${r.decided_by_name ?? "-"}` : "Pending"],
            ]} />
            {r.decision_note && <p className="mt-4 rounded-lg bg-muted/70 px-4 py-3 text-sm"><span className="font-semibold">Approver&apos;s note:</span> {r.decision_note}</p>}
          </CardContent>
        </Card>
        <Card>
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Item</TH><TH numeric>Quantity</TH><TH numeric>Estimate each</TH><TH numeric>Estimate</TH></TR></THead>
            <TBody>
              {(r.lines ?? []).map((l) => (
                <TR key={l.id}>
                  <TD>{l.description}</TD>
                  <TD numeric>{Number(l.quantity)}</TD>
                  <TD numeric className="text-muted-foreground">{l.estimated_unit_cents === null ? "-" : money(l.estimated_unit_cents)}</TD>
                  <TD numeric>{l.estimated_unit_cents === null ? "-" : money(Math.round(Number(l.quantity) * l.estimated_unit_cents))}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Supplier quotes</CardTitle>
            {open && can("procurement.manage") && <Button size="sm" variant="secondary" onClick={() => setDialog("quote")}><FilePlus2 /> Add quote</Button>}
          </CardHeader>
          <CardContent>
            {quotes.length === 0 ? <p className="text-sm text-muted-foreground">No quotes captured. Add at least two to compare on cost, VAT, delivery and terms.</p> : (
              <>
                {cmp.data?.reason && <p className="mb-4 text-sm text-muted-foreground">{cmp.data.reason}{cmp.data.vat_recoverable ? " VAT is recoverable, so quotes are compared excluding VAT." : " VAT is not recoverable, so quotes are compared including VAT."}</p>}
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {quotes.map((qt) => (
                    <div key={qt.id} className={cn("rounded-xl border p-4", qt.id === best && "border-good-mark ring-1 ring-good-mark")}>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold">{qt.supplier_name}</p>
                          <p className="text-xs text-muted-foreground">{date(qt.quote_date)}{qt.quote_reference ? ` · ${qt.quote_reference}` : ""}{qt.valid_until ? ` · valid to ${date(qt.valid_until)}` : ""}</p>
                        </div>
                        {qt.id === best ? <Badge tone="good"><Star className="size-3" aria-hidden /> best value</Badge> : <StatusBadge status={qt.status} />}
                      </div>
                      <dl className="mt-3 grid gap-1 text-sm">
                        <div className="flex justify-between"><dt className="text-muted-foreground">Goods</dt><dd className="tabular">{money(qt.subtotal_cents)}</dd></div>
                        <div className="flex justify-between"><dt className="text-muted-foreground">Delivery</dt><dd className="tabular">{money(qt.delivery_fee_cents)}</dd></div>
                        <div className="flex justify-between"><dt className="text-muted-foreground">VAT</dt><dd className="tabular">{money(qt.tax_cents)}</dd></div>
                        <div className="flex justify-between border-t pt-1 font-semibold"><dt>Total</dt><dd className="tabular">{money(qt.total_cents)}</dd></div>
                        <div className="flex justify-between text-xs text-muted-foreground"><dt>Lead time · terms</dt><dd>{qt.lead_time_days ?? "-"} days · {qt.payment_terms_days ?? "-"} days</dd></div>
                      </dl>
                      {qt.purchase_order_id && <Link className="mt-3 inline-block text-sm font-semibold hover:underline" href={`${b}/procurement/orders/${qt.purchase_order_id}`}>View order</Link>}
                      {qt.status === "received" && r.status === "approved" && can("procurement.manage") && (
                        <div className="mt-3 flex gap-2">
                          <Button size="sm" onClick={() => setDialog({ accept: qt })}>Accept and order</Button>
                          <Button size="sm" variant="ghost" onClick={async () => { await fetchClient.POST("/api/v1/businesses/{businessID}/supplier-quotes/{id}/reject", { params: { path: { ...path, id: qt.id } } }); cmp.refetch(); }}>Decline</Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                {r.status === "submitted" && <p className="mt-4 text-xs text-muted-foreground">A quote can be accepted once the request is approved.</p>}
              </>
            )}
          </CardContent>
        </Card>
      </div>
      {(dialog === "approve" || dialog === "reject") && <DecisionDialog id={id} approve={dialog === "approve"} onClose={() => setDialog(null)} />}
      {dialog === "cancel" && (
        <FormDialog title={`Cancel ${r.number}`} submitLabel="Cancel request" success="Request cancelled" onClose={() => setDialog(null)}
          onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/purchase-requests/{id}/cancel", { params: { path: { ...path, id } } })}>
          <p className="text-sm text-muted-foreground">The request stays on record as cancelled.</p>
        </FormDialog>
      )}
      {dialog === "quote" && <QuoteDialog request={r} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && <AcceptDialog quote={dialog.accept} onClose={() => setDialog(null)} />}
    </>
  );
}

function DecisionDialog({ id, approve, onClose }: { id: string; approve: boolean; onClose: () => void }) {
  const { path } = useBiz();
  const [note, setNote] = useState("");
  return (
    <FormDialog title={approve ? "Approve this request" : "Reject this request"} submitLabel={approve ? "Approve" : "Reject"} success={approve ? "Approved" : "Rejected"} onClose={onClose}
      disabled={!approve && !note.trim()}
      onSubmit={() => fetchClient.POST(approve ? "/api/v1/businesses/{businessID}/purchase-requests/{id}/approve" : "/api/v1/businesses/{businessID}/purchase-requests/{id}/reject", { params: { path: { ...path, id } }, body: { note } })}>
      <Field label={approve ? "Note (optional)" : "Reason for the requester"} htmlFor="dec-note"><Textarea id="dec-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </FormDialog>
  );
}

function QuoteDialog({ request, onClose }: { request: Schemas["ProcurementRequest"]; onClose: () => void }) {
  const { path } = useBiz();
  const suppliers = (useSuppliers().data?.data ?? []).filter((s) => s.is_active);
  const rates = (useTaxRates().data?.data ?? []).filter((r) => r.is_active);
  const std = rates.find((r) => r.kind === "standard")?.id ?? "";
  const [v, setV] = useState({ supplier_id: "", quote_date: today(), quote_reference: "", valid_until: "", delivery: "0", lead: "", terms: "" });
  const [lines, setLines] = useState((request.lines ?? []).map((l) => ({ request_line_id: l.id, description: l.description, quantity: String(Number(l.quantity)), price: "", tax_rate_id: std })));
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const num = (s: string) => (s.trim() ? Number(s) : null);
  return (
    <FormDialog wide title="Capture a supplier quote" description="Enter prices excluding VAT, as quoted." submitLabel="Save quote" success="Quote saved" onClose={onClose}
      disabled={!v.supplier_id || lines.some((l) => parseCents(l.price) === null)}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/supplier-quotes", {
        params: { path },
        body: {
          supplier_id: v.supplier_id, purchase_request_id: request.id, quote_date: v.quote_date, quote_reference: orNull(v.quote_reference), valid_until: orNull(v.valid_until),
          delivery_fee_cents: parseCents(v.delivery) ?? 0, lead_time_days: num(v.lead), payment_terms_days: num(v.terms),
          lines: lines.map((l) => ({ request_line_id: l.request_line_id, description: l.description, quantity: l.quantity, unit_price_cents: parseCents(l.price) ?? 0, tax_rate_id: orNull(l.tax_rate_id) })),
        },
      })}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Supplier" htmlFor="qt-sup" className="sm:col-span-2"><Select id="qt-sup" required value={v.supplier_id} onChange={(e) => setV({ ...v, supplier_id: e.target.value })}><option value="">Choose</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Their reference" htmlFor="qt-ref"><Input id="qt-ref" value={v.quote_reference} onChange={(e) => setV({ ...v, quote_reference: e.target.value })} /></Field>
        <Field label="Quote date" htmlFor="qt-date"><Input id="qt-date" type="date" value={v.quote_date} onChange={(e) => setV({ ...v, quote_date: e.target.value })} /></Field>
        <Field label="Valid until" htmlFor="qt-valid"><Input id="qt-valid" type="date" value={v.valid_until} onChange={(e) => setV({ ...v, valid_until: e.target.value })} /></Field>
        <Field label="Delivery fee" htmlFor="qt-del"><Input id="qt-del" inputMode="decimal" value={v.delivery} onChange={(e) => setV({ ...v, delivery: e.target.value })} /></Field>
        <Field label="Lead time (days)" htmlFor="qt-lead"><Input id="qt-lead" inputMode="numeric" value={v.lead} onChange={(e) => setV({ ...v, lead: e.target.value })} /></Field>
        <Field label="Payment terms (days)" htmlFor="qt-terms"><Input id="qt-terms" inputMode="numeric" value={v.terms} onChange={(e) => setV({ ...v, terms: e.target.value })} /></Field>
      </div>
      <div className="grid gap-2">
        {lines.map((l, i) => (
          <div key={l.request_line_id} className="grid grid-cols-[1fr_5rem_8rem_9rem] items-center gap-2">
            <span className="truncate text-sm">{l.description}</span>
            <Input aria-label={`${l.description} quantity`} inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />
            <Input aria-label={`${l.description} unit price`} inputMode="decimal" className="tabular text-right" placeholder="Unit price" value={l.price} onChange={(e) => set(i, { price: e.target.value })} />
            <Select aria-label={`${l.description} VAT`} value={l.tax_rate_id} onChange={(e) => set(i, { tax_rate_id: e.target.value })}>{rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>
          </div>
        ))}
      </div>
    </FormDialog>
  );
}

function AcceptDialog({ quote, onClose }: { quote: Schemas["Quote"]; onClose: () => void }) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const accounts = (useAccounts().data?.data ?? []).filter((a) => a.is_active && (a.type === "expense" || a.subtype === "inventory" || a.subtype === "fixed_asset"));
  const [v, setV] = useState({ account_id: "", order_date: today(), expected_date: "" });
  return (
    <FormDialog title={`Order from ${quote.supplier_name}`} description="Creates a purchase order from this quote. Other quotes on the request are declined." submitLabel="Create order" success="Order created" onClose={onClose}
      onSubmit={async () => {
        const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/supplier-quotes/{id}/accept", { params: { path: { ...path, id: quote.id } }, body: { account_id: orNull(v.account_id), order_date: v.order_date, expected_date: orNull(v.expected_date) } });
        if (data) router.push(`/b/${businessID}/procurement/orders/${data.id}`);
      }}>
      <Field label="Expense account" htmlFor="ac-acc" hint="Where the goods are charged when billed"><Select id="ac-acc" value={v.account_id} onChange={(e) => setV({ ...v, account_id: e.target.value })}><option value="">Cost of sales (default)</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Order date" htmlFor="ac-od"><Input id="ac-od" type="date" value={v.order_date} onChange={(e) => setV({ ...v, order_date: e.target.value })} /></Field>
        <Field label="Expected delivery" htmlFor="ac-ed"><Input id="ac-ed" type="date" value={v.expected_date} onChange={(e) => setV({ ...v, expected_date: e.target.value })} /></Field>
      </div>
    </FormDialog>
  );
}
