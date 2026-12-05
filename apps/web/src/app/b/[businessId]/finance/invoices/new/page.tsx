"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { DocumentForm } from "@/components/docs/document-form";
import { PageHeader } from "@/components/shell/page-header";
import { fetchClient } from "@/lib/api/client";
import { useBiz } from "@/lib/hooks/business";
import { useCustomers } from "@/lib/hooks/lookups";

export default function NewInvoicePage() {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const contactId = useSearchParams().get("customer_id") ?? "";
  const customers = (useCustomers().data?.data ?? []).filter((c) => c.is_active);
  return (
    <>
      <PageHeader eyebrow="Invoices" title="New invoice" description="Save as a draft to review later, or issue it now to post it to the ledger." />
      <DocumentForm
        kind="sales"
        contactId={contactId}
        contacts={customers.map((c) => ({ id: c.id, name: c.name, terms: c.payment_terms_days }))}
        onSubmit={async (v, post) => {
          const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/invoices", {
            params: { path },
            body: { customer_id: v.contact_id, issue_date: v.date, due_date: v.due_date || undefined, reference: v.reference || undefined,
              notes: v.notes || undefined, prices_include_tax: v.prices_include_tax, issue: post, lines: v.lines },
          });
          router.push(`/b/${businessID}/finance/invoices/${data!.id}`);
        }}
      />
    </>
  );
}
