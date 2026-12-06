"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz } from "@/lib/hooks/business";

const schema = z.object({
  name: z.string().trim().min(1, "Name the account"),
  bank_name: z.string().trim(),
  account_type: z.enum(["current", "savings", "investment", "cash", "credit_card"]),
  account_number_last4: z.string().trim().regex(/^(\d{4})?$/, "Last four digits only"),
  opening_balance: z.string().refine((v) => v.trim() === "" || parseCents(v) !== null, "Enter an amount like 12500.00"),
  opening_balance_date: z.string(),
});
type Values = z.infer<typeof schema>;

export const accountTypes = [
  ["current", "Current or cheque"], ["savings", "Savings"], ["investment", "Investment"], ["cash", "Cash on hand"], ["credit_card", "Credit card"],
] as const;
export const accountTypeLabel = Object.fromEntries(accountTypes) as Record<string, string>;

/**
 * Adds a bank, savings, investment, cash or credit card account. Its ledger account is created with
 * it, and today's balance posts against opening balance equity. For a credit card the balance is
 * what is owed.
 */
export function BankAccountDialog({ onClose, defaultType = "current" }: { onClose: () => void; defaultType?: Values["account_type"] }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const f = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { name: "", bank_name: "", account_type: defaultType, account_number_last4: "", opening_balance: "", opening_balance_date: today() } });
  const e = f.formState.errors;
  const type = useWatch({ control: f.control, name: "account_type" });
  const submit = f.handleSubmit(async (v) => {
    try {
      const entered = v.opening_balance.trim() ? parseCents(v.opening_balance) : null;
      // A card's balance is entered as the amount owed; the ledger holds it as a credit.
      const cents = entered && v.account_type === "credit_card" ? -entered : entered;
      await fetchClient.POST("/api/v1/businesses/{businessID}/bank-accounts", {
        params: { path },
        body: { name: v.name, bank_name: v.bank_name, account_type: v.account_type, account_number_last4: v.account_number_last4,
          ...(cents ? { opening_balance_cents: cents, opening_balance_date: v.opening_balance_date } : {}) },
      });
      toast.success("Account added");
      qc.invalidateQueries();
      onClose();
    } catch (err) {
      applyApiError(err, f.setError);
    }
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Add an account" description="Add each place the business keeps money. The balance you enter becomes its starting point in the books.">
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Account name" htmlFor="ba-name" error={e.name?.message}><Input id="ba-name" {...f.register("name")} placeholder={type === "investment" ? "Allan Gray unit trust" : type === "savings" ? "FNB Money Maximiser" : "FNB Business Cheque"} /></Field>
            <Field label="Bank" htmlFor="ba-bank"><Input id="ba-bank" {...f.register("bank_name")} placeholder="FNB" /></Field>
            <Field label="Type" htmlFor="ba-type">
              <Select id="ba-type" {...f.register("account_type")}>
                {accountTypes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
            </Field>
            <Field label="Last four digits" htmlFor="ba-last4" error={e.account_number_last4?.message}><Input id="ba-last4" inputMode="numeric" maxLength={4} {...f.register("account_number_last4")} /></Field>
            <Field label={type === "credit_card" ? "Amount owed (R)" : "Balance (R)"} htmlFor="ba-ob" error={e.opening_balance?.message}
              hint={type === "investment" ? "Its current value. Update it whenever you get a statement." : "From your statement or banking app."}>
              <Input id="ba-ob" inputMode="decimal" placeholder="0.00" {...f.register("opening_balance")} />
            </Field>
            <Field label="Balance on" htmlFor="ba-obd"><Input id="ba-obd" type="date" {...f.register("opening_balance_date")} /></Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={f.formState.isSubmitting}>Add account</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
