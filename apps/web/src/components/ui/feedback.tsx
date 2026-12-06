import { AlertTriangle, Inbox } from "lucide-react";
import * as React from "react";
import { ApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} aria-hidden />;
}

export function Empty({ title, body, action, icon: Icon = Inbox }: {
  title: string; body?: string; action?: React.ReactNode; icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 rounded-full bg-muted p-3"><Icon className="size-5 text-muted-foreground" /></div>
      <p className="font-semibold">{title}</p>
      {body && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorNote({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  const forbidden = e?.status === 403;
  return (
    <div role="alert" className={cn("flex gap-3 rounded-lg border border-critical-wash bg-critical-wash/50 px-4 py-3 text-sm", className)}>
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-critical" aria-hidden />
      <div>
        <p className="font-semibold text-critical">{e?.code === "business_suspended" ? "Business suspended" : forbidden ? "Not available to your role" : "Something went wrong"}</p>
        <p className="text-on-error-container">{e?.message ?? (error instanceof Error ? error.message : "Please try again.")}</p>
        {e?.fields && Object.keys(e.fields).length > 0 && (
          <ul className="mt-1 list-disc pl-4 text-on-error-container">
            {Object.entries(e.fields).map(([k, v]) => <li key={k}>{k.replace(/_/g, " ")}: {v}</li>)}
          </ul>
        )}
        {e?.requestId && <p className="mt-1 text-xs text-muted-foreground">Reference {e.requestId}</p>}
      </div>
    </div>
  );
}
