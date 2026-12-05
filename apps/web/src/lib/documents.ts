/** Document categories the API accepts. Keep in step with documents.Categories in the API. */
export const documentCategories = [
  "bank_statement", "invoice", "bill", "receipt", "quote", "contract", "tax", "registration", "financial_statement",
  "management_accounts", "asset_register", "employee", "project", "purchase_order", "warranty", "other",
] as const;

/** Where a linked record lives in the app, relative to /b/{id}. */
export const recordPath: Record<string, (id: string) => string> = {
  bill: (id) => `/finance/expenses/${id}`, invoice: (id) => `/finance/invoices/${id}`, transaction: (id) => `/finance/transactions/${id}`,
  payment: () => `/finance/invoices`, purchase_order: (id) => `/procurement/orders/${id}`, purchase_request: (id) => `/procurement/requests/${id}`,
  supplier_quote: () => `/procurement/compare`, asset: () => `/finance/costing/assets`, bank_import: () => `/finance/banking/imports`,
  supplier: (id) => `/suppliers/${id}`, customer: (id) => `/crm/customers/${id}`, lead: (id) => `/crm/leads/${id}`, task: (id) => `/work/tasks/${id}`,
  project: (id) => `/work/projects/${id}`, employee: (id) => `/team/${id}`, asset_register: (id) => `/assets/${id}`, workflow_run: (id) => `/checklists/${id}`,
};

export const recordLabel: Record<string, string> = {
  bill: "Bill", invoice: "Invoice", transaction: "Transaction", payment: "Payment", purchase_order: "Purchase order", purchase_request: "Purchase request",
  supplier_quote: "Supplier quote", asset: "Fixed asset", bank_import: "Bank import", supplier: "Supplier", customer: "Customer", lead: "Lead", task: "Task",
  project: "Project", employee: "Employee", asset_register: "Asset", workflow_run: "Checklist",
};
