import type { IconName } from "@/components/icons";

/** Flat app colours, iCloud-style tiles. No pink or purple by design. */
export const APP_COLOURS = {
  blue: "#0071e3",
  sky: "#32ade6",
  green: "#28a745",
  teal: "#30b0c7",
  orange: "#ff9500",
  red: "#ff3b30",
  yellow: "#f5b800",
  graphite: "#636366",
  ink: "#1d1d1f",
} as const;

export interface AppEntry {
  href: string;
  label: string;
  icon: IconName;
  color: string;
  blurb: string;
}

export interface Section {
  key: string;
  label: string;
  /** Where the global nav link goes. */
  href: string;
  apps: AppEntry[];
}

export const SECTIONS: Section[] = [
  {
    key: "home",
    label: "Overview",
    href: "/",
    apps: [
      { href: "/", label: "Overview", icon: "home", color: APP_COLOURS.ink, blurb: "Everything at a glance" },
    ],
  },
  {
    key: "approvals",
    label: "Approvals",
    href: "/approvals",
    apps: [
      {
        href: "/approvals",
        label: "Approvals",
        icon: "check",
        color: APP_COLOURS.green,
        blurb: "Decisions waiting on you",
      },
    ],
  },
  {
    key: "tasks",
    label: "Tasks",
    href: "/tasks",
    apps: [
      { href: "/tasks", label: "Tasks", icon: "list", color: APP_COLOURS.blue, blurb: "Every unit of work" },
    ],
  },
  {
    key: "projects",
    label: "Projects",
    href: "/projects",
    apps: [
      {
        href: "/projects",
        label: "Projects",
        icon: "folder",
        color: APP_COLOURS.sky,
        blurb: "Repositories and guard rails",
      },
    ],
  },
  {
    key: "workforce",
    label: "Workforce",
    href: "/workforce",
    apps: [
      {
        href: "/workforce",
        label: "Agents",
        icon: "people",
        color: APP_COLOURS.orange,
        blurb: "Specialists and their versions",
      },
      {
        href: "/memory",
        label: "Memory",
        icon: "brain",
        color: APP_COLOURS.teal,
        blurb: "What the organisation knows",
      },
    ],
  },
  {
    key: "labs",
    label: "Labs",
    href: "/labs/research",
    apps: [
      {
        href: "/labs/research",
        label: "Research",
        icon: "book",
        color: APP_COLOURS.graphite,
        blurb: "Cited answers to hard questions",
      },
      {
        href: "/labs/testing",
        label: "Testing",
        icon: "beaker",
        color: APP_COLOURS.green,
        blurb: "Runs, defects, verification",
      },
      {
        href: "/labs/experiments",
        label: "Experiments",
        icon: "flask",
        color: APP_COLOURS.yellow,
        blurb: "Controlled comparisons",
      },
      {
        href: "/labs/simulation",
        label: "Simulation",
        icon: "dice",
        color: APP_COLOURS.blue,
        blurb: "Forecasts and what-ifs",
      },
    ],
  },
  {
    key: "intelligence",
    label: "Intelligence",
    href: "/intelligence",
    apps: [
      {
        href: "/intelligence",
        label: "Cost and Routing",
        icon: "gauge",
        color: APP_COLOURS.ink,
        blurb: "Spend, caching, model routing",
      },
      {
        href: "/improvements",
        label: "Improvements",
        icon: "spark",
        color: APP_COLOURS.orange,
        blurb: "FORGE improving FORGE",
      },
    ],
  },
  {
    key: "operations",
    label: "Operations",
    href: "/infrastructure",
    apps: [
      {
        href: "/infrastructure",
        label: "Infrastructure",
        icon: "server",
        color: APP_COLOURS.graphite,
        blurb: "Services, workers, sandboxes",
      },
      {
        href: "/audit",
        label: "Audit",
        icon: "shield",
        color: APP_COLOURS.red,
        blurb: "The append-only record",
      },
      {
        href: "/settings",
        label: "Settings",
        icon: "gear",
        color: APP_COLOURS.graphite,
        blurb: "People and sessions",
      },
    ],
  },
];

export const ALL_APPS: AppEntry[] = SECTIONS.flatMap((s) => s.apps);

function matches(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export function sectionFor(pathname: string): Section | undefined {
  // Most specific app first, so /tasks/new resolves to Tasks rather than Overview.
  let best: { s: Section; len: number } | undefined;
  for (const s of SECTIONS)
    for (const a of s.apps)
      if (matches(pathname, a.href) && (!best || a.href.length > best.len)) best = { s, len: a.href.length };
  return best?.s;
}

export function appFor(pathname: string): AppEntry | undefined {
  return [...ALL_APPS].sort((a, b) => b.href.length - a.href.length).find((a) => matches(pathname, a.href));
}
