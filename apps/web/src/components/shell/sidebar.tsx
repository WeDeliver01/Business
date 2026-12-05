"use client";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Briefcase, Check, ChevronsUpDown, Landmark, LogOut, Plus, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { $api, fetchClient } from "@/lib/api/client";
import { useBusiness, useBusinessId, useCan, useMe } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";
import { useEffect, useState, useSyncExternalStore } from "react";
import { businessNav, financeNav, financePerms, type NavItem, sharedNav, type Workspace, workspaceOf } from "./nav";

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const id = useBusinessId();
  const pathname = usePathname();
  const can = useCan();
  const base = `/b/${id}`;
  const workspace = useWorkspace();
  const allowed = (perms: string[]) => perms.some((p) => can(p));
  const groups = (workspace === "finance" ? financeNav : businessNav)
    .map((g) => ({ ...g, items: g.items.filter((n) => allowed(n.perms)) }))
    .filter((g) => g.items.length > 0);
  const link = (n: NavItem) => {
    const href = base + n.href;
    // The most specific matching item is active, so /crm/customers does not also light /crm.
    const matches = (item: NavItem) => {
      const h = base + item.href;
      return item.exact ? pathname === h : pathname === h || pathname.startsWith(`${h}/`);
    };
    const all = [...groups.flatMap((g) => g.items), ...sharedNav].filter(matches);
    const best = all.sort((a, b) => b.href.length - a.href.length)[0];
    const active = best?.href === n.href;
    return (
      <li key={n.href}>
        <Link href={href} onClick={onNavigate} aria-current={active ? "page" : undefined}
          className={cn(
            "relative flex items-center gap-3 rounded-md px-3 py-[7px] text-sm font-medium transition-colors hover:bg-primary-container hover:text-white",
            active && "bg-primary-container text-white before:absolute before:inset-y-2 before:-left-3 before:w-[3px] before:rounded-r before:bg-tertiary-fixed-dim",
          )}>
          <n.icon className={cn("size-[18px] shrink-0", active ? "text-tertiary-fixed" : "text-on-primary-container")} aria-hidden />
          {n.label}
        </Link>
      </li>
    );
  };
  return (
    <div className="flex h-full flex-col bg-m3-primary text-primary-fixed-dim">
      <div className="flex h-16 items-center gap-2.5 px-5">
        <span className="grid size-8 place-items-center rounded-md bg-tertiary-fixed text-sm font-bold text-on-tertiary-fixed">B</span>
        <span className="text-[15px] font-semibold tracking-tight text-white">Business OS</span>
      </div>
      <BusinessSwitcher />
      <WorkspaceSwitcher workspace={workspace} onNavigate={onNavigate} />
      <nav aria-label={workspace === "finance" ? "Financial Management" : "Business Management"} className="mt-2 flex-1 overflow-y-auto px-3 pb-4">
        {groups.map((g, i) => (
          <div key={g.label ?? i} className="mt-3 first:mt-1">
            {g.label && <p className="label-caps px-3 pb-1 text-[10px] text-on-primary-container">{g.label}</p>}
            <ul className="grid gap-0.5">{g.items.map(link)}</ul>
          </div>
        ))}
        <ul className="mt-4 grid gap-0.5 border-t border-primary-container pt-3">{sharedNav.filter((n) => allowed(n.perms)).map(link)}</ul>
      </nav>
      <UserMenu />
    </div>
  );
}

/**
 * Which workspace the person is in. Shared pages (settings, notifications) keep the workspace
 * they were opened from, so the navigation does not jump.
 */
const noSubscribe = () => () => {};

export function useWorkspace(): Workspace {
  const id = useBusinessId();
  const pathname = usePathname();
  const ws = workspaceOf(pathname, `/b/${id}`);
  useEffect(() => {
    if (ws) sessionStorage.setItem("bos.workspace", ws);
  }, [ws]);
  const stored = useSyncExternalStore(noSubscribe, () => sessionStorage.getItem("bos.workspace"), () => null);
  return ws ?? (stored === "finance" ? "finance" : "business");
}

