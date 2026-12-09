"use client";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ArrowLeft, Banknote, Building2, Gauge, HandCoins, Landmark, LogOut, Menu, ScrollText, ShieldCheck, ShieldHalf, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Brand } from "@/components/shell/brand";
import { EnableMfaDialog } from "@/components/security/mfa-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, ApiError, fetchClient, type Schemas } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";
import { useMe } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

const nav = [
  { href: "/admin", label: "Overview", icon: Gauge, exact: true },
  { href: "/admin/billing", label: "Payments desk", icon: Banknote },
  { href: "/admin/businesses", label: "Businesses", icon: Building2 },
  { href: "/admin/users", label: "People", icon: Users },
  { href: "/admin/funding", label: "Funding", icon: HandCoins },
  { href: "/admin/governance", label: "Data governance", icon: Landmark },
  { href: "/admin/admins", label: "Platform admins", icon: ShieldHalf },
  { href: "/admin/audit", label: "Console log", icon: ScrollText },
];

async function signOut(next?: string) {
  await fetchClient.POST("/api/v1/auth/logout").catch(() => undefined);
  window.location.assign(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
}

function AdminSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { data: me } = useMe();
  return (
    <div className="flex h-full flex-col border-r border-sidebar-border bg-sidebar text-foreground">
      <div className="flex h-16 items-center gap-2.5 px-5"><Brand /></div>
      <p className="mx-3 mt-1 rounded-lg bg-primary px-3 py-2 text-[13px] font-semibold text-primary-foreground">Platform console</p>
      <nav aria-label="Platform console" className="mt-3 flex-1 overflow-y-auto px-3 pb-4">
        <ul className="grid gap-0.5">
          {nav.map((n) => {
            const active = n.exact ? pathname === n.href : pathname === n.href || pathname.startsWith(`${n.href}/`);
            return (
              <li key={n.href}>
                <Link href={n.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex items-center gap-3 rounded-md px-3 py-[7px] text-sm font-medium text-m3-secondary transition-colors hover:bg-sidebar-hover hover:text-foreground",
                    active && "bg-card text-foreground shadow-[0_1px_2px_rgb(3_8_19/0.06)] ring-1 ring-sidebar-border hover:bg-card before:absolute before:inset-y-2 before:-left-3 before:w-[3px] before:rounded-r before:bg-on-tertiary-fixed-variant",
                  )}>
                  <n.icon className={cn("size-[18px] shrink-0", active ? "text-foreground" : "text-muted-foreground")} aria-hidden />
                  {n.label}
                </Link>
              </li>
            );
          })}
        </ul>
        <ul className="mt-4 grid gap-0.5 border-t border-sidebar-border pt-3">
          <li>
            <Link href="/businesses?stay=1" onClick={onNavigate} className="flex items-center gap-3 rounded-md px-3 py-[7px] text-sm font-medium text-m3-secondary hover:bg-sidebar-hover hover:text-foreground">
              <ArrowLeft className="size-[18px] text-muted-foreground" aria-hidden /> My businesses
            </Link>
          </li>
        </ul>
      </nav>
      <div className="border-t border-sidebar-border p-3">
        <div className="flex items-center gap-3 rounded-lg px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{me?.full_name}</p>
            <p className="truncate text-xs text-muted-foreground">{me?.email}</p>
          </div>
          <button type="button" onClick={() => signOut()} aria-label="Sign out" className="rounded-md p-2 text-muted-foreground hover:bg-sidebar-hover hover:text-foreground">
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The console's frame. The API decides who gets in; this shows the way forward when it says no:
 * set up two-step sign-in, or sign in again with the code.
 */
export function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const me = useMe();
  const probe = $api.useQuery("get", "/api/v1/admin/overview", {}, { retry: false, enabled: !!me.data?.platform_admin });
  const err = probe.error instanceof ApiError ? probe.error : null;

  let body: React.ReactNode = children;
  if (me.isPending || (me.data?.platform_admin && probe.isPending)) {
    body = <div className="grid gap-4"><Skeleton className="h-9 w-64" /><Skeleton className="h-40" /><Skeleton className="h-72" /></div>;
  } else if (me.error) {
    body = <ErrorNote error={me.error} />;
  } else if (!me.data?.platform_admin) {
    body = <Gate title="Not available" body="The platform console is for the people who run Mind your Business. Your account is not a platform admin."
      action={<Button asChild variant="secondary"><Link href="/businesses">Go to my businesses</Link></Button>} />;
  } else if (err?.code === "mfa_required") {
    body = <MfaGate />;
  } else if (err?.code === "second_factor_required") {
    body = <Gate title="Sign in again with your code" body="This sign-in did not use your authenticator app. The console needs a sign-in with both your password and your code."
      action={<Button onClick={() => signOut(pathname)}><ShieldCheck /> Sign out and sign in again</Button>} />;
  } else if (probe.error) {
    body = <ErrorNote error={probe.error} />;
  }

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[264px_1fr]">
      <aside className="sticky top-0 hidden h-screen lg:block print:hidden"><AdminSidebar /></aside>
      <DialogPrimitive.Root open={openOn === pathname} onOpenChange={(o) => setOpenOn(o ? pathname : null)}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-m3-primary/40 lg:hidden" />
          <DialogPrimitive.Content className="fixed inset-y-0 left-0 z-50 w-72 lg:hidden" aria-describedby={undefined}>
            <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
            <AdminSidebar onNavigate={() => setOpenOn(null)} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur-sm md:px-8 print:hidden">
          <button type="button" onClick={() => setOpenOn(pathname)} className="rounded-md p-2 hover:bg-muted lg:hidden" aria-label="Open navigation">
            <Menu className="size-5" />
          </button>
          <p className="label-caps hidden text-[11px] text-muted-foreground sm:block">Platform console</p>
        </header>
        <main className="mx-auto max-w-[1400px] px-4 py-8 md:px-8 md:py-10">{body}</main>
      </div>
    </div>
  );
}

