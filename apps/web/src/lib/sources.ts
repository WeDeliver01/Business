/** Where a journal's source document lives in the app. */
export function sourceHref(businessId: string, type: string, id?: string | null): string | null {
  if (!id) return null;
  const b = `/b/${businessId}`;
  switch (type) {
    case "invoice":
    case "invoice_void":
      return `${b}/finance/invoices/${id}`;
    case "bill":
    case "bill_void":
      return `${b}/finance/expenses/${id}`;
    case "transaction":
      return `${b}/finance/expenses/spend`;
    case "purchase_order":
      return `${b}/procurement/orders/${id}`;
    case "transfer":
    case "balance_update":
      return `${b}/finance/money`;
    case "store_sale":
    case "store_refund":
      return `${b}/stores/orders/${id}`;
    case "recurring":
      return `${b}/finance/costing/commitments`;
    default:
      return null;
  }
}
