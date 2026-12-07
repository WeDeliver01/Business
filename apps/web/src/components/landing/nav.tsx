"use client";
import {
  Activity, BadgeCheck, Banknote, BookOpen, Boxes, Briefcase, Calculator, ChartLine, ClipboardList, Code, Gauge, KeyRound, Menu,
  Receipt, ShieldCheck, ShoppingBag, Store, Users, Wallet, X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ArrowLink, Pill, Wordmark } from "./primitives";

type Item = { icon: React.ComponentType<{ className?: string }>; title: string; text: string; href: string };
type NavMenu = { label: string; groups: { heading: string; items: Item[] }[]; width: string };

const menus: NavMenu[] = [
  {
    label: "Product",
    width: "w-[720px]",
    groups: [
      {
        heading: "Business management",
        items: [
          { icon: Activity, title: "Overview", text: "What needs doing, and what it is worth", href: "#platform" },
          { icon: Users, title: "Customers and pipeline", text: "Leads, follow-ups, customer profiles", href: "#platform" },
          { icon: ClipboardList, title: "Work and people", text: "Tasks, projects, leave, onboarding", href: "#platform" },
          { icon: Boxes, title: "Operations", text: "Procurement, stock, assets, documents", href: "#platform" },
          { icon: Store, title: "Online stores", text: "WooCommerce, Shopify, custom stores", href: "#developers" },
        ],
      },
      {
        heading: "Financial management",
        items: [
          { icon: Receipt, title: "Invoices and bills", text: "Get paid, pay suppliers, part payments", href: "#platform" },
          { icon: Banknote, title: "Banking and reconciliation", text: "CSV import with suggested matches", href: "#platform" },
          { icon: Calculator, title: "Accounting and VAT", text: "Chart of accounts, periods, VAT", href: "#south-africa" },
          { icon: ChartLine, title: "Reports and forecasting", text: "Statements, daily cash forecast", href: "#platform" },
          { icon: Gauge, title: "Financial readiness", text: "A 100-point score from your records", href: "#readiness" },
        ],
      },
    ],
  },
  {
    label: "Solutions",
    width: "w-[400px]",
    groups: [
      {
        heading: "By role",
        items: [
          { icon: Briefcase, title: "Owners", text: "Run the business, see the cash", href: "#roles" },
          { icon: BookOpen, title: "Bookkeepers", text: "Import, match, move on", href: "#roles" },
          { icon: BadgeCheck, title: "Accountants", text: "Close the month and keep it closed", href: "#roles" },
          { icon: Wallet, title: "Procurement", text: "Requests, quotes, orders, approvals", href: "#roles" },
          { icon: ShoppingBag, title: "Online sellers", text: "Store sales in the books", href: "#roles" },
        ],
      },
    ],
  },
  {
    label: "Developers",
    width: "w-[400px]",
    groups: [
      {
        heading: "Build and connect",
        items: [
          { icon: Code, title: "Custom store push API", text: "Send orders and products over HTTPS", href: "#developers" },
          { icon: KeyRound, title: "Keys and limits", text: "Bearer keys, 120 requests a minute", href: "#developers" },
          { icon: ShieldCheck, title: "Security", text: "Row-level isolation, two-factor sign-in", href: "#security" },
        ],
      },
    ],
  },
];