function Gate({ title, body, action }: { title: string; body: string; action: React.ReactNode }) {
  return (
    <Card className="mx-auto mt-8 max-w-lg">
      <CardContent className="grid gap-3 p-8">
        <ShieldCheck className="size-6 text-on-tertiary-fixed-variant" aria-hidden />
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{body}</p>
        <div className="mt-2">{action}</div>
      </CardContent>
    </Card>
  );
}

function MfaGate() {
  const [setup, setSetup] = useState<Schemas["MFASetup"] | null>(null);
  async function start() {
    try {
      const { data } = await fetchClient.POST("/api/v1/me/mfa/setup", {});
      if (data) setSetup(data);
    } catch (err) {
      applyApiError(err);
    }
  }
  return (
    <>
      <Gate title="Turn on two-step sign-in" body="The console can record payments, change access and reset sign-ins for any account, so it needs your password and a code from an authenticator app. Set it up once; this sign-in counts as soon as it is on."
        action={<Button onClick={start}><ShieldCheck /> Set up two-step sign-in</Button>} />
      {setup && <EnableMfaDialog setup={setup} onClose={() => setSetup(null)} />}
    </>
  );
}

/** Shared bits of console pages. */
const membershipTone = { trialing: "accent", active: "good", lifetime: "good", lapsed: "critical" } as const;
const membershipText: Record<string, string> = { trialing: "on trial", active: "paid monthly", lifetime: "lifetime", lapsed: "lapsed" };

export function MembershipBadge({ status }: { status: string }) {
  return <Badge tone={membershipTone[status as keyof typeof membershipTone] ?? "neutral"}>{membershipText[status] ?? status}</Badge>;
}

export function AccessBadge({ access }: { access: string }) {
  return access === "full" ? <Badge tone="good">full access</Badge> : <Badge tone="critical">read-only</Badge>;
}

export function Attention({ text }: { text: string }) {
  if (!text) return null;
  const critical = /Read-only|No active owner/.test(text);
  return <span className={cn("text-xs font-semibold", critical ? "text-critical" : "text-warning")}>{text}</span>;
}

/** Console actions in words. */
const actions: Record<string, string> = {
  "payment.record": "Payment recorded", "invoice.cancel": "Invoice cancelled", "membership.trial": "Trial changed",
  "member.add": "Person added", "member.invite": "Person invited", "member.update": "Access changed",
  "user.sign_out": "Signed out everywhere", "user.unlock": "Sign-in unlocked", "user.reset_mfa": "Two-step sign-in reset",
  "admin.grant": "Made a platform admin", "admin.revoke": "Removed as platform admin",
};

export function actionLabel(a: string) {
  return actions[a] ?? a;
}
