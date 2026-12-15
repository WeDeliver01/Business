"use client";
import { ArrowLeft, ArrowRight, BadgeCheck, BookOpen, Briefcase, Check, ShoppingBag, Wallet } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { roleLinks } from "./areas";
import { DashboardMock, DrillMock, ProcurementMock, ReconcileMock, StoresMock } from "./mocks";

/** Runs once when the element first scrolls into view. */
function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setSeen(true); io.disconnect(); } }, { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, seen] as const;
}

const noop = () => () => {};
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counts up from zero once seen. The server render and reduced motion show the final number. */
function CountUp({ to, seen }: { to: number; seen: boolean }) {
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
  const still = useSyncExternalStore(noop, reducedMotion, () => true);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!seen || still) return;
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / 1200);
      setN(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [seen, still, to]);
  return <>{!hydrated || still ? to : n}</>;
}

const stats = [
  { value: 19, suffix: "", label: "verifiable checks behind the readiness score. Nothing is self-declared." },
  { value: 15, suffix: " min", label: "between online store syncs, or read orders now with one button." },
  { value: 6, suffix: "", label: "roles to invite your team and accountant, each with adjustable permissions." },
  { value: 14, suffix: " days", label: "free trial with everything, for every business you own." },
];

const categories = [
  { name: "Record keeping", points: 30, className: "bg-primary" },
  { name: "Compliance", points: 20, className: "bg-on-tertiary-fixed-variant" },
  { name: "Financial health", points: 30, className: "bg-tertiary-fixed-dim" },
  { name: "Reporting and controls", points: 20, className: "bg-series-1" },
];