export function LandingNav() {
  const [open, setOpen] = useState<string | null>(null);
  const [mobile, setMobile] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(null); setMobile(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const show = (label: string) => { if (closeTimer.current) clearTimeout(closeTimer.current); setOpen(label); };
  const hide = () => { closeTimer.current = setTimeout(() => setOpen(null), 120); };

  return (
    <header className={cn("fixed inset-x-0 top-0 z-50 transition-[background-color,box-shadow] duration-200",
      scrolled || mobile ? "bg-white/95 shadow-[0_1px_0_rgb(3_8_19/0.06)] supports-[backdrop-filter]:bg-white/85 supports-[backdrop-filter]:backdrop-blur" : "bg-transparent")}>
      <nav aria-label="Main" className="mx-auto flex h-[68px] max-w-[1112px] items-center px-4 sm:px-8">
        <Link href="/" aria-label="Mind your Business home" className="mr-8"><Wordmark /></Link>

        <ul className="hidden items-center lg:flex" onMouseLeave={hide}>
          {menus.map((m) => (
            <li key={m.label} className="relative" onMouseEnter={() => show(m.label)}>
              <button type="button" aria-expanded={open === m.label} aria-haspopup="true"
                onClick={() => setOpen(open === m.label ? null : m.label)} onFocus={() => show(m.label)}
                className={cn("rounded-full px-3.5 py-2 text-[15px] font-semibold transition-colors", open === m.label ? "text-on-tertiary-fixed-variant" : "text-foreground")}>
                {m.label}
              </button>
              <div className={cn("absolute left-1/2 top-full pt-3 transition-[opacity,transform] duration-200",
                open === m.label ? "visible -translate-x-1/2 opacity-100" : "invisible -translate-x-1/2 translate-y-1 opacity-0")}
                onMouseEnter={() => show(m.label)}>
                <span aria-hidden className="absolute left-1/2 top-[7px] size-3 -translate-x-1/2 rotate-45 rounded-[2px] bg-white shadow-[-1px_-1px_0_rgb(3_8_19/0.06)]" />
                <div className={cn("relative grid gap-8 rounded-xl bg-white p-7 shadow-[0_24px_48px_-12px_rgb(3_8_19/0.18),0_0_0_1px_rgb(3_8_19/0.05)]", m.width,
                  m.groups.length > 1 && "grid-cols-2")}>
                  {m.groups.map((g) => (
                    <div key={g.heading}>
                      <p className="label-caps mb-3 text-[11px] text-muted-foreground">{g.heading}</p>
                      <ul className="grid gap-1">
                        {g.items.map((it) => (
                          <li key={it.title}>
                            <a href={it.href} onClick={() => setOpen(null)} className="group flex gap-3 rounded-lg p-2 -mx-2 hover:bg-muted">
                              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md bg-accent text-on-tertiary-fixed">
                                <it.icon className="size-4" />
                              </span>
                              <span>
                                <span className="block text-sm font-semibold text-foreground">{it.title}</span>
                                <span className="block text-[13px] text-muted-foreground">{it.text}</span>
                              </span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            </li>
          ))}
          <li><a href="#pricing" className="rounded-full px-3.5 py-2 text-[15px] font-semibold text-foreground">Pricing</a></li>
        </ul>

        <div className="ml-auto hidden items-center gap-5 lg:flex">
          <ArrowLink href="/login" className="text-foreground">Sign in</ArrowLink>
          <Pill href="/register">Start free trial</Pill>
        </div>

        <button type="button" aria-label={mobile ? "Close menu" : "Open menu"} aria-expanded={mobile} onClick={() => setMobile(!mobile)}
          className="ml-auto grid size-10 place-items-center rounded-full hover:bg-foreground/[0.06] lg:hidden">
          {mobile ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </nav>

      {mobile && (
        <div className="max-h-[calc(100dvh-68px)] overflow-y-auto border-t bg-white px-4 pb-8 pt-4 sm:px-8 lg:hidden">
          {menus.map((m) => (
            <div key={m.label} className="border-b py-4">
              <p className="label-caps mb-2 text-[11px] text-muted-foreground">{m.label}</p>
              <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                {m.groups.flatMap((g) => g.items).map((it) => (
                  <li key={it.title}>
                    <a href={it.href} onClick={() => setMobile(false)} className="flex items-center gap-3 rounded-lg py-2 text-[15px] font-semibold">
                      <it.icon className="size-4 text-on-tertiary-fixed-variant" />{it.title}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <a href="#pricing" onClick={() => setMobile(false)} className="block border-b py-4 text-[15px] font-semibold">Pricing</a>
          <div className="mt-6 flex flex-wrap items-center gap-5">
            <Pill href="/register">Start free trial</Pill>
            <ArrowLink href="/login" className="text-foreground">Sign in</ArrowLink>
          </div>
        </div>
      )}
    </header>
  );
}