function WorkspaceSwitcher({ workspace, onNavigate }: { workspace: Workspace; onNavigate?: () => void }) {
  const id = useBusinessId();
  const can = useCan();
  const finance = financePerms.some((p) => can(p));
  if (!finance) return null;
  const tabs: { ws: Workspace; label: string; href: string; icon: typeof Briefcase }[] = [
    { ws: "business", label: "Business", href: `/b/${id}`, icon: Briefcase },
    { ws: "finance", label: "Finance", href: `/b/${id}/finance`, icon: Landmark },
  ];
  return (
    <div role="tablist" aria-label="Workspace" className="mx-3 mt-3 grid grid-cols-2 gap-1 rounded-lg bg-primary-container/70 p-1">
      {tabs.map((t) => {
        const active = workspace === t.ws;
        return (
          <Link key={t.ws} role="tab" aria-selected={active} href={t.href} onClick={onNavigate}
            className={cn("flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] font-semibold transition-colors",
              active ? "bg-tertiary-fixed text-on-tertiary-fixed" : "text-on-primary-container hover:text-white")}>
            <t.icon className="size-3.5" aria-hidden />{t.label}
          </Link>
        );
      })}
    </div>
  );
}

function BusinessSwitcher() {
  const { data: current } = useBusiness();
  const { data: list } = $api.useQuery("get", "/api/v1/businesses");
  const router = useRouter();
  return (
    <Dropdown.Root>
      <Dropdown.Trigger className="mx-3 flex items-center gap-3 rounded-lg border border-primary-container bg-primary-container/60 px-3 py-2.5 text-left hover:bg-primary-container">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">{current?.trading_name || current?.legal_name || "Loading"}</p>
          <p className="truncate text-xs capitalize text-on-primary-container">{current?.role.replace(/_/g, " ")}</p>
        </div>
        <ChevronsUpDown className="size-4 text-on-primary-container" aria-hidden />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content align="start" sideOffset={6} className="z-50 w-64 rounded-lg border bg-card p-1 shadow-ambient-hover">
          <Dropdown.Label className="label-caps px-2 py-1.5 text-[11px] text-muted-foreground">Businesses</Dropdown.Label>
          {(list?.data ?? []).map((b) => (
            <Dropdown.Item key={b.id} onSelect={() => router.push(`/b/${b.id}`)}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm outline-none data-[highlighted]:bg-muted">
              <span className="flex-1 truncate">{b.trading_name || b.legal_name}</span>
              {b.id === current?.id && <Check className="size-4" aria-hidden />}
            </Dropdown.Item>
          ))}
          <Dropdown.Separator className="my-1 h-px bg-border" />
          <Dropdown.Item onSelect={() => router.push("/businesses/new")}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm outline-none data-[highlighted]:bg-muted">
            <Plus className="size-4" aria-hidden /> Add a business
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

function UserMenu() {
  const { data: me } = useMe();
  const id = useBusinessId();
  const router = useRouter();
  const initials = (me?.full_name ?? "").split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  return (
    <Dropdown.Root>
      <Dropdown.Trigger className="flex items-center gap-3 border-t border-primary-container px-5 py-4 text-left hover:bg-primary-container/60">
        <span className="grid size-8 place-items-center rounded-full bg-on-primary-fixed-variant text-xs font-semibold text-white">{initials || "?"}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-white">{me?.full_name}</p>
          <p className="truncate text-xs text-on-primary-container">{me?.email}</p>
        </div>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content side="top" align="start" sideOffset={6} className="z-50 w-56 rounded-lg border bg-card p-1 shadow-ambient-hover">
          <Dropdown.Item onSelect={() => router.push(`/b/${id}/settings/security`)}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm outline-none data-[highlighted]:bg-muted">
            <ShieldCheck className="size-4" aria-hidden /> Security and MFA
          </Dropdown.Item>
          <Dropdown.Item
            onSelect={async () => {
              await fetchClient.POST("/api/v1/auth/logout").catch(() => undefined);
              window.location.assign("/login");
            }}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm outline-none data-[highlighted]:bg-muted">
            <LogOut className="size-4" aria-hidden /> Sign out
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
