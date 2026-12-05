export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden flex-col justify-between bg-m3-primary p-12 text-primary-fixed-dim lg:flex">
        <div className="flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-md bg-tertiary-fixed text-base font-bold text-on-tertiary-fixed">B</span>
          <span className="text-lg font-semibold tracking-tight text-white">Business OS</span>
        </div>
        <div className="max-w-lg">
          <p className="label-caps mb-4 text-tertiary-fixed-dim">Financial intelligence</p>
          <p className="text-display-md text-white">Every rand accounted for, every number explained.</p>
          <p className="mt-5 text-body-md text-on-primary-container">
            Double-entry books, bank reconciliation, cash forecasting and supplier comparison in one place. Click any figure to see the
            transactions behind it.
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-6 border-t border-primary-container pt-8">
          {[["Ledger", "Balanced by the database"], ["Tenancy", "Row-level isolation"], ["Privacy", "POPIA by design"]].map(([k, v]) => (
            <div key={k}>
              <dt className="label-caps text-[11px] text-tertiary-fixed-dim">{k}</dt>
              <dd className="mt-1 text-sm text-primary-fixed-dim">{v}</dd>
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
