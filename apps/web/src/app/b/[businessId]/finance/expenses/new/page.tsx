"use client";
import { useRouter } from "next/navigation";
import { DocumentForm } from "@/components/docs/document-form";
import { PageHeader } from "@/components/shell/page-header";
import { fetchClient } from "@/lib/api/client";
import { useBiz } from "@/lib/hooks/business";
import { useSuppliers } from "@/lib/hooks/lookups";

export default function NewBillPage() {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const suppliers = (useSuppliers().data?.data ?? []).filter((s) => s.is_active);
  return (
    <>
      <PageHeader eyebrow="Expenses" title="New bill" description="Capture a supplier invoice. Posting it records the expense, the input VAT and what you owe." />
      <DocumentForm
        kind="purchases"
        contacts={suppliers.map((s) => ({ id: s.id, name: s.name, terms: s.payment_terms_days }))}
        onSubmit={async (v, post) => {
          const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/bills", {
            params: { path },
            body: { supplier_id: v.contact_id, bill_date: v.date, due_date: v.due_date || undefined, supplier_reference: v.reference || undefined,
              notes: v.notes || undefined, prices_include_tax: v.prices_include_tax, post, lines: v.lines },
          });
          router.push(`/b/${businessID}/finance/expenses/${data!.id}`);
        }}
      />
    </>
  );
}
