"use client";
import { ArrowLeft, Ban, Check, FileInput, PackageCheck, Send, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { DocHeaderFacts } from "@/components/docs/doc-detail";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useQueryClient } from "@tanstack/react-query";

type Order = Schemas["Order"];
type Dialog = "reject" | "cancel" | "receive" | "bill" | null;

const qty = (s: string) => Number(s);
const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, ""));

export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const router = useRouter();
  const qc = useQueryClient();
  const p = { params: { path: { ...path, id } } };
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/purchase-orders/{id}", p);
  const receipts = $api.useQuery("get", "/api/v1/businesses/{businessID}/goods-receipts", { params: { path, query: { purchase_order_id: id } } });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const o = q.data;
  if (q.error) return <ErrorNote error={q.error} />;
  if (!o) return <Skeleton className="h-96" />;
  const b = `/b/${businessID}`;
  const manage = can("procurement.manage");
  const open = ["approved", "partially_received", "received"].includes(o.status);

  async function act(fn: () => Promise<unknown>, msg: string, after?: () => void) {
    setBusy(true);
    try {
      await fn();
      toast.success(msg);
      qc.invalidateQueries();
      after?.();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }
  const post = (action: "submit" | "approve" | "close") => () => fetchClient.POST(`/api/v1/businesses/{businessID}/purchase-orders/{id}/${action}`, p);

  return (
    <>
      <Link href={`${b}/procurement/orders`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Orders</Link>
      <PageHeader title={`Order ${o.number}`} description={o.supplier_name}
        actions={
          <>
            <StatusBadge status={o.status} />
            {o.status === "draft" && manage && <>
              <Button variant="ghost" disabled={busy} onClick={() => act(() => fetchClient.DELETE("/api/v1/businesses/{businessID}/purchase-orders/{id}", p), "Draft deleted", () => router.push(`${b}/procurement/orders`))}><Trash2 /> Delete</Button>
              <Button loading={busy} onClick={() => act(post("submit"), o.total_cents > o.approval_threshold_cents ? "Sent for approval" : "Approved")}><Send /> Submit</Button>
            </>}
            {o.status === "pending_approval" && can("procurement.approve") && <>
              <Button variant="secondary" onClick={() => setDialog("reject")}><X /> Send back</Button>
              <Button loading={busy} onClick={() => act(post("approve"), "Order approved")}><Check /> Approve</Button>
            </>}
            {open && manage && o.status !== "received" && <Button variant="secondary" onClick={() => setDialog("receive")}><PackageCheck /> Receive goods</Button>}
            {open && can("purchases.manage") && <Button onClick={() => setDialog("bill")}><FileInput /> Record supplier bill</Button>}
            {open && manage && <Button variant="ghost" disabled={busy} onClick={() => act(post("close"), "Order closed")}>Close</Button>}
            {["draft", "pending_approval", "approved"].includes(o.status) && manage && <Button variant="ghost" onClick={() => setDialog("cancel")}><Ban /> Cancel</Button>}
          </>
        } />
      <div className="grid gap-6">
        {o.rejected_reason && o.status === "draft" && <p className="rounded-xl bg-warning-wash/60 px-4 py-3 text-sm"><span className="font-semibold">Sent back:</span> {o.rejected_reason}</p>}
        <Card>
          <CardContent className="pt-6">
            <DocHeaderFacts facts={[
              ["Ordered", date(o.order_date)], ["Expected", o.expected_date ? date(o.expected_date) : "-"],
              ["Raised by", o.created_by_name],
              ["Approval", o.approved_at ? `${date(o.approved_at)}${o.approved_by_name ? ` by ${o.approved_by_name}` : " (under threshold)"}` : o.total_cents > o.approval_threshold_cents ? `Needed above ${money(o.approval_threshold_cents, { whole: true })}` : "Not needed"],
            ]} />
            {o.purchase_request_id && <Link className="mt-4 inline-block text-sm font-semibold hover:underline" href={`${b}/procurement/requests/${o.purchase_request_id}`}>From a purchase request</Link>}
          </CardContent>
        </Card>
        <Card>
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Item</TH><TH numeric>Ordered</TH><TH numeric>Received</TH><TH numeric>Billed</TH><TH numeric>Unit price</TH><TH numeric>VAT</TH><TH numeric>Total</TH></TR></THead>
            <TBody>
              {(o.lines ?? []).map((l) => (
                <TR key={l.id}>
                  <TD>{l.description}<span className="block text-xs text-muted-foreground">{l.account_name}</span></TD>
                  <TD numeric>{fmtQty(qty(l.quantity))}</TD>
                  <TD numeric className={qty(l.quantity_received) < qty(l.quantity) ? "text-warning" : "text-good"}>{fmtQty(qty(l.quantity_received))}</TD>
                  <TD numeric className="text-muted-foreground">{fmtQty(qty(l.quantity_billed))}</TD>
                  <TD numeric>{money(l.unit_price_cents)}</TD>
                  <TD numeric className="text-muted-foreground">{money(l.tax_cents)}</TD>
                  <TD numeric className="font-medium">{money(l.total_cents)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
          <dl className="ml-auto grid max-w-xs gap-1 p-5 text-sm">
            <div className="flex justify-between"><dt className="text-muted-foreground">Subtotal</dt><dd className="tabular">{money(o.subtotal_cents)}</dd></div>
            {o.delivery_fee_cents > 0 && <div className="flex justify-between"><dt className="text-muted-foreground">Delivery{o.delivery_billed ? " (billed)" : ""}</dt><dd className="tabular">{money(o.delivery_fee_cents)}</dd></div>}
            <div className="flex justify-between"><dt className="text-muted-foreground">VAT</dt><dd className="tabular">{money(o.tax_cents)}</dd></div>
            <div className="flex justify-between border-t pt-1 font-semibold"><dt>Total</dt><dd className="tabular">{money(o.total_cents)}</dd></div>
          </dl>
        </Card>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Goods received</CardTitle></CardHeader>
            <CardContent>
              {(receipts.data?.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">Nothing received yet.</p> : (
                <ul className="grid gap-2 text-sm">
                  {(receipts.data?.data ?? []).map((r) => (
                    <li key={r.id} className="flex justify-between gap-3 border-b pb-2 last:border-0">
                      <span>{r.number} <span className="text-muted-foreground">{date(r.received_date)} by {r.received_by_name}</span>{r.notes && <span className="block text-xs text-muted-foreground">{r.notes}</span>}</span>
                      {qty(r.quantity_rejected) > 0 && <span className="text-critical">{fmtQty(qty(r.quantity_rejected))} rejected</span>}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Supplier bills</CardTitle></CardHeader>
            <CardContent>
              {(o.bills ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No bill recorded against this order.</p> : (
                <ul className="grid gap-2 text-sm">
                  {(o.bills ?? []).map((bl) => (
                    <li key={bl.id} className="flex items-center justify-between gap-3 border-b pb-2 last:border-0">
                      <Link className="font-medium hover:underline" href={`${b}/finance/expenses/${bl.id}`}>{bl.number}</Link>
                      <span className="flex items-center gap-2">{bl.match_status && <StatusBadge status={bl.match_status} />}<StatusBadge status={bl.status} /><span className="tabular">{money(bl.total_cents)}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
      {dialog === "reject" && <ReasonDialog title="Send this order back" cta="Send back" success="Sent back to draft" onClose={() => setDialog(null)}
        submit={(reason) => fetchClient.POST("/api/v1/businesses/{businessID}/purchase-orders/{id}/reject", { ...p, body: { reason } })} />}
      {dialog === "cancel" && <ReasonDialog title={`Cancel ${o.number}`} cta="Cancel order" success="Order cancelled" onClose={() => setDialog(null)}
        submit={(reason) => fetchClient.POST("/api/v1/businesses/{businessID}/purchase-orders/{id}/cancel", { ...p, body: { reason } })} />}
      {dialog === "receive" && <ReceiveDialog order={o} onClose={() => setDialog(null)} />}
      {dialog === "bill" && <BillDialog order={o} onClose={() => setDialog(null)} />}
    </>
  );
}

function ReasonDialog({ title, cta, success, submit, onClose }: { title: string; cta: string; success: string; submit: (r: string) => Promise<unknown>; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <FormDialog title={title} submitLabel={cta} success={success} onClose={onClose} disabled={!reason.trim()} onSubmit={() => submit(reason)}>
      <Field label="Reason" htmlFor="rs-reason"><Textarea id="rs-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormDialog>
  );
}

function ReceiveDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const { path } = useBiz();
  const lines = order.lines ?? [];
  const [rows, setRows] = useState(lines.map((l) => ({ id: l.id, received: fmtQty(Math.max(0, qty(l.quantity) - qty(l.quantity_received))), rejected: "0", note: "" })));
  const [v, setV] = useState({ received_date: today(), notes: "" });
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <FormDialog wide title="Receive goods" description="Count what arrived. Rejected items are recorded and are not billable." submitLabel="Record delivery" success="Delivery recorded" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/purchase-orders/{id}/receipts", {
        params: { path: { ...path, id: order.id } },
        body: { received_date: v.received_date, notes: orNull(v.notes), lines: rows.map((r) => ({ purchase_order_line_id: r.id, quantity_received: r.received || "0", quantity_rejected: r.rejected || "0", note: orNull(r.note) })) },
      })}>
      <div className="grid gap-2">
        <div className="grid grid-cols-[1fr_6rem_6rem] gap-2 text-xs font-medium text-muted-foreground"><span>Item (outstanding)</span><span>Received</span><span>Rejected</span></div>
        {lines.map((l, i) => (
          <div key={l.id} className="grid grid-cols-[1fr_6rem_6rem] items-center gap-2">
            <span className="text-sm">{l.description} <span className="text-muted-foreground">({fmtQty(qty(l.quantity) - qty(l.quantity_received))})</span></span>
            <Input aria-label={`${l.description} received`} inputMode="decimal" value={rows[i]!.received} onChange={(e) => set(i, { received: e.target.value })} />
            <Input aria-label={`${l.description} rejected`} inputMode="decimal" value={rows[i]!.rejected} onChange={(e) => set(i, { rejected: e.target.value })} />
          </div>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field label="Received on" htmlFor="rc-date"><Input id="rc-date" type="date" value={v.received_date} onChange={(e) => setV({ ...v, received_date: e.target.value })} /></Field>
        <Field label="Delivery note" htmlFor="rc-notes"><Input id="rc-notes" value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} placeholder="Driver, condition, delivery note number" /></Field>
      </div>
    </FormDialog>
  );
}

function BillDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const lines = order.lines ?? [];
  const [rows, setRows] = useState(lines.map((l) => ({ id: l.id, quantity: fmtQty(Math.max(0, qty(l.quantity_received) - qty(l.quantity_billed))), price: (l.unit_price_cents / 100).toFixed(2) })));
  const [v, setV] = useState({ supplier_reference: "", bill_date: today(), due_date: "", delivery: order.delivery_billed ? "" : (order.delivery_fee_cents / 100).toFixed(2), post: true });
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <FormDialog wide title="Record the supplier's bill" description="Enter the bill as the supplier issued it. It is checked against the order and what was received; a mismatch stays in draft for review."
      submitLabel={v.post ? "Check and post" : "Save draft"} success="Bill recorded" onClose={onClose}
      onSubmit={async () => {
        const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/purchase-orders/{id}/bill", {
          params: { path: { ...path, id: order.id } },
          body: {
            supplier_reference: v.supplier_reference, bill_date: v.bill_date, ...(v.due_date ? { due_date: v.due_date } : {}), post: v.post,
            delivery_cents: v.delivery.trim() ? parseCents(v.delivery) : null,
            lines: rows.filter((r) => Number(r.quantity) > 0).map((r) => ({ purchase_order_line_id: r.id, quantity: r.quantity, unit_price_cents: parseCents(r.price) })),
          },
        });
        if (data?.match_status === "variance") toast.warning(`Held in draft: ${(data.match_notes ?? []).join("; ")}`);
        if (data?.bill) router.push(`/b/${businessID}/finance/expenses/${data.bill.id}`);
      }}>
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Supplier's invoice number" htmlFor="bl-ref" className="sm:col-span-2"><Input id="bl-ref" required value={v.supplier_reference} onChange={(e) => setV({ ...v, supplier_reference: e.target.value })} /></Field>
        <Field label="Bill date" htmlFor="bl-date"><Input id="bl-date" type="date" value={v.bill_date} onChange={(e) => setV({ ...v, bill_date: e.target.value })} /></Field>
        <Field label="Due" htmlFor="bl-due" hint="Defaults to terms"><Input id="bl-due" type="date" value={v.due_date} onChange={(e) => setV({ ...v, due_date: e.target.value })} /></Field>
      </div>
      <div className="grid gap-2">
        <div className="grid grid-cols-[1fr_6rem_8rem] gap-2 text-xs font-medium text-muted-foreground"><span>Item (received, not billed)</span><span>Quantity</span><span className="text-right">Unit price excl. VAT</span></div>
        {lines.map((l, i) => (
          <div key={l.id} className="grid grid-cols-[1fr_6rem_8rem] items-center gap-2">
            <span className="text-sm">{l.description} <span className="text-muted-foreground">({fmtQty(qty(l.quantity_received) - qty(l.quantity_billed))})</span></span>
            <Input aria-label={`${l.description} quantity`} inputMode="decimal" value={rows[i]!.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />
            <Input aria-label={`${l.description} unit price`} inputMode="decimal" className="tabular text-right" value={rows[i]!.price} onChange={(e) => set(i, { price: e.target.value })} />
          </div>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {!order.delivery_billed && order.delivery_fee_cents > 0 && <Field label="Delivery charged" htmlFor="bl-del"><Input id="bl-del" inputMode="decimal" value={v.delivery} onChange={(e) => setV({ ...v, delivery: e.target.value })} /></Field>}
        <label className="flex items-center gap-2 self-end pb-2.5 text-sm font-medium"><input type="checkbox" className="size-4" checked={v.post} onChange={(e) => setV({ ...v, post: e.target.checked })} /> Post to the ledger if it matches</label>
      </div>
    </FormDialog>
  );
}
