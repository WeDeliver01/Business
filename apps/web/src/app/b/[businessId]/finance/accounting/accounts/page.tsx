"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Lock, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { FilterBar, FilterDate } from "@/components/data/filter-bar";
import { FinancesNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { subtypeGroups, subtypeLabel } from "@/lib/accounts";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { money, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

type Account = Schemas["LedgerAccount"];

export default function ChartOfAccountsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const { values, set } = useFilters(["as_of", "archived"] as const);
  const asOf = values.as_of || today();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/accounts", { params: { path, query: { as_of: asOf, ...(values.archived === "1" ? { include_archived: "true" } : {}) } } });
  const [editing, setEditing] = useState<Account | "new" | null>(null);
  const rows = q.data?.data ?? [];
  const manage = can("accounts.manage");

  async function toggle(a: Account) {
    try {
      await fetchClient.PATCH("/api/v1/businesses/{businessID}/accounts/{accountID}", { params: { path: { ...path, accountID: a.id } }, body: { is_active: !a.is_active } });
      toast.success(a.is_active ? "Account archived" : "Account restored");
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <>
      <PageHeader title="Finances" description="The accounts every transaction posts to. Balances are as at the date chosen; click one to see its ledger."
        actions={manage && <Button onClick={() => setEditing("new")}><Plus /> New account</Button>} />
      <FinancesNav />
      <FilterBar>
        <FilterDate label="Balances as at" value={asOf} onChange={(as_of) => set({ as_of })} />
        <label className="flex h-9 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={values.archived === "1"} onChange={(e) => set({ archived: e.target.checked ? "1" : "" })} /> Show archived
        </label>
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-96" /> : (
        <div className="grid gap-6">
          {subtypeGroups.map((g) => {
            const list = rows.filter((a) => a.type === g.type);
            if (!list.length) return null;
            // Debit-normal types show debit minus credit; credit-normal types show it the other way round.
            const sign = g.type === "asset" || g.type === "expense" ? 1 : -1;
            const total = list.reduce((s, a) => s + sign * a.balance_cents, 0);
            return (
              <Card key={g.type}>
                <div className="flex items-center justify-between border-b px-5 py-3">
                  <h2 className="label-caps text-on-tertiary-fixed-variant">{g.label}</h2>
                  <span className="tabular text-sm font-semibold">{money(total)}</span>
                </div>
                <Table>
                  <THead><TR className="hover:bg-transparent"><TH className="w-24">Code</TH><TH>Name</TH><TH>Category</TH><TH numeric>Balance</TH>{manage && <TH className="w-px"><span className="sr-only">Actions</span></TH>}</TR></THead>
                  <TBody>
                    {list.map((a) => (
                      <TR key={a.id} className={cn(!a.is_active && "opacity-60")}>
                        <TD className="tabular text-muted-foreground">{a.code}</TD>
                        <TD>
                          <Link className="hover:underline" href={`/b/${businessID}/finance/transactions?account_id=${a.id}&to=${asOf}`}>{a.name}</Link>
                          {a.system_key && <Lock className="ml-1.5 inline size-3 text-muted-foreground" aria-label="System account: used by the app's postings" />}
                          {!a.is_active && <Badge className="ml-2">archived</Badge>}
                          {a.description && <span className="block text-xs text-muted-foreground">{a.description}</span>}
                        </TD>
                        <TD className="text-muted-foreground">
                          {subtypeLabel[a.subtype] ?? a.subtype}
                          {a.cost_behaviour && <span className="text-xs"> · {a.cost_behaviour}</span>}
                        </TD>
                        <TD numeric className="font-medium">{money(sign * a.balance_cents)}</TD>
                        {manage && (
                          <TD className="whitespace-nowrap text-right">
                            <Button size="icon" variant="ghost" aria-label={`Edit ${a.name}`} onClick={() => setEditing(a)}><Pencil /></Button>
                            {!a.system_key && <Button size="icon" variant="ghost" aria-label={a.is_active ? `Archive ${a.name}` : `Restore ${a.name}`} onClick={() => toggle(a)}>{a.is_active ? <Archive /> : <ArchiveRestore />}</Button>}
                          </TD>
                        )}
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </Card>
            );
          })}
        </div>
      )}
      {editing && <AccountDialog account={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

const schema = z.object({
  code: z.string().trim().min(1, "Give it a code").max(20),
  name: z.string().trim().min(1, "Name the account").max(120),
  subtype: z.string().min(1, "Choose a category"),
  cost_behaviour: z.string(),
  cash_flow_category: z.string(),
  description: z.string(),
});
type Values = z.infer<typeof schema>;

function AccountDialog({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const f = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { code: account?.code ?? "", name: account?.name ?? "", subtype: account?.subtype ?? "operating_expense", cost_behaviour: account?.cost_behaviour ?? "", cash_flow_category: account?.cash_flow_category ?? "", description: account?.description ?? "" },
  });
  const e = f.formState.errors;
  const subtype = f.watch("subtype");
  const isExpense = ["cost_of_sales", "operating_expense", "other_expense"].includes(subtype);
  const submit = f.handleSubmit(async (v) => {
    try {
      const common = { code: v.code, name: v.name, description: v.description, cost_behaviour: isExpense ? v.cost_behaviour : "", cash_flow_category: v.cash_flow_category };
      if (account) await fetchClient.PATCH("/api/v1/businesses/{businessID}/accounts/{accountID}", { params: { path: { ...path, accountID: account.id } }, body: common });
      else await fetchClient.POST("/api/v1/businesses/{businessID}/accounts", { params: { path }, body: { ...common, subtype: v.subtype } });
      toast.success(account ? "Account updated" : "Account created");
      qc.invalidateQueries();
      onClose();
    } catch (err) {
      applyApiError(err, f.setError);
    }
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={account ? `Edit ${account.name}` : "New account"} description={account ? "The category cannot change once an account exists, so history stays classified the same way." : undefined}>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
            <Field label="Code" htmlFor="ac-code" error={e.code?.message}><Input id="ac-code" {...f.register("code")} /></Field>
            <Field label="Name" htmlFor="ac-name" error={e.name?.message}><Input id="ac-name" {...f.register("name")} /></Field>
          </div>
          <Field label="Category" htmlFor="ac-sub" error={e.subtype?.message}>
            <Select id="ac-sub" disabled={!!account} {...f.register("subtype")}>
              {subtypeGroups.map((g) => <optgroup key={g.type} label={g.label}>{g.subtypes.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</optgroup>)}
            </Select>
          </Field>
          {isExpense && (
            <Field label="Cost behaviour" htmlFor="ac-cb" hint="Used by break-even: variable costs move with sales, fixed costs do not.">
              <Select id="ac-cb" {...f.register("cost_behaviour")}><option value="">Not set</option><option value="variable">Variable</option><option value="fixed">Fixed</option></Select>
            </Field>
          )}
          <Field label="Cash flow section" htmlFor="ac-cf" hint="Leave as default unless your accountant says otherwise.">
            <Select id="ac-cf" {...f.register("cash_flow_category")}><option value="">Default for the category</option><option value="operating">Operating</option><option value="investing">Investing</option><option value="financing">Financing</option></Select>
          </Field>
          <Field label="Description" htmlFor="ac-desc"><Textarea id="ac-desc" rows={2} {...f.register("description")} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={f.formState.isSubmitting}>{account ? "Save" : "Create account"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
