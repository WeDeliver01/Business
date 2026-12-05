/** Where a journal's source document lives in the app. */
export function sourceHref(businessId: string, type: string, id?: string | null): string | null {
  if (!id) return null;
  const b = `/b/${businessId}`;
  switch (type) {
    case "invoice":
    case "invoice_void":
      return `${b}/invoices/${id}`;
    case "bill":
    case "bill_void":
      return `${b}/expenses/${id}`;
    case "transaction":
      return `${b}/expenses/spend`;
    case "purchase_order":
      return `${b}/procurement/orders/${id}`;
    case "recurring":
      return `${b}/operations/commitments`;
    default:
      return null;
  }
}
