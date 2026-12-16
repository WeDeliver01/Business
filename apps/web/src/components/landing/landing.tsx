import {
  Banknote, BookCheck, Building2, Check, FileText, Fingerprint, KeyRound, Landmark, Lock, Receipt, ScrollText, ShieldCheck, ShoppingCart, Store,
  UserPlus, Users,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { type Area, areaHref, businessAreas, developerLinks, financeAreas, roleHref, roleLinks } from "./areas";
import { JourneyCarousel, RoleAccordion, StatsBand } from "./interactive";
import { DashboardMock, DrillMock, ForecastMock, Frame, InvoiceMock, ProcurementMock, ReadinessMock, ReconcileMock, StoresMock, VatMock } from "./mocks";
import { LandingNav } from "./nav";
import { Anchor, ArrowLink, Container, Eyebrow, Pill, SectionTitle, Wordmark } from "./primitives";
import { HeroRibbons } from "./ribbons";

/*
 * The public landing page. Every claim on it is taken from the product's own documentation (README, docs/adr,
 * docs/product/journeys.md, docs/reference). Nothing here names a customer, a partner or a figure we cannot stand behind.
 */
export function Landing() {
  return (
    <div className="landing relative overflow-x-clip bg-white text-foreground">
      <LandingNav />
      <main>
        <Hero />
        <Marquee />
        <Platform />
        <Areas />
        <Stats />
        <Roles />
        <Journeys />
        <SouthAfrica />
        <Developers />
        <Pricing />
      </main>
      <Footer />
    </div>
  );
}

function Hero() {
  return (
    <section className="relative pb-[calc(152px+21.3vw)] pt-[112px] sm:pb-[320px] lg:min-h-[980px] lg:pb-40 lg:pt-[148px]">
      <HeroRibbons />
      <Container guides={false}>
        <div className="grid items-start gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8">
          <div className="relative z-10 max-w-[540px] pt-2">
            <h1 className="text-balance text-[42px] font-semibold leading-[1.04] tracking-[-0.045em] text-foreground sm:text-[60px] lg:text-[58px]">
              Run the business. Keep the books. Get funding&#8209;ready.
            </h1>
            <p className="mt-6 max-w-[500px] text-[18px] leading-[1.55] text-on-tertiary-fixed sm:text-[19px]">
              Customers, work, people, stock and money in one place, with double-entry books underneath. Every figure opens the ledger
              lines that produce it.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Pill href="/register">Start free trial</Pill>
              <Pill href="#platform" variant="ghost">Explore the platform</Pill>
            </div>
            <p className="mt-4 text-sm text-on-tertiary-fixed-variant">14 days free with everything. Then R99 a month, or R1999 once.</p>
          </div>
          <div className="relative hidden pt-2 sm:block lg:-mr-24 lg:pt-6">
            <div className="hero-float"><DashboardMock /></div>
            <ReadinessMock className="hero-float-late absolute -bottom-16 -left-6 lg:-left-12" />
          </div>
        </div>
      </Container>
    </section>
  );
}

const marqueeItems: [React.ComponentType<{ className?: string }>, string][] = [
  [ShoppingCart, "WooCommerce"], [Store, "Shopify"], [Banknote, "CSV bank statements"], [Receipt, "SARS VAT"], [Building2, "CIPC"],
  [Lock, "POPIA"], [BookCheck, "Double-entry ledger"], [Fingerprint, "Two-factor sign-in"], [ShieldCheck, "Row-level security"], [ScrollText, "Audit log"],
];

function Marquee() {
  const row = (hidden: boolean) => (
    <ul aria-hidden={hidden || undefined} className="marquee-track flex shrink-0 items-center gap-14 pr-14">
      {marqueeItems.map(([Icon, name]) => (
        <li key={name} className="flex items-center gap-2.5 whitespace-nowrap text-[20px] font-bold tracking-[-0.02em] text-foreground/45">
          <Icon className="size-5" />{name}
        </li>
      ))}
    </ul>
  );
  return (
    <section aria-label="Works with" className="relative py-10 sm:pt-12">
      <Container guides={false}>
        <p className="text-center text-sm font-semibold text-muted-foreground">Works with the stores, statements and rules you already deal with</p>
      </Container>
      <div className="marquee mt-8 flex overflow-hidden">{row(false)}{row(true)}</div>
    </section>
  );
}

function BentoCard({ className, dark, title, text, link, children }: {
  className?: string; dark?: boolean; title: string; text: string; link?: { href: string; label: string }; children?: React.ReactNode;
}) {
  return (
    <article className={cn("flex flex-col overflow-hidden rounded-2xl", dark ? "bg-primary text-white" : "bg-background", className)}>
      <div className="p-6 sm:p-8">
        <h3 className="text-[20px] font-semibold leading-snug tracking-[-0.02em]">
          {title} <span className={dark ? "text-white/60" : "text-muted-foreground"}>{text}</span>
        </h3>
        {link && <ArrowLink href={link.href} className={cn("mt-4", dark && "text-tertiary-fixed hover:text-white")}>{link.label}</ArrowLink>}
      </div>
      {children && <div className="mt-auto px-6 pb-6 sm:px-8 sm:pb-8">{children}</div>}
    </article>
  );
}

function Platform() {
  return (
    <section id="platform" className="relative scroll-mt-20 py-20 sm:py-28">
      <Container>
        <Eyebrow>One platform</Eyebrow>
        <SectionTitle className="mt-3" lead="Two workspaces over one set of data."
          rest="Business management is where the business is run day to day. Financial management is the accounting system inside it. Customers and projects link across." />
        <div className="mt-14 grid gap-4 lg:grid-cols-12">
          <BentoCard className="lg:col-span-7" title="Every figure explains itself."
            text="Click any number and the ledger lines that produce it open, filtered and totalled to the same amount.">
            <DrillMock />
          </BentoCard>
          <BentoCard className="lg:col-span-5" title="Reconcile in minutes." text="Import a CSV statement and take the suggested match for each line.">
            <ReconcileMock />
          </BentoCard>
          <BentoCard className="lg:col-span-4" title="Invoices that post themselves." text="Issued invoices post to receivables, revenue and VAT output.">
            <InvoiceMock />
          </BentoCard>
          <BentoCard className="lg:col-span-4" title="Procurement with approvals." text="Requests, quotes side by side, orders and goods received.">
            <ProcurementMock />
          </BentoCard>
          <BentoCard className="lg:col-span-4" title="A daily cash forecast." text="Built from your invoices, bills, orders and commitments.">
            <ForecastMock />
          </BentoCard>
          <BentoCard className="lg:col-span-7" title="Online store sales, in the business." text="WooCommerce, Shopify or a custom store, read every 15 minutes."
            link={{ href: "#developers", label: "Connect a store" }}>
            <StoresMock />
          </BentoCard>
          <article className="relative flex flex-col overflow-hidden rounded-2xl bg-primary p-6 text-white sm:p-8 lg:col-span-5">
            <div aria-hidden className="absolute -right-10 bottom-0 h-40 w-2/3 -skew-y-12 bg-on-tertiary-fixed-variant/40" />
            <div aria-hidden className="absolute -right-10 -bottom-10 h-24 w-1/2 -skew-y-12 bg-tertiary-fixed/80" />
            <p className="relative label-caps text-[11px] text-tertiary-fixed">Financial readiness</p>
            <h3 className="relative mt-3 text-[26px] font-semibold leading-tight tracking-[-0.03em]">A funding score lenders can check.</h3>
            <p className="relative mt-3 text-[15px] leading-relaxed text-white/70">
              100 points from 19 checks on your ledger and records, each with its evidence, a fix and a link to where to fix it. Then print the funding pack.
            </p>
            <div className="relative mt-6"><Pill href="/register" variant="sand">Start free trial</Pill></div>
          </article>
        </div>
      </Container>
    </section>
  );
}

function AreaList({ heading, lead, areas }: { heading: string; lead: string; areas: Area[] }) {
  return (
    <div>
      <h3 className="text-[22px] font-semibold tracking-[-0.02em]">{heading}</h3>
      <p className="mt-2 text-[15px] text-muted-foreground">{lead}</p>
      <ul className="mt-6 border-t">
        {areas.map((a) => (
          <li key={a.slug} id={areaHref(a).slice(1)}
            className="flex scroll-mt-28 gap-4 border-b px-3 py-5 transition-colors duration-700 -mx-3 target:rounded-lg target:bg-accent">
            <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent text-on-tertiary-fixed"><a.icon className="size-4" /></span>
            <div>
              <h4 className="text-[16px] font-semibold">{a.title}</h4>
              <p className="mt-1 text-[15px] leading-relaxed text-muted-foreground">{a.text}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Areas() {
  return (
    <section id="areas" className="relative scroll-mt-20 pb-20 sm:pb-28">
      <Container>
        <Eyebrow>Everything in the box</Eyebrow>
        <SectionTitle className="mt-3" lead="Every area, for one price."
          rest="Members get all of it, for every business they own and everyone they invite. Settings, team, roles, two-factor sign-in and the audit log are shared by both workspaces." />
        <div className="mt-14 grid gap-14 lg:grid-cols-2 lg:gap-16">
          <AreaList heading="Business management" lead="Where the business is run day to day." areas={businessAreas} />
          <AreaList heading="Financial management" lead="The accounting system inside it." areas={financeAreas} />
        </div>
      </Container>
    </section>
  );
}

function Stats() {
  return (
    <section className="relative bg-background py-20 sm:py-28">
      <Container>
        <SectionTitle lead="Built to be checked."
          rest="Reports are computed from posted journal lines at the moment you ask, so nothing is stored that could disagree with the ledger." />
        <div className="mt-14"><StatsBand /></div>
      </Container>
    </section>
  );
}

function Roles() {
  const services: [React.ComponentType<{ className?: string }>, string, string][] = [
    [UserPlus, "Invite your accountant.", "Send an email invitation with a role. The link is valid for 7 days, and everyone you invite works under your membership."],
    [KeyRound, "Two-factor sign-in.", "Scan a QR code with an authenticator app. See every signed-in device and sign any of them out."],
    [ScrollText, "An audit log of every change.", "Financial records, members, roles and settings: who changed what, with before and after."],
  ];
  return (
    <section id="roles" className="relative scroll-mt-20 py-20 sm:py-28">
      <Container>
        <Eyebrow>Solutions</Eyebrow>
        <SectionTitle className="mt-3" lead="Built for everyone who touches the numbers." rest="Each person sees what their role allows, and the app hides what it would refuse." />
        <div className="mt-14"><RoleAccordion /></div>
        <div className="mt-16 grid gap-8 border-t pt-10 md:grid-cols-3">
          {services.map(([Icon, t, d]) => (
            <div key={t}>
              <Icon className="size-5 text-on-tertiary-fixed-variant" />
              <h3 className="mt-3 text-[17px] font-semibold">{t}</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{d}</p>
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}

function Journeys() {
  return (
    <section className="relative bg-background py-20 sm:py-28">
      <Container>
        <Eyebrow>How it works</Eyebrow>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-6">
          <SectionTitle lead="From the first invoice to the funding pack." rest="Eleven journeys through the platform, who does each one, and the ones our browser tests run on every change." />
        </div>
        <div className="mt-12"><JourneyCarousel /></div>
        <div className="mt-12 grid gap-4 md:grid-cols-2">
          <article className="flex flex-col justify-between gap-6 rounded-2xl bg-white p-8 sm:flex-row sm:items-end">
            <div>
              <p className="label-caps text-[11px] text-on-tertiary-fixed-variant">Free trial</p>
              <h3 className="mt-2 text-[24px] font-semibold tracking-[-0.03em]">14 days with everything.</h3>
              <p className="mt-2 text-[15px] text-muted-foreground">Every new account starts with the full platform. No card needed to begin.</p>
            </div>
            <Pill href="/register" className="shrink-0">Start now</Pill>
          </article>
          <article className="flex flex-col justify-between gap-6 rounded-2xl bg-accent p-8 sm:flex-row sm:items-end">
            <div>
              <p className="label-caps text-[11px] text-on-tertiary-fixed-variant">Lifetime access</p>
              <h3 className="mt-2 text-[24px] font-semibold tracking-[-0.03em]">R1999, once.</h3>
              <p className="mt-2 text-[15px] text-on-tertiary-fixed">Pay one time and keep everything, for every business you own.</p>
            </div>
            <Pill href="#pricing" variant="white" className="shrink-0">See pricing</Pill>
          </article>
        </div>
      </Container>
    </section>
  );
}

function SouthAfrica() {
  const features: [string, string][] = [
    ["SARS VAT from day one.", "Standard 15%, zero-rated, exempt and no VAT rates are set up. The VAT return and VAT position come from the ledger, and readiness checks registration against the R2.3 million threshold."],
    ["Your CIPC details, on file.", "Each business carries its registration number, VAT status, and a South African chart of accounts with a February year end by default."],
    ["POPIA by design.", "Each business is isolated in the database with row-level security, so one owner can never see another's records, by link or by API."],
  ];
  const guarantees: [string, string][] = [
    ["Balanced by the database", "The database rejects any entry whose debits and credits differ. Posted entries are never edited, only reversed."],
    ["Read-only, never locked", "If a membership lapses, nothing is lost. Everything can still be viewed, printed and exported."],
    ["Scores you cannot fake", "The readiness score cannot be raised without changing the underlying records."],
    ["Closed means closed", "Postings dated in a closed month are refused until it is reopened, and reopening is audited."],
  ];
  return (
    <section id="south-africa" className="relative scroll-mt-20 overflow-hidden py-20 sm:py-28">
      <Container>
        <div className="grid items-center gap-12 lg:grid-cols-2">
          <div>
            <Eyebrow>Made for South Africa</Eyebrow>
            <SectionTitle className="mt-3" lead="Rand, SARS VAT, CIPC and POPIA." rest="Built in, not bolted on." />
            <div className="mt-10 grid gap-8">
              {features.map(([t, d]) => (
                <div key={t} className="border-l-2 border-tertiary-fixed-dim pl-5">
                  <h3 className="text-[17px] font-semibold">{t}</h3>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{d}</p>
                </div>
              ))}
            </div>
          </div>
          <div className="relative">
            <div aria-hidden className="absolute -inset-x-6 inset-y-8 -skew-y-6 rounded-3xl bg-accent sm:-inset-x-10" />
            <div className="relative mx-auto grid max-w-[420px] gap-5 py-4">
              <VatMock />
              <Frame className="ml-auto w-[88%] p-4">
                <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-muted-foreground">Business profile</p>
                <dl className="mt-2 grid grid-cols-2 gap-y-2 text-[11.5px]">
                  <dt className="text-muted-foreground">Registered name</dt><dd className="font-semibold">Harbour &amp; Vine Catering (Pty) Ltd</dd>
                  <dt className="text-muted-foreground">CIPC number</dt><dd className="tabular font-semibold">2019/482117/07</dd>
                  <dt className="text-muted-foreground">Year end</dt><dd className="font-semibold">February</dd>
                  <dt className="text-muted-foreground">VAT</dt><dd className="font-semibold">Registered</dd>
                </dl>
              </Frame>
            </div>
          </div>
        </div>
        <div className="mt-20 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {guarantees.map(([t, d]) => (
            <figure key={t} className="rounded-2xl border p-6">
              <Check className="size-5 text-good" />
              <figcaption className="mt-4 text-[17px] font-semibold">{t}</figcaption>
              <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{d}</p>
            </figure>
          ))}
        </div>
      </Container>
    </section>
  );
}

const curl = [
  ["c", "curl"], ["p", " -X POST \\\n  "], ["s", '"https://$HOST/api/v1/businesses/$BUSINESS/stores/$STORE/ingest/orders"'], ["p", " \\\n  "],
  ["k", "-H"], ["s", ' "Authorization: Bearer $PUSH_KEY"'], ["p", " \\\n  "],
  ["k", "-H"], ["s", ' "Content-Type: application/json"'], ["p", " \\\n  "],
  ["k", "-d"], ["s", ` '{"orders":[{"id":"1001","created_at":"2026-12-01T14:30:00+02:00",
        "status":"paid","total":"1150.00","tax":"150.00",
        "customer":{"email":"lerato@example.co.za"},
        "items":[{"name":"Rooibos tin","sku":"RB-1","quantity":2}]}]}'`],
] as const;

function Developers() {
  const tone = { c: "text-tertiary-fixed", p: "text-white/70", s: "text-[#9fd3c7]", k: "text-[#8fb6e6]" } as const;
  const paths: [React.ComponentType<{ className?: string }>, string, string][] = [
    [ShoppingCart, "WooCommerce.", "Read over its REST API with a read-only consumer key."],
    [Store, "Shopify.", "Read over the Admin API with an access token or a Dev Dashboard app."],
    [FileText, "Your own store.", "Push orders and products with a bearer key we generate and show once."],
  ];
  const security: [string, string][] = [
    ["Argon2id", "password hashing"], ["AES-256-GCM", "encrypted two-factor seeds"], ["HttpOnly", "session cookies, never readable by page scripts"], ["Sealed", "store credentials, encrypted and never returned"],
  ];
  return (
    <section id="developers" className="relative scroll-mt-20 bg-primary py-20 text-white sm:py-28">
      <div aria-hidden className="absolute inset-x-0 -top-px h-24 origin-top-left -skew-y-3 bg-white" />
      <Container className="relative">
        <div className="pt-10">
          <Eyebrow className="text-tertiary-fixed">For developers</Eyebrow>
          <SectionTitle dark className="mt-3" lead="Connect a store, or build your own." rest="Orders and products arrive normalised, keyed by your own ids, so a repeat delivery updates rather than duplicates." />
          <div className="mt-8 flex flex-wrap gap-3">
            <Pill href="/register" variant="sand">Connect a store</Pill>
            <Pill href="#security" variant="ghostDark">Read about security</Pill>
          </div>
        </div>
        <div className="mt-14 grid gap-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <div id="push-api" className="scroll-mt-28 overflow-hidden rounded-xl bg-[#0d1626] ring-1 ring-white/10">
            <div className="flex items-center gap-2 border-b border-white/10 px-4 py-2.5">
              <span className="flex gap-1.5" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-2 rounded-full bg-white/20" />)}</span>
              <span className="ml-2 text-[12px] font-semibold text-white/60">Push an order</span>
            </div>
            <pre className="overflow-x-auto p-5 font-mono text-[12.5px] leading-[1.7]"><code>
              {curl.map(([t, s], i) => <span key={i} className={tone[t]}>{s}</span>)}
            </code></pre>
            <pre className="overflow-x-auto border-t border-white/10 px-5 py-4 font-mono text-[12.5px] leading-[1.7] text-white/70"><span className="text-tertiary-fixed">200 OK</span>{`
{"received": 1, "saved": 1, "new": 1, "changed": 0,
 "entries_posted": 1, "problems": []}`}</pre>
          </div>
          <div id="store-limits" className="grid scroll-mt-28 content-start gap-8">
            <div>
              <h3 className="text-[17px] font-semibold">Plain limits.</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-white/65">Unknown fields are refused, so a typo is never silently ignored. Orders with a problem come back with their position and reason, and the rest are saved.</p>
            </div>
            <dl className="grid grid-cols-2 gap-6">
              {[["200", "orders or products per request"], ["120", "requests a minute per store"], ["15 min", "between WooCommerce and Shopify reads"], ["0", "double postings, by idempotency key"]].map(([k, v]) => (
                <div key={v} className="border-l-2 border-tertiary-fixed pl-4">
                  <dt className="tabular text-[32px] font-semibold leading-none tracking-[-0.04em]">{k}</dt>
                  <dd className="mt-2 text-[13px] text-white/60">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
        <div id="store-sources" className="mt-16 grid scroll-mt-28 gap-4 md:grid-cols-3">
          {paths.map(([Icon, t, d]) => (
            <div key={t} className="rounded-2xl bg-white/[0.05] p-6 ring-1 ring-white/10">
              <Icon className="size-5 text-tertiary-fixed" />
              <h3 className="mt-4 text-[17px] font-semibold">{t} <span className="font-normal text-white/60">{d}</span></h3>
            </div>
          ))}
        </div>
        <div id="security" className="mt-20 scroll-mt-28 border-t border-white/10 pt-14">
          <div className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div>
              <Eyebrow className="text-tertiary-fixed">Security</Eyebrow>
              <h3 className="mt-3 text-[28px] font-semibold leading-tight tracking-[-0.03em]">Your books are yours alone.</h3>
              <p className="mt-3 text-[15px] leading-relaxed text-white/65">
                Each business is fenced off in Postgres with row-level security. Sign-in is rate limited, refresh tokens rotate on every use,
                and presenting one twice signs that session out and records a security event.
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-white/10">
              {security.map(([k, v]) => (
                <div key={k} className="bg-primary p-6">
                  <dt className="text-[20px] font-semibold tracking-[-0.02em]">{k}</dt>
                  <dd className="mt-1 text-[13px] text-white/60">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </Container>
    </section>
  );
}

function Pricing() {
  const included = [
    "Business and finance workspaces", "Every business you own", "Everyone you invite", "Bank import and reconciliation",
    "Invoices, bills and procurement", "Reports, forecasting and readiness", "Online store integrations", "Two-factor sign-in and audit log",
  ];
  return (
    <section id="pricing" className="relative scroll-mt-20 py-20 sm:py-28">
      <Container>
        <div className="grid gap-14 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div>
            <h2 className="text-[36px] font-semibold leading-[1.08] tracking-[-0.035em] sm:text-[48px]">Ready to get started?</h2>
            <p className="mt-5 max-w-[420px] text-[17px] leading-relaxed text-muted-foreground">
              One membership, no tiers. Members get everything, for every business they own and everyone they invite.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Pill href="/register">Start free trial</Pill>
              <Pill href="/login" variant="ghost">Sign in</Pill>
            </div>
            <ul className="mt-10 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              {included.map((i) => <li key={i} className="flex items-start gap-2 text-[14px]"><Check className="mt-0.5 size-4 shrink-0 text-good" />{i}</li>)}
            </ul>
          </div>
          <div className="grid content-start gap-4 sm:grid-cols-2">
            <PriceCard label="Monthly" price="R99" unit="a month" text="After a 14-day free trial. Pay by EFT with the reference on your invoice; access runs a month on from the last paid month." />
            <PriceCard label="Lifetime" price="R1999" unit="once" text="Pay one time for lifetime access. The invoice is emailed with the bank details and its own reference." featured />
            <div className="flex items-start gap-4 rounded-2xl bg-background p-6 sm:col-span-2">
              <Landmark className="mt-0.5 size-5 shrink-0 text-on-tertiary-fixed-variant" />
              <div>
                <h3 className="text-[15px] font-semibold">If a payment is late, nothing is lost.</h3>
                <p className="mt-1 text-[14px] leading-relaxed text-muted-foreground">
                  Businesses become read-only until the membership is renewed. Reports, prints and exports keep working, and a reminder arrives 3 days before access ends.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4 rounded-2xl bg-background p-6 sm:col-span-2">
              <Users className="mt-0.5 size-5 shrink-0 text-on-tertiary-fixed-variant" />
              <div>
                <h3 className="text-[15px] font-semibold">Your team never pays.</h3>
                <p className="mt-1 text-[14px] leading-relaxed text-muted-foreground">A business has full access while any of its owners is a member. The people an owner invites never need their own.</p>
              </div>
            </div>
          </div>
        </div>
      </Container>
    </section>
  );
}

function PriceCard({ label, price, unit, text, featured }: { label: string; price: string; unit: string; text: string; featured?: boolean }) {
  return (
    <article className={cn("flex flex-col rounded-2xl p-7", featured ? "bg-primary text-white" : "border bg-white")}>
      <p className={cn("label-caps text-[11px]", featured ? "text-tertiary-fixed" : "text-on-tertiary-fixed-variant")}>{label}</p>
      <p className="mt-4 flex items-baseline gap-2">
        <span className="tabular text-[44px] font-semibold leading-none tracking-[-0.04em]">{price}</span>
        <span className={featured ? "text-white/60" : "text-muted-foreground"}>{unit}</span>
      </p>
      <p className={cn("mt-4 flex-1 text-[14px] leading-relaxed", featured ? "text-white/70" : "text-muted-foreground")}>{text}</p>
      <Pill href="/register" variant={featured ? "sand" : "primary"} className="mt-6 self-start">Start free trial</Pill>
    </article>
  );
}

function Footer() {
  const cols: [string, [string, string][]][] = [
    ["Business", businessAreas.map((x) => [x.title, areaHref(x)] as [string, string])],
    ["Finance", financeAreas.map((x) => [x.title, areaHref(x)] as [string, string])],
    ["Solutions", roleLinks.map((r) => [r.title, roleHref(r.slug)] as [string, string])],
    ["Platform", [["Pricing", "#pricing"], ["Made for South Africa", "#south-africa"], ...developerLinks.map((d) => [d.title, d.href] as [string, string])]],
    ["Account", [["Sign in", "/login"], ["Create an account", "/register"], ["Forgot password", "/forgot-password"]]],
  ];
  return (
    <footer className="border-t bg-background">
      <Container className="py-16">
        <div className="grid gap-10 md:grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,1fr))]">
          <div>
            <Wordmark />
            <p className="mt-4 max-w-[240px] text-sm leading-relaxed text-muted-foreground">The financial operating system for small and medium businesses.</p>
          </div>
          {cols.map(([h, links]) => (
            <div key={h}>
              <p className="text-sm font-semibold">{h}</p>
              <ul className="mt-4 grid gap-2.5">
                {links.map(([l, href]) => (
                  <li key={l}><Anchor href={href} className="text-sm text-muted-foreground transition-colors hover:text-foreground">{l}</Anchor></li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-14 flex flex-wrap items-center justify-between gap-4 border-t pt-8 text-[13px] text-muted-foreground">
          <p>© 2026 Mind my Business</p>
          <p>Prices in South African rand.</p>
        </div>
      </Container>
    </footer>
  );
}