export function StatsBand() {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return (
    <div ref={ref}>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-10 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="border-l-2 border-on-tertiary-fixed-variant pl-4">
            <dt className="sr-only">{s.value}{s.suffix}</dt>
            <dd>
              <p aria-hidden className="tabular text-[40px] font-semibold leading-none tracking-[-0.04em] sm:text-[48px]">
                <CountUp to={s.value} seen={seen} />{s.suffix}
              </p>
              <p className="mt-3 max-w-[230px] text-[15px] leading-snug text-muted-foreground">{s.label}</p>
            </dd>
          </div>
        ))}
      </dl>
      <div id="readiness" className="mt-16 scroll-mt-24 rounded-2xl border bg-white p-6 sm:p-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[17px] font-semibold">Where the 100 readiness points come from</p>
          <p className="text-sm text-muted-foreground">Ready at 85, nearly ready from 65</p>
        </div>
        <div className="mt-5 flex h-4 gap-1 overflow-hidden rounded-full" aria-hidden>
          {categories.map((c, i) => (
            <div key={c.name} className={cn("h-full transition-[flex-grow] duration-1000 ease-out", c.className)}
              style={{ flexGrow: seen ? c.points : 0.001, flexBasis: 0, transitionDelay: `${i * 120}ms` }} />
          ))}
        </div>
        <ul className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
          {categories.map((c) => (
            <li key={c.name} className="flex items-start gap-2">
              <span className={cn("mt-1.5 size-2.5 shrink-0 rounded-full", c.className)} />
              <span><span className="block text-sm font-semibold">{c.name}</span><span className="tabular text-sm text-muted-foreground">{c.points} points</span></span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const roles = [
  {
    icon: Briefcase, name: "Owners", title: "See what needs doing, and what it is worth.",
    text: "The overview lists what is waiting across customers, work, people and operations, beside cash, runway and what you are owed. Every count opens the records behind it.",
    stats: [["1 membership", "covers every business you own"], ["Every figure", "opens the ledger lines that produce it"]],
    areas: "Overview, Approvals, Finance overview, Forecasting", mock: <DashboardMock />,
  },
  {
    icon: BookOpen, name: "Bookkeepers", title: "Import the statement, take the suggestion, move on.",
    text: "Upload the bank's CSV. Columns and date format are detected, duplicates are skipped, and each line arrives with a suggested match. Categories are remembered per counterparty.",
    stats: [["CSV", "statement layouts detected for you"], ["0 duplicates", "lines already imported are skipped"]],
    areas: "Banking, Reconciliation, Transactions", mock: <ReconcileMock />,
  },
  {
    icon: BadgeCheck, name: "Accountants", title: "Close the month, and keep it closed.",
    text: "Reconcile to month end, run depreciation, post adjusting journals with a reason, then close the period. Postings dated in a closed month are refused until it is reopened, and reopening is audited.",
    stats: [["Closed periods", "refuse postings until reopened"], ["Snapshots", "of each month's statements for the board or bank"]],
    areas: "Accounting and VAT, Financial reports, Fixed assets", mock: <DrillMock />,
  },
  {
    icon: Wallet, name: "Procurement", title: "From request to bill, with approvals that hold.",
    text: "Requests become quotes compared side by side on price, lead time and terms, then orders. Orders at or above your threshold wait for approval, and nobody approves their own while someone else can.",
    stats: [["Side by side", "supplier quotes on price, lead time and terms"], ["Part deliveries", "received against the order lines"]],
    areas: "Purchase requests, Quotes, Purchase orders, Goods received", mock: <ProcurementMock />,
  },
  {
    icon: ShoppingBag, name: "Online sellers", title: "Store sales in the business without retyping them.",
    text: "Connect WooCommerce, Shopify or a store a developer built. Orders, best sellers and sales by day arrive the same day, and each store can record paid orders in the books, or not.",
    stats: [["15 minutes", "between syncs, or read orders now"], ["3 sources", "WooCommerce, Shopify or a custom store"]],
    areas: "Online stores, Customers, Inventory", mock: <StoresMock />,
  },
];

/** The tab whose #role-<slug> is in the address, so Solutions links open the right one. */
function roleFromHash() {
  const i = roleLinks.findIndex((r) => window.location.hash === `#role-${r.slug}`);
  return i < 0 ? null : i;
}

export function RoleAccordion() {
  const [active, setActive] = useState(0);
  useEffect(() => {
    // Opening a role collapses the one above it, which moves the page; bring the opened role back into view after.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      const i = roleFromHash();
      if (i === null) return;
      setActive(i);
      clearTimeout(settle);
      settle = setTimeout(() => document.getElementById(`role-${roleLinks[i]!.slug}`)?.scrollIntoView({ block: "start" }), 350);
    };
    const t = setTimeout(sync, 0);
    window.addEventListener("hashchange", sync);
    return () => { clearTimeout(t); clearTimeout(settle); window.removeEventListener("hashchange", sync); };
  }, []);
  const role = roles[active]!;
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12">
      <div role="tablist" aria-label="Roles" aria-orientation="vertical" className="grid content-start">
        {roles.map((r, i) => (
          <div key={r.name} id={`role-${roleLinks[i]!.slug}`} className="scroll-mt-28 border-b first:border-t">
            <button type="button" role="tab" id={`role-tab-${i}`} aria-selected={i === active} aria-controls="role-panel" onClick={() => setActive(i)}
              className="flex w-full items-center gap-3 py-4 text-left">
              <r.icon className={cn("size-5 transition-colors", i === active ? "text-on-tertiary-fixed-variant" : "text-muted-foreground")} />
              <span className={cn("text-[17px] font-semibold transition-colors", i === active ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>{r.name}</span>
            </button>
            <div className={cn("grid transition-[grid-template-rows] duration-300", i === active ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
              <div className="overflow-hidden">
                <div className="pb-6 pl-8">
                  <p className="text-[20px] font-semibold leading-snug tracking-[-0.02em]">{r.title}</p>
                  <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{r.text}</p>
                  <dl className="mt-5 grid grid-cols-2 gap-4">
                    {r.stats.map(([k, v]) => (
                      <div key={k} className="border-l-2 border-tertiary-fixed-dim pl-3">
                        <dt className="text-[17px] font-semibold tracking-[-0.02em]">{k}</dt>
                        <dd className="mt-0.5 text-[13px] text-muted-foreground">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-5 text-[13px] text-muted-foreground"><span className="font-semibold text-foreground">Areas used:</span> {r.areas}</p>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div id="role-panel" role="tabpanel" aria-labelledby={`role-tab-${active}`}
        className="relative min-h-[420px] overflow-hidden rounded-2xl bg-accent p-6 sm:p-10">
        <div aria-hidden className="absolute -right-16 top-0 h-full w-1/2 -skew-x-12 bg-tertiary-fixed-dim/60" />
        <div aria-hidden className="absolute -right-24 top-0 h-full w-1/4 -skew-x-12 bg-on-tertiary-fixed-variant/15" />
        <div key={active} className="relative flex h-full items-center animate-fade-in">{role.mock}</div>
      </div>
    </div>
  );
}

const journeys = [
  ["Owner", "Start a business", "Register, add the business with its CIPC number and VAT status, and begin with a South African chart of accounts and standard VAT rates.", true],
  ["Bookkeeper", "Keep the books up to date", "Import the bank's CSV each week, take the suggested matches, and see statement balance against ledger, with any difference.", false],
  ["Finance", "Bill a customer and get paid", "Issue a numbered invoice that posts to receivables, revenue and VAT, then match the payment when it lands. Part payments are fine.", false],
  ["Finance", "Capture a bill and pay it", "Record a supplier's bill from scratch or from a purchase order, and pay it from the bank line.", false],
  ["Procurement", "Buy through procurement", "Request, compare quotes, order, receive and bill, with approvals above your threshold.", false],
  ["Accountant", "Close the month", "Reconcile, depreciate, adjust with a reason, close the period, and save the statements as a snapshot.", false],
  ["Owner", "Plan cash", "See the daily projected balance and its lowest point, model scenarios, and check past forecasts against the bank.", false],
  ["Owner", "Prepare for a loan or investor", "Fix what the readiness score flags, record the score over time, and print the funding pack.", false],
  ["Owner", "Bring in an accountant", "Invite by email with a role. The link is valid for 7 days and lands them in the business with that role's permissions.", true],
  ["Every member", "Secure the account", "Turn on two-factor sign-in, change the password, and sign out any device from the list of sessions.", false],
  ["Owner", "Become a member", "Pay R99 a month or R1999 once by EFT with the reference on your invoice. A receipt follows when it reflects.", true],
] as const;

export function JourneyCarousel() {
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const onScroll = () => {
      const card = el.firstElementChild as HTMLElement | null;
      if (!card) return;
      setIndex(Math.min(journeys.length - 1, Math.round(el.scrollLeft / (card.offsetWidth + 16))));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const go = (dir: 1 | -1) => {
    const el = track.current;
    const card = el?.firstElementChild as HTMLElement | null;
    if (!el || !card) return;
    el.scrollBy({ left: dir * (card.offsetWidth + 16), behavior: "smooth" });
  };

  return (
    <div>
      <div ref={track} className="no-scrollbar -mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-px-4 px-4 pb-2 sm:-mx-8 sm:scroll-px-8 sm:px-8 lg:mr-[calc(50%-50vw)]"
        role="region" aria-label="Journeys" tabIndex={0}>
        {journeys.map(([who, title, text, tested], i) => (
          <article key={title} className="flex w-[280px] shrink-0 snap-start flex-col rounded-2xl border bg-white p-6 transition-shadow hover:shadow-ambient-hover sm:w-[300px]">
            <div className="flex items-center justify-between">
              <span className="tabular grid size-9 place-items-center rounded-full bg-accent text-sm font-bold text-on-tertiary-fixed">{i + 1}</span>
              <span className="rounded-full bg-muted px-2.5 py-1 text-[12px] font-semibold text-muted-foreground">{who}</span>
            </div>
            <h3 className="mt-8 text-[20px] font-semibold leading-snug tracking-[-0.02em]">{title}</h3>
            <p className="mt-2 flex-1 text-[15px] leading-relaxed text-muted-foreground">{text}</p>
            {tested && <p className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold text-good"><Check className="size-4" />Runs in the browser test suite</p>}
          </article>
        ))}
      </div>
      <div className="mt-6 flex items-center gap-3">
        <p className="tabular text-sm text-muted-foreground" aria-live="polite">{index + 1} of {journeys.length}</p>
        <div className="ml-auto flex gap-2">
          <button type="button" aria-label="Previous journey" onClick={() => go(-1)} disabled={index === 0}
            className="grid size-10 place-items-center rounded-full border bg-white transition-colors hover:bg-muted disabled:opacity-40"><ArrowLeft className="size-4" /></button>
          <button type="button" aria-label="Next journey" onClick={() => go(1)} disabled={index === journeys.length - 1}
            className="grid size-10 place-items-center rounded-full border bg-white transition-colors hover:bg-muted disabled:opacity-40"><ArrowRight className="size-4" /></button>
        </div>
      </div>
    </div>
  );
}

