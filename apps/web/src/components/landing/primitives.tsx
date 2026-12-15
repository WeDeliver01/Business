import Link from "next/link";
import { cn } from "@/lib/utils";

/** The landing page's content column: 1080px with the four faint vertical guides behind it. */
export function Container({ className, guides = true, children }: { className?: string; guides?: boolean; children: React.ReactNode }) {
  return (
    <div className={cn("relative mx-auto w-full max-w-[1112px] px-4 sm:px-8", className)}>
      {guides && <Guides />}
      <div className="relative">{children}</div>
    </div>
  );
}

function Guides() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-y-0 left-4 right-4 hidden grid-cols-4 sm:left-8 sm:right-8 md:grid">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className={cn("border-l border-dashed border-foreground/[0.07]", i === 3 && "border-r")} />
      ))}
    </div>
  );
}

/** A plain anchor for in-page targets (#...), so the browser scrolls and sets the hash; Next's Link for routes. */
export function Anchor({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  return href.startsWith("#")
    ? <a href={href} className={className}>{children}</a>
    : <Link href={href} className={className}>{children}</Link>;
}

/** The chevron that grows a stem on hover, the way the arrow on a link starts to move. */
export function HoverArrow({ className }: { className?: string }) {
  return (
    <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" className={cn("hover-arrow ml-1.5 shrink-0", className)}>
      <path className="hover-arrow__line" d="M0 5h7" stroke="currentColor" strokeWidth="1.6" fill="none" />
      <path className="hover-arrow__tip" d="M1 1l4 4-4 4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const pill = {
  primary: "bg-primary text-primary-foreground hover:bg-primary-container",
  sand: "bg-accent text-accent-foreground hover:bg-tertiary-fixed-dim",
  white: "bg-white text-foreground hover:bg-white/90",
  ghost: "text-foreground hover:bg-foreground/[0.06]",
  ghostDark: "text-white hover:bg-white/10",
} as const;

export function Pill({ href, variant = "primary", className, children }: {
  href: string; variant?: keyof typeof pill; className?: string; children: React.ReactNode;
}) {
  return (
    <Anchor href={href} className={cn("group/arrow inline-flex h-10 items-center rounded-full px-[18px] text-[15px] font-semibold transition-colors", pill[variant], className)}>
      {children}
      <HoverArrow />
    </Anchor>
  );
}

export function ArrowLink({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  return (
    <Anchor href={href} className={cn("group/arrow inline-flex items-center text-[15px] font-semibold text-on-tertiary-fixed-variant hover:text-foreground", className)}>
      {children}
      <HoverArrow />
    </Anchor>
  );
}

export function Eyebrow({ className, children }: { className?: string; children: React.ReactNode }) {
  return <p className={cn("text-[15px] font-semibold text-on-tertiary-fixed-variant", className)}>{children}</p>;
}

/** A section title: a large heading, then a quieter lead paragraph under it. */
export function SectionTitle({ lead, rest, dark, className }: { lead: string; rest?: string; dark?: boolean; className?: string }) {
  return (
    <div className={className}>
      <h2 className={cn("max-w-[760px] text-balance text-[34px] font-semibold leading-[1.1] tracking-[-0.035em] sm:text-[48px]", dark ? "text-white" : "text-foreground")}>{lead}</h2>
      {rest && <p className={cn("mt-5 max-w-[620px] text-[18px] leading-[1.55] sm:text-[19px]", dark ? "text-white/65" : "text-muted-foreground")}>{rest}</p>}
    </div>
  );
}

/** The wordmark from the app shell, set on any background. */
export function Wordmark({ dark, className }: { dark?: boolean; className?: string }) {
  return (
    <span role="img" aria-label="Mind your Business"
      className={cn("inline-flex items-baseline whitespace-nowrap text-[19px] font-medium tracking-[-0.02em]", dark ? "text-white" : "text-foreground", className)}>
      <span aria-hidden>mind your <b className="font-extrabold">business</b></span>
      <span aria-hidden className={cn("ml-1 inline-block size-[7px] rounded-full border-[1.5px] bg-tertiary-fixed", dark ? "border-white" : "border-foreground")} />
    </span>
  );
}
