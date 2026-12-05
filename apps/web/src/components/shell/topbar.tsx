"use client";
import * as Popover from "@radix-ui/react-popover";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { workspaceOf } from "@/components/shell/nav";
import { $api, fetchClient } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

export function Topbar({ onMenu }: { onMenu: () => void }) {
  return (
    <header className="sticky top-0 z-30 flex h-16 print:hidden items-center gap-3 border-b bg-background/95 px-4 backdrop-blur-sm md:px-8">
      <button type="button" onClick={onMenu} className="rounded-md p-2 hover:bg-muted lg:hidden" aria-label="Open navigation">
        <Menu className="size-5" />
      </button>
      <WorkspaceTitle />
      <div className="flex-1" />
      <Notifications />
    </header>
  );
}

/** Names the workspace the page belongs to, so Business and Finance never feel like one crowded app. */
function WorkspaceTitle() {
  const { businessID } = useBiz();
  const pathname = usePathname();
  const ws = workspaceOf(pathname, `/b/${businessID}`);
  if (!ws) return null;
  return (
    <p className="label-caps hidden text-[11px] text-muted-foreground sm:block">
      {ws === "finance" ? "Financial management" : "Business management"}
    </p>
  );
}

function Notifications() {
  const { businessID, path } = useBiz();
  const qc = useQueryClient();
  const { data } = $api.useQuery("get", "/api/v1/businesses/{businessID}/notifications", { params: { path } }, { refetchInterval: 60_000 });
  const items = data?.data ?? [];
  const unread = items.filter((n) => !n.read_at).length;
  return (
    <Popover.Root
      onOpenChange={async (open) => {
        if (!open && unread > 0) {
          await fetchClient.POST("/api/v1/businesses/{businessID}/notifications/read", { params: { path } });
          qc.invalidateQueries({ queryKey: ["get", "/api/v1/businesses/{businessID}/notifications"] });
        }
      }}>
      <Popover.Trigger className="relative rounded-md p-2 hover:bg-muted" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}>
        <Bell className="size-5" />
        {unread > 0 && <span className="absolute right-1 top-1 grid min-w-4 place-items-center rounded-full bg-m3-error px-1 text-[10px] font-bold text-white">{unread}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} className="z-50 w-96 rounded-xl border bg-card shadow-ambient-hover">
          <p className="border-b px-4 py-3 text-sm font-semibold">Notifications</p>
          <ul className="max-h-96 overflow-y-auto">
            {items.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted-foreground">Nothing needs your attention.</li>}
            {items.map((n) => {
              const body = (
                <div className="px-4 py-3 hover:bg-muted">
                  <div className="flex items-start gap-2">
                    {!n.read_at && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-m3-error" aria-label="Unread" />}
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{n.title}</p>
                      {n.body && <p className="text-sm text-muted-foreground">{n.body}</p>}
                      <p className="mt-0.5 text-xs text-muted-foreground">{date(n.created_at)}</p>
                    </div>
                  </div>
                </div>
              );
              return <li key={n.id} className="border-b last:border-0">{n.link ? <Link href={`/b/${businessID}${n.link}`}>{body}</Link> : body}</li>;
            })}
          </ul>
          <Popover.Close asChild>
            <Link href={`/b/${businessID}/notifications`} className="block border-t px-4 py-2.5 text-center text-sm font-semibold hover:bg-muted">View all</Link>
          </Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
