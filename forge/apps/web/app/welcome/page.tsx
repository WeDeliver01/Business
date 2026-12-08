"use client";
import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { AppIcon, ForgeMark, Icon, type IconName } from "@/components/icons";
import { APP_COLOURS } from "@/lib/nav";
import s from "./welcome.module.css";

const SECTIONS = [
  { id: "workforce", label: "Workforce" },
  { id: "how", label: "How it works" },
  { id: "intelligence", label: "Intelligence" },
  { id: "labs", label: "Labs" },
  { id: "security", label: "Security" },
];

const AGENTS: { name: string; icon: IconName; color: string }[] = [
  { name: "Project Director", icon: "list", color: APP_COLOURS.ink },
  { name: "Software Architect", icon: "branch", color: APP_COLOURS.graphite },
  { name: "Backend Engineer", icon: "server", color: APP_COLOURS.blue },
  { name: "Frontend Engineer", icon: "grid", color: APP_COLOURS.sky },
  { name: "Code Reviewer", icon: "check", color: APP_COLOURS.green },
  { name: "QA Engineer", icon: "beaker", color: APP_COLOURS.teal },
  { name: "Security Reviewer", icon: "shield", color: APP_COLOURS.red },
  { name: "Performance Engineer", icon: "gauge", color: APP_COLOURS.orange },
  { name: "DevOps Engineer", icon: "gear", color: APP_COLOURS.graphite },
  { name: "Documentation Writer", icon: "book", color: APP_COLOURS.yellow },
  { name: "Research Analyst", icon: "flask", color: APP_COLOURS.blue },
  { name: "Cost Analyst", icon: "spark", color: APP_COLOURS.orange },
];

const STEPS = [
  {
    n: "1",
    t: "Plan",
    d: "The Project Director turns your objective into bounded, dependency-ordered tasks with acceptance criteria.",
  },
  {
    n: "2",
    t: "Build",
    d: "Specialists work on a task branch inside an isolated sandbox, one writer at a time.",
  },
  {
    n: "3",
    t: "Review",
    d: "An independent reviewer checks every change. Authors never review their own work.",
  },
  {
    n: "4",
    t: "Verify",
    d: "Your tests run in the sandbox and are parsed deterministically. No passing tests, no delivery.",
  },
  {
    n: "5",
    t: "Approve",
    d: "You see the plan, the diff, the tests and the evidence. Nothing ships without you.",
  },
];

/** Fades sections in as they scroll into view. Off when the reader prefers reduced motion. */
function useReveal() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const els = root.current?.querySelectorAll<HTMLElement>(`.${s.reveal}`) ?? [];
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      els.forEach((el) => el.classList.add(s.shown!));
      return;
    }
    const io = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add(s.shown!);
            io.unobserve(e.target);
          }
        }),
      { rootMargin: "0px 0px -10% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return root;
}

function More({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={s.more}>
      {children}
      <Icon name="chevron" size={14} />
    </Link>
  );
}

