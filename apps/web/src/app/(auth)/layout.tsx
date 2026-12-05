import { Brand } from "@/components/shell/brand";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden flex-col justify-between border-r border-sidebar-border bg-sidebar p-12 lg:flex">
        <Brand size="lg" />
        <div className="max-w-lg">
          <p className="label-caps mb-4 text-on-tertiary-fixed-variant">Run the business, keep the books</p>
          <p className="text-display-md">Customers, work, people and money in one place.</p>
          <p className="mt-5 text-body-md text-muted-foreground">
            Pipeline, tasks, projects, leave and stock in a workspace built for running the business, with double-entry books, bank
            reconciliation and forecasting in a finance workspace beside it. Every figure opens the records behind it.
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-6 border-t border-sidebar-border pt-8">
          {[["Ledger", "Balanced by the database"], ["Tenancy", "Row-level isolation"], ["Privacy", "POPIA by design"]].map(([k, v]) => (
            <div key={k}>
              <dt className="label-caps text-[11px] text-on-tertiary-fixed-variant">{k}</dt>
              <dd className="mt-1 text-sm text-muted-foreground">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm animate-fade-in">{children}</div>
      </section>
    </div>
  );
}