export default function Welcome() {
  const root = useReveal();
  return (
    <div className={s.page} ref={root}>
      <nav className={s.nav} aria-label="FORGE">
        <div className={s.navInner}>
          <a href="#top" className={s.brand}>
            <ForgeMark size={18} color="#1d1d1f" />
            FORGE
          </a>
          <div className={s.navLinks}>
            {SECTIONS.map((x) => (
              <a key={x.id} href={`#${x.id}`}>
                {x.label}
              </a>
            ))}
          </div>
          <Link href="/sign-in" className={s.navCta}>
            Sign in
          </Link>
        </div>
      </nav>

      {/* hero */}
      <section id="top" className={`${s.section} ${s.hero}`}>
        <p className={s.eyebrow}>FORGE</p>
        <h1 className={s.display}>
          Engineering that runs itself.
          <br />
          <span className={s.grey}>Decisions that stay yours.</span>
        </h1>
        <p className={s.lede}>
          A workforce of specialised agents plans, builds, reviews and verifies changes to your repositories.
          You approve what ships.
        </p>
        <div className={s.ctas}>
          <Link href="/sign-in" className={s.pill}>
            Sign in
          </Link>
          <More href="#how">See how it works</More>
        </div>
        <div className={`${s.shot} ${s.reveal}`}>
          <ProductShot />
          <p className={s.shotCaption}>Illustration of the console. Figures are examples.</p>
        </div>
      </section>

      {/* workforce */}
      <section id="workforce" className={`${s.section} ${s.alt}`}>
        <div className={s.reveal}>
          <p className={s.eyebrow}>Workforce</p>
          <h2 className={s.headline}>A team, not a chatbot.</h2>
          <p className={s.lede}>
            Each agent has a role, versioned instructions, explicit tool grants, a permission level, a model
            policy and a budget. Widening what an agent can do takes a person.
          </p>
        </div>
        <div className={`${s.agents} ${s.reveal}`}>
          {AGENTS.map((a) => (
            <div key={a.name} className={s.agent}>
              <AppIcon name={a.icon} color={a.color} size={40} />
              <span>{a.name}</span>
            </div>
          ))}
        </div>
      </section>

      {/* how it works */}
      <section id="how" className={s.section}>
        <div className={s.reveal}>
          <p className={s.eyebrow}>How it works</p>
          <h2 className={s.headline}>
            Five steps.
            <br />
            <span className={s.grey}>Every one of them on the record.</span>
          </h2>
        </div>
        <ol className={`${s.steps} ${s.reveal}`}>
          {STEPS.map((x) => (
            <li key={x.n}>
              <span className={s.stepN}>{x.n}</span>
              <h3>{x.t}</h3>
              <p>{x.d}</p>
            </li>
          ))}
        </ol>
        <p className={`${s.note} ${s.reveal}`}>
          Workflows are durable: a crash, deploy or restart resumes exactly where it stopped.
        </p>
      </section>

      {/* tiles */}
      <section id="intelligence" className={`${s.section} ${s.alt} ${s.tilesSection}`}>
        <div className={s.tiles}>
          <article className={`${s.tile} ${s.reveal}`}>
            <p className={s.eyebrow}>Intelligence Gateway</p>
            <h2 className={s.tileTitle}>Pay for outcomes, not tokens.</h2>
            <p className={s.tileSub}>
              Deterministic steps first. Then caching, routing by workload, and escalation only when a cheaper
              model measurably fails. The headline number is cost per delivered change.
            </p>
            <More href="/intelligence">Open Cost and Routing</More>
            <div className={s.tileVisual}>
              <Ladder />
            </div>
          </article>
          <article className={`${s.tile} ${s.reveal}`}>
            <p className={s.eyebrow}>Approvals</p>
            <h2 className={s.tileTitle}>The evidence, then the decision.</h2>
            <p className={s.tileSub}>
              Plans, pull requests and protected actions wait for a person, with the diff, the tests and the
              reasoning beside them. Requesters never approve their own requests.
            </p>
            <More href="/approvals">Open Approvals</More>
            <div className={s.tileVisual}>
              <div className={s.decision}>
                <span className={s.badgeHigh}>▲ High risk</span>
                <strong>Open a pull request for &quot;Speed up the summary&quot;</strong>
                <span className={s.decisionMeta}>2 files changed · 3 tests passing</span>
                <span className={s.decisionBtns}>
                  <span className={s.fakeBtnPrimary}>Approve</span>
                  <span className={s.fakeBtn}>Reject</span>
                </span>
              </div>
            </div>
          </article>
          <article id="labs" className={`${s.tile} ${s.reveal}`}>
            <p className={s.eyebrow}>Labs</p>
            <h2 className={s.tileTitle}>Evidence before opinion.</h2>
            <p className={s.tileSub}>
              Research with cited sources. Experiments with thresholds fixed before the first run. Defects
              verified fixed only by a passing test.
            </p>
            <More href="/labs/research">Open Labs</More>
            <div className={s.tileVisual}>
              <div className={s.chips}>
                {["Fact", "Interpretation", "Assumption", "Recommendation"].map((c) => (
                  <span key={c}>{c}</span>
                ))}
              </div>
            </div>
          </article>
          <article className={`${s.tile} ${s.reveal}`}>
            <p className={s.eyebrow}>Simulation</p>
            <h2 className={s.tileTitle}>Know before you staff.</h2>
            <p className={s.tileSub}>
              Monte Carlo forecasts of a plan from your agents&apos; measured history: duration, cost, the
              critical path and the bottleneck, with their spread.
            </p>
            <More href="/labs/simulation">Open Simulation</More>
            <div className={s.tileVisual}>
              <Spread />
            </div>
          </article>
        </div>
      </section>

      {/* memory */}
      <section className={s.section}>
        <div className={s.reveal}>
          <p className={s.eyebrow}>Collective memory</p>
          <h2 className={s.headline}>
            Learned once.
            <br />
            <span className={s.grey}>Verified by people.</span>
          </h2>
          <p className={s.lede}>
            Agents propose what they learn as hypotheses with sources. A person verifies them with evidence. A
            knowledge graph links services, packages, tests and changes, so impact is a query, not a guess.
          </p>
        </div>
      </section>

      {/* security */}
      <section id="security" className={`${s.section} ${s.dark}`}>
        <div className={s.reveal}>
          <p className={s.eyebrowDark}>Security</p>
          <h2 className={s.headline}>Isolated by default.</h2>
        </div>
        <div className={`${s.facts} ${s.reveal}`}>
          {[
            [
              "lock",
              "Sandboxed",
              "Every command runs in a fresh container: non-root, read-only, no capabilities, offline unless it needs a registry.",
            ],
            [
              "server",
              "Separated",
              "Only the sandbox controller touches Docker. Model output never sits next to the socket or your credentials.",
            ],
            [
              "folder",
              "Tenant-tight",
              "Row-level security in Postgres keeps every query inside one workspace, and members inside their projects.",
            ],
            [
              "shield",
              "On the record",
              "An append-only log of state changes, decisions and tool calls. Nothing can edit it, FORGE included.",
            ],
          ].map(([icon, t, d]) => (
            <div key={t} className={s.fact}>
              <Icon name={icon as IconName} size={30} />
              <h3>{t}</h3>
              <p>{d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* closing */}
      <section className={`${s.section} ${s.closing}`}>
        <h2 className={`${s.display} ${s.reveal}`}>Put the workforce to work.</h2>
        <div className={s.ctas}>
          <Link href="/sign-in" className={s.pill}>
            Sign in
          </Link>
        </div>
      </section>

      <footer className={s.footer}>
        <div className={s.footerInner}>
          <p>
            FORGE runs on your infrastructure. Without a model key it runs a clearly labelled demo provider,
            so you can see every path before you spend.
          </p>
          <div className={s.footerRow}>
            <span>FORGE</span>
            <span className={s.footerLinks}>
              {SECTIONS.map((x) => (
                <a key={x.id} href={`#${x.id}`}>
                  {x.label}
                </a>
              ))}
              <Link href="/sign-in">Sign in</Link>
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}

/** An illustration of the console, drawn in HTML: not a screenshot, and not real data. */
function ProductShot() {
  return (
    <div className={s.window} aria-label="Illustration of the FORGE console" role="img">
      <div className={s.windowBar}>
        <i />
        <i />
        <i />
      </div>
      <div className={s.windowBody}>
        <div className={s.mockHello}>Good morning.</div>
        <div className={s.mockSub}>2 tasks are in flight, and 1 decision is waiting for you.</div>
        <div className={s.mockTiles}>
          <div className={`${s.mockTile} ${s.mockWide}`}>
            <div className={s.mockHead}>
              <AppIcon name="check" color={APP_COLOURS.green} size={22} />
              Needs a decision
            </div>
            <div className={s.mockRow}>
              <span>Approve the plan for &quot;Harden session validation&quot;</span>
              <span className={s.badgeHigh}>▲ High</span>
            </div>
            <div className={s.mockRow}>
              <span>Open a pull request for &quot;Speed up the summary&quot;</span>
              <span className={s.badgeMod}>! Moderate</span>
            </div>
          </div>
          <div className={s.mockTile}>
            <div className={s.mockHead}>
              <AppIcon name="gauge" color={APP_COLOURS.ink} size={22} />
              Spend this month
            </div>
            <div className={s.mockBig}>$12.40</div>
            <div className={s.mockMeter}>
              <div style={{ width: "25%" }} />
            </div>
          </div>
          <div className={`${s.mockTile} ${s.mockWide}`}>
            <div className={s.mockHead}>
              <AppIcon name="spark" color={APP_COLOURS.orange} size={22} />
              Live activity
            </div>
            {[
              "Code Reviewer: verdict approve",
              "Tests passed: 3 passed, 0 failed",
              "Backend Engineer used repo.write_file",
            ].map((t) => (
              <div key={t} className={s.mockFeed}>
                <i />
                {t}
              </div>
            ))}
          </div>
          <div className={s.mockTile}>
            <div className={s.mockHead}>
              <AppIcon name="list" color={APP_COLOURS.blue} size={22} />
              In flight
            </div>
            <div className={s.mockLine} />
            <div className={s.mockLine} style={{ width: "70%" }} />
            <div className={s.mockLine} style={{ width: "82%" }} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Ladder() {
  const rungs = [
    { t: "Deterministic", d: "no model", w: 30 },
    { t: "Cache", d: "exact and semantic", w: 48 },
    { t: "Routine model", d: "first tier", w: 66 },
    { t: "Stronger model", d: "on measured failure", w: 84 },
  ];
  return (
    <div className={s.ladder}>
      {rungs.map((r) => (
        <div key={r.t} className={s.rung}>
          <div className={s.rungBar} style={{ width: `${r.w}%` }}>
            {r.t}
          </div>
          <span>{r.d}</span>
        </div>
      ))}
    </div>
  );
}

function Spread() {
  return (
    <svg viewBox="0 0 320 90" className={s.spread} role="img" aria-label="Illustration of a forecast range">
      <line x1="10" x2="310" y1="45" y2="45" stroke="#d2d2d7" strokeWidth="2" strokeLinecap="round" />
      <rect x="90" y="35" width="120" height="20" rx="10" fill="#0071e3" />
      <line x1="90" x2="90" y1="26" y2="64" stroke="#1d1d1f" strokeWidth="2" strokeLinecap="round" />
      <text x="90" y="82" textAnchor="middle" fontSize="11" fill="#6e6e73">
        p50
      </text>
      <text x="210" y="82" textAnchor="middle" fontSize="11" fill="#6e6e73">
        p90
      </text>
      <text x="300" y="82" textAnchor="middle" fontSize="11" fill="#6e6e73">
        p99
      </text>
    </svg>
  );
}
